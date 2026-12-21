/** Host visual HTML file resolution, security checks, forced visual mode hooks, and HTTP read route tests. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createBetterAskTool } from '../lib/ask-tool.js'
import {
  apply,
  MAX_VISUAL_HTML_BYTES,
  resolveVisualFile,
  VISUAL_HTTP_ROUTE,
  VISUAL_MODE_DESCRIPTION_APPEND,
  VISUAL_REQUIRED_ERROR_MESSAGE,
} from '../lib/index.js'
import * as visualModeSubpath from '../lib/visual-mode.js'

const baseTool = {
  name: 'ask_user_question',
  description: 'Base official description.',
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            question: { type: 'string' },
            header: { type: 'string' },
            options: {
              type: 'array',
              items: {
                type: 'object',
                properties: { label: { type: 'string' }, description: { type: 'string' } },
                required: ['label'],
              },
            },
            multi_select: { type: 'boolean' },
          },
          required: ['id', 'question'],
        },
      },
    },
    required: ['questions'],
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: { answers: { type: 'array' } },
      required: ['answers'],
    },
    render: () => [{ type: 'text', text: 'base' }],
  },
  async execute() { throw new Error('base execute must not run') },
}

async function makeTempRoots() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-visual-test-'))
  const cwd = join(root, 'workspace')
  const appCenterRoot = join(root, 'app-center')
  const outside = join(root, 'outside')
  await Promise.all([
    mkdir(join(cwd, 'prototypes'), { recursive: true }),
    mkdir(join(appCenterRoot, 'apps', 'demo'), { recursive: true }),
    mkdir(outside, { recursive: true }),
  ])
  return {
    root,
    cwd,
    appCenterRoot,
    outside,
    cleanup: () => rm(root, { recursive: true, force: true }),
  }
}

test('resolveVisualFile reads valid relative .html and absolute .htm files inside cwd and app-center root', async (t) => {
  const dirs = await makeTempRoots()
  t.after(dirs.cleanup)
  await writeFile(join(dirs.cwd, 'prototypes', 'a.html'), '<h1>Option A</h1>', 'utf8')
  await writeFile(join(dirs.appCenterRoot, 'apps', 'demo', 'preview.htm'), '<div>Demo</div>', 'utf8')

  const rel = await resolveVisualFile('prototypes/a.html', { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(rel.error, undefined)
  assert.equal(rel.path, 'prototypes/a.html')
  assert.equal(rel.html, '<h1>Option A</h1>')
  assert.ok(rel.resolvedPath?.endsWith('prototypes/a.html'))

  const absAppCenter = await resolveVisualFile(
    join(dirs.appCenterRoot, 'apps', 'demo', 'preview.htm'),
    { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot },
  )
  assert.equal(absAppCenter.error, undefined)
  assert.equal(absAppCenter.html, '<div>Demo</div>')
})

test('resolveVisualFile rejects non-HTML extensions, path traversal, symlinks escaping roots, and oversized files', async (t) => {
  const dirs = await makeTempRoots()
  t.after(dirs.cleanup)
  await writeFile(join(dirs.cwd, 'secret.txt'), 'nope', 'utf8')
  await writeFile(join(dirs.cwd, 'script.js'), 'alert(1)', 'utf8')
  await writeFile(join(dirs.outside, 'leak.html'), '<h1>Secret</h1>', 'utf8')
  await writeFile(join(dirs.outside, 'secret.env'), 'TOKEN=123', 'utf8')
  await symlink(join(dirs.outside, 'leak.html'), join(dirs.cwd, 'prototypes', 'escape-link.html'))
  await symlink(join(dirs.outside, 'secret.env'), join(dirs.cwd, 'prototypes', 'env-link.html'))
  await writeFile(join(dirs.cwd, 'prototypes', 'huge.html'), 'a'.repeat(MAX_VISUAL_HTML_BYTES + 10), 'utf8')

  const badExt = await resolveVisualFile('secret.txt', { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(badExt.html, undefined)
  assert.match(badExt.error ?? '', /\.html and \.htm/)

  const badJs = await resolveVisualFile('script.js', { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(badJs.html, undefined)
  assert.match(badJs.error ?? '', /\.html and \.htm/)

  const traversal = await resolveVisualFile('../outside/leak.html', { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(traversal.html, undefined)
  assert.match(traversal.error ?? '', /must stay within/)

  const absoluteOutside = await resolveVisualFile(join(dirs.outside, 'leak.html'), { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(absoluteOutside.html, undefined)
  assert.match(absoluteOutside.error ?? '', /must stay within/)

  const symlinkEscape = await resolveVisualFile('prototypes/escape-link.html', { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(symlinkEscape.html, undefined)
  assert.match(symlinkEscape.error ?? '', /escapes allowed directories/)

  const symlinkBadExt = await resolveVisualFile('prototypes/env-link.html', { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(symlinkBadExt.html, undefined)
  assert.match(symlinkBadExt.error ?? '', /\.html and \.htm/)

  const oversized = await resolveVisualFile('prototypes/huge.html', { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(oversized.html, undefined)
  assert.match(oversized.error ?? '', /size limit/)

  const missing = await resolveVisualFile('prototypes/missing.html', { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(missing.html, undefined)
  assert.match(missing.error ?? '', /not found/i)

  const noCwd = await resolveVisualFile('prototypes/a.html', { appCenterRoot: dirs.appCenterRoot })
  assert.equal(noCwd.html, undefined)
  assert.match(noCwd.error ?? '', /working directory/)

  const nullByte = await resolveVisualFile('prototypes/a.html\0.txt', { cwd: dirs.cwd, appCenterRoot: dirs.appCenterRoot })
  assert.equal(nullByte.html, undefined)
  assert.match(nullByte.error ?? '', /null byte/)
})

test('createBetterAskTool forwards resolved visual HTML via blocking ask and keeps non-visual requests untouched', async (t) => {
  const dirs = await makeTempRoots()
  t.after(dirs.cleanup)
  await writeFile(join(dirs.cwd, 'prototypes', 'opt-a.html'), '<main>Card A</main>', 'utf8')
  await writeFile(join(dirs.cwd, 'prototypes', 'opt-b.html'), '<main>Card B</main>', 'utf8')

  const calls = { plain: [], timed: [] }
  const session = { header: { cwd: dirs.cwd } }
  const ctx = {
    get(name) {
      if (name === 'userQuestions') {
        return {
          ask: async (request) => {
            calls.plain.push(request)
            return { answers: [{ id: 'layout', selected: ['Option A'] }] }
          },
          askTimed: async (request, callId, timeoutMs) => {
            calls.timed.push({ request, callId, timeoutMs })
            return { answers: [{ id: 'plain', selected: ['Yes'] }] }
          },
        }
      }
      if (name === 'workingDirectory') {
        return { get: (s) => s === session ? dirs.cwd : undefined }
      }
      return undefined
    },
  }
  const readConfig = () => ({ questionTimeoutSeconds: 60, timeoutBehavior: 'native', goalTimeoutBehavior: 'native' })
  const tool = createBetterAskTool(ctx, baseTool, readConfig, { visualOptions: { appCenterRoot: dirs.appCenterRoot } })

  // Schema checks
  const qProps = tool.parameters.properties.questions.items.properties
  assert.equal(qProps.visualPath.type, 'string')
  assert.deepEqual(qProps.visualLayout.enum, ['grid', 'split', 'tabs'])
  assert.equal(qProps.allowTextOnly.type, 'boolean')
  assert.equal(qProps.options.items.properties.visualPath.type, 'string')
  assert.equal(tool.description, baseTool.description, 'default mode keeps description verbatim')

  // Non-visual call stays timed and attaches zero visual keys
  await tool.execute(
    { questions: [{ id: 'plain', question: 'Continue?', options: [{ label: 'Yes' }] }] },
    { agent: { id: 'a1', session }, callId: 'c-plain', signal: new AbortController().signal },
  )
  assert.equal(calls.timed.length, 1)
  assert.equal('visual' in calls.timed[0].request.questions[0], false)
  assert.equal('visualPath' in calls.timed[0].request.questions[0], false)
  assert.equal('visualLayout' in calls.timed[0].request.questions[0], false)

  // Visual call resolves HTML on Host, runs blocking (userQuestions.ask), never sets question.intent
  const visualResult = await tool.execute({
    questions: [{
      id: 'layout',
      question: 'Pick a layout',
      visualLayout: 'grid',
      options: [
        { label: 'Option A', visualPath: 'prototypes/opt-a.html' },
        { label: 'Option B', visualPath: 'prototypes/opt-b.html' },
        { label: 'Broken', visualPath: '../outside/leak.html' },
      ],
    }],
  }, { agent: { id: 'a1', session }, callId: 'c-visual', signal: new AbortController().signal })

  assert.deepEqual(visualResult, { answers: [{ id: 'layout', selected: ['Option A'] }] })
  assert.equal(calls.plain.length, 1)
  const forwarded = calls.plain[0].questions[0]
  assert.equal(forwarded.intent, undefined)
  assert.equal(forwarded.visualLayout, 'grid')
  assert.equal(forwarded.options[0].visualPath, 'prototypes/opt-a.html')
  assert.equal(forwarded.options[0].visual.html, '<main>Card A</main>')
  assert.equal(forwarded.options[1].visual.html, '<main>Card B</main>')
  assert.equal(forwarded.options[2].visual.html, undefined)
  assert.match(forwarded.options[2].visual.error, /must stay within/)
})

test('forced visual mode via preset registry and visual-mode subpath plugin scopes strictly to target agents', async (t) => {
  const dirs = await makeTempRoots()
  t.after(dirs.cleanup)
  await writeFile(join(dirs.cwd, 'prototypes', 'card.html'), '<div>Hi</div>', 'utf8')

  const root = new Context()
  t.after(() => root.fiber.dispose())

  const registeredByAgent = new Map()
  const makeAgent = (id, agentPreset) => {
    const scope = root.isolate(['tools'])
    const agentTools = {
      get: (name) => name === 'ask_user_question' ? baseTool : undefined,
      register: (def) => {
        registeredByAgent.set(id, def)
        return () => { if (registeredByAgent.get(id) === def) registeredByAgent.delete(id) }
      },
    }
    scope.reflect.provide('tools', agentTools)
    return {
      id,
      session: { header: { cwd: dirs.cwd, ...(agentPreset ? { agentPreset } : {}) } },
      ctx: scope,
    }
  }

  const normalAgent = makeAgent('normal-session', 'ptc')
  const appCenterAgent = makeAgent('app-center-session', 'app-center-ordinary')
  const pluginScopedAgent = makeAgent('plugin-scoped-session', 'custom')

  const asked = []
  root.reflect.provide('agents', { list: () => [normalAgent, appCenterAgent, pluginScopedAgent] })
  root.reflect.provide('tools', { get: () => baseTool, register: () => () => {} })
  root.reflect.provide('userQuestions', {
    ask: async (req) => { asked.push(req); return { answers: [{ id: 'q', selected: ['A'] }] } },
    askTimed: async (req) => { asked.push(req); return { answers: [{ id: 'q', selected: ['A'] }] } },
  })

  apply(root, { questionTimeoutSeconds: 30, timeoutBehavior: 'native', goalTimeoutBehavior: 'native' })

  const service = root.get('betterAskUser')
  assert.ok(service, 'apply must provide ctx.betterAskUser')
  assert.equal(service.isVisualRequired(normalAgent), false)
  assert.equal(service.isVisualRequired(appCenterAgent), false)

  // Enable preset requirement dynamically -> refreshes matching agent tool description only
  const stopPreset = service.requireVisualForPreset('app-center-ordinary')
  assert.equal(service.isVisualRequired(appCenterAgent), true)
  assert.equal(service.isVisualRequired(normalAgent), false)
  assert.ok(registeredByAgent.get('app-center-session').description.includes(VISUAL_MODE_DESCRIPTION_APPEND.trim().slice(0, 30)))
  assert.equal(registeredByAgent.get('normal-session').description, baseTool.description)

  // Enable via preset-scoped subpath plugin on pluginScopedAgent.ctx -> never leaks to root or normalAgent
  visualModeSubpath.apply(pluginScopedAgent.ctx)
  assert.equal(service.isVisualRequired(pluginScopedAgent), true)
  assert.equal(service.isVisualRequired(normalAgent), false)

  // Forced visual agent rejects text-only call without allowTextOnly
  await assert.rejects(
    () => registeredByAgent.get('app-center-session').execute(
      { questions: [{ id: 'q', question: 'Pick a color?', options: [{ label: 'Blue' }] }] },
      { agent: appCenterAgent, callId: 'c1', signal: new AbortController().signal },
    ),
    new RegExp(VISUAL_REQUIRED_ERROR_MESSAGE.slice(0, 40)),
  )

  // Forced visual agent allows explicit allowTextOnly: true
  await registeredByAgent.get('app-center-session').execute(
    { questions: [{ id: 'q', question: 'What app name?', allowTextOnly: true }] },
    { agent: appCenterAgent, callId: 'c2', signal: new AbortController().signal },
  )
  assert.equal(asked.length, 1)

  // Forced visual agent allows call with visualPath
  await registeredByAgent.get('plugin-scoped-session').execute(
    { questions: [{ id: 'q', question: 'Like this?', visualPath: 'prototypes/card.html', options: [{ label: 'A' }] }] },
    { agent: pluginScopedAgent, callId: 'c3', signal: new AbortController().signal },
  )
  assert.equal(asked.length, 2)
  assert.equal(asked[1].questions[0].visual.html, '<div>Hi</div>')

  // Normal agent still accepts plain text questions with zero friction
  await registeredByAgent.get('normal-session').execute(
    { questions: [{ id: 'q', question: 'Plain question?', options: [{ label: 'A' }] }] },
    { agent: normalAgent, callId: 'c4', signal: new AbortController().signal },
  )
  assert.equal(asked.length, 3)

  // Disposing preset requirement restores normal tool description
  stopPreset()
  assert.equal(service.isVisualRequired(appCenterAgent), false)
  assert.equal(registeredByAgent.get('app-center-session').description, baseTool.description)
})

test('authenticated Host HTTP route serves allowed visual HTML and rejects traversal', async (t) => {
  const dirs = await makeTempRoots()
  t.after(dirs.cleanup)
  await writeFile(join(dirs.cwd, 'prototypes', 'live.html'), '<p>Live</p>', 'utf8')
  await writeFile(join(dirs.outside, 'secret.html'), '<p>Secret</p>', 'utf8')

  const root = new Context()
  t.after(() => root.fiber.dispose())

  let registeredRoute
  root.reflect.provide('agents', { list: () => [] })
  root.reflect.provide('tools', { get: () => undefined, register: () => () => {} })
  root.reflect.provide('userQuestions', {})
  root.reflect.provide('sessionPersistence', {
    stat: async (id) => id === 'sess-1' ? { header: { cwd: dirs.cwd } } : undefined,
  })
  root.reflect.provide('connection', {
    fetch: {
      register: (route) => {
        registeredRoute = route
        return () => {}
      },
    },
  })

  apply(root, {})
  await Promise.resolve()
  assert.ok(registeredRoute, 'visual HTTP route must register on ctx.connection.fetch')
  assert.equal(registeredRoute.path, VISUAL_HTTP_ROUTE)

  const okRes = await registeredRoute.fetch(new Request(`http://127.0.0.1${VISUAL_HTTP_ROUTE}?sessionId=sess-1&path=prototypes/live.html`))
  assert.equal(okRes.status, 200)
  assert.equal(okRes.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(okRes.headers.get('Cache-Control'), 'no-store')
  const okBody = await okRes.json()
  assert.equal(okBody.html, '<p>Live</p>')
  assert.equal(okBody.error, undefined)

  const badRes = await registeredRoute.fetch(new Request(`http://127.0.0.1${VISUAL_HTTP_ROUTE}?sessionId=sess-1&path=../outside/secret.html`))
  const badBody = await badRes.json()
  assert.equal(badBody.html, undefined)
  assert.match(badBody.error, /must stay within/)
})

test('Cordis strict-inject regression: loading as a plugin with sibling services never accesses undeclared properties', async (t) => {
  const dirs = await makeTempRoots()
  t.after(dirs.cleanup)
  await writeFile(join(dirs.cwd, 'prototypes', 'strict.html'), '<section>Strict</section>', 'utf8')

  const root = new Context()
  t.after(() => root.fiber.dispose())

  let registeredRoute
  // Provide every service from sibling plugins so Cordis 4 enforces strict `inject` checks
  // (reading any undeclared `ctx.<prop>` throws `cannot get property "<prop>" without inject`).
  await root.plugin({
    name: 'mock-host-services',
    apply(c) {
      c.reflect.provide('agents', { list: () => [] })
      c.reflect.provide('tools', { get: () => undefined, register: () => () => {} })
      c.reflect.provide('userQuestions', {})
      c.reflect.provide('sessionPersistence', {
        stat: async (id) => id === 'strict-sess' ? { header: { cwd: dirs.cwd } } : undefined,
      })
      c.reflect.provide('connection', {
        fetch: {
          register: (route) => {
            registeredRoute = route
            return () => {}
          },
        },
      })
    },
  })

  // Load the real plugin module via Cordis so `inject = ['agents', 'tools', 'userQuestions']` is enforced.
  const pluginMod = await import('../lib/index.js')
  await root.plugin(pluginMod, {})
  await Promise.resolve()

  assert.ok(root.get('betterAskUser'), 'betterAskUser service must mount under strict Cordis inject')
  assert.ok(registeredRoute, 'visual HTTP route must mount via optional ctx.inject(["connection"])')
  const res = await registeredRoute.fetch(
    new Request(`http://127.0.0.1${VISUAL_HTTP_ROUTE}?sessionId=strict-sess&path=prototypes/strict.html`),
  )
  const body = await res.json()
  assert.equal(body.html, '<section>Strict</section>')

  // Also test with a strict Proxy double that throws on ANY undeclared direct property read.
  const allowedProps = new Set(['agents', 'tools', 'userQuestions', 'get', 'on', 'effect', 'inject', 'reflect', 'fiber'])
  const proxyRoutes = []
  const strictProxy = new Proxy({
    agents: { list: () => [] },
    tools: { get: () => undefined, register: () => () => {} },
    userQuestions: {},
    get: (name) => name === 'connection' ? { fetch: { register: (r) => { proxyRoutes.push(r); return () => {} } } } : undefined,
    on: () => () => {},
    effect: () => () => {},
    inject: (names, cb) => {
      if (names.includes('connection')) {
        cb({
          connection: { fetch: { register: (r) => { proxyRoutes.push(r); return () => {} } } },
          get: (name) => name === 'connection' ? { fetch: { register: (r) => { proxyRoutes.push(r); return () => {} } } } : undefined,
          effect: () => () => {},
        })
      }
    },
    reflect: { provide: () => () => {} },
    fiber: {},
  }, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && !allowedProps.has(prop)) {
        throw new Error(`cannot get property "${prop}" without inject`)
      }
      return Reflect.get(target, prop, receiver)
    },
  })
  assert.doesNotThrow(() => apply(strictProxy, {}))
  assert.equal(proxyRoutes.length, 1)
})
