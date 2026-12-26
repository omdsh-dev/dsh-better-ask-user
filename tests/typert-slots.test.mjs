/** Typert Host service/contribution and Client SlotFactory tests for dsh-better-ask-user. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import { isTypertRemoteMethod, remoteErrorOf, remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import { build } from 'esbuild'
import React from 'react'
import { act, create } from 'react-test-renderer'
import * as hostPlugin from '../lib/index.js'
import { TYPERT } from '../lib/typert.js'
import { TYPERT_REMOTE } from '../lib/remote.js'

const compiledClient = await build({
  entryPoints: [new URL('../src/client/index.ts', import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-store'],
  plugins: [{
    name: 'stub-css',
    setup(builder) {
      builder.onLoad({ filter: /\.module\.css$/ }, () => ({ contents: 'export default {}', loader: 'js' }))
    },
  }],
})

const require = createRequire(import.meta.url)
const clientModule = { exports: {} }
new Function('require', 'module', 'exports', compiledClient.outputFiles[0].text)((id) => {
  if (id === '@deepseek-ai/dsh-client-store') return { defineStore: () => ({}) }
  if (id === '@deepseek-ai/dsh-client-ui-primitives') {
    const icon = () => null
    const base = {
      Button: ({ children, ...props }) => React.createElement('button', props, children),
      MarkdownText: ({ children }) => React.createElement('div', null, children),
    }
    return new Proxy(base, {
      get(target, prop) {
        if (prop in target) return target[prop]
        if (typeof prop === 'string' && prop.startsWith('Icon')) return icon
        return undefined
      },
    })
  }
  return require(id)
}, clientModule, clientModule.exports)

const { apply: applyClient } = clientModule.exports

test('BetterAskUserService extends TypertRemoteService and registers TYPERT into TypertRegistry', async (t) => {
  const root = new Context()
  t.after(() => root.fiber.dispose())

  root.plugin(TypertRegistry)
  root.reflect.provide('agents', { list: () => [] })
  root.reflect.provide('tools', { get: () => undefined, register: () => () => {} })
  root.reflect.provide('userQuestions', {
    ask: async () => ({ answers: [] }),
    askTimed: async () => ({ answers: [] }),
  })

  const fiber = root.plugin(hostPlugin, {})
  await fiber
  await Promise.resolve()

  const service = root.get('betterAskUser')
  assert.ok(service instanceof hostPlugin.BetterAskUserService)
  assert.equal(service.typertRemote.serviceKey, 'betterAskUser')
  assert.equal(service.typertRemote.namespace, 'betterAskUser')
  assert.ok(service.typertRemote.service instanceof hostPlugin.BetterAskUserService)

  const markers = remoteMethods(service)
  assert.deepEqual(
    markers.map(m => ({ method: m.method, kind: m.invocation.kind })),
    [
      { method: 'getStatus', kind: 'direct' },
      { method: 'resolveVisual', kind: 'direct' },
    ],
  )

  const typert = root.get('typert')
  assert.ok(typert)
  const pkg = typert.getPackage('dsh-better-ask-user', 'host')
  assert.ok(pkg)
  assert.equal(pkg.model.services[0].key, 'betterAskUser')
  assert.equal(pkg.model.events[0].name, 'better-ask-user/scope-changed')

  const statusDesc = typert.local.get('betterAskUser/getStatus')
  const resolveDesc = typert.local.get('betterAskUser/resolveVisual')
  assert.ok(statusDesc)
  assert.ok(resolveDesc)
  assert.equal(isTypertRemoteMethod(statusDesc), true)
  assert.equal(isTypertRemoteMethod(resolveDesc), true)

  const statusSchema = typert.resolve('dsh-better-ask-user#BetterAskUserStatus')
  assert.deepEqual(
    statusSchema.schema.parse({
      presets: ['app-center-ordinary'],
      hasSessionScopeFilter: true,
      hasPtcScopeFilter: false,
    }),
    {
      presets: ['app-center-ordinary'],
      hasSessionScopeFilter: true,
      hasPtcScopeFilter: false,
    },
  )
  assert.equal(typert.toJSONSchema('dsh-better-ask-user#ResolvedVisual').type, 'object')

  await fiber.dispose()
  assert.equal(typert.getPackage('dsh-better-ask-user', 'host'), undefined)
  assert.equal(typert.local.get('betterAskUser/getStatus'), undefined)
})

test('apply skips manual TYPERT registration when @deepseek-ai/dsh-typert-loader is active', async (t) => {
  const root = new Context()
  t.after(() => root.fiber.dispose())

  root.plugin(TypertRegistry)
  root.reflect.provide('agents', { list: () => [] })
  root.reflect.provide('tools', { get: () => undefined, register: () => () => {} })
  root.reflect.provide('userQuestions', {})
  root.reflect.provide('loader', {
    entries: () => [{ options: { name: '@deepseek-ai/dsh-typert-loader' }, disabled: false }],
  })

  const fiber = root.plugin(hostPlugin, {})
  await fiber
  await Promise.resolve()

  const typert = root.get('typert')
  assert.equal(typert.getPackage('dsh-better-ask-user', 'host'), undefined, 'must defer to dsh-typert-loader')
  assert.doesNotThrow(() => typert.register(TYPERT), 'dsh-typert-loader can register TYPERT without duplicate error')
  assert.ok(typert.getPackage('dsh-better-ask-user', 'host'))
})

test('TYPERT_REMOTE validates getStatus and resolveVisual inputs/outputs including optional cwd', () => {
  assert.equal(TYPERT.package, 'dsh-better-ask-user')
  assert.equal(TYPERT_REMOTE.package, 'dsh-better-ask-user')

  const resolveMethod = TYPERT_REMOTE.methods['betterAskUser/resolveVisual']
  assert.ok(resolveMethod)
  assert.deepEqual(
    resolveMethod.input().create().parse({ visualPath: 'prototypes/a.html' }),
    { visualPath: 'prototypes/a.html' },
  )
  assert.deepEqual(
    resolveMethod.input().create().parse({ visualPath: 'prototypes/a.html', cwd: '/tmp/work' }),
    { visualPath: 'prototypes/a.html', cwd: '/tmp/work' },
  )
  assert.throws(() => resolveMethod.input({ strict: true }).create().parse({ visualPath: 'a.html', extra: true }))
  assert.equal(resolveMethod.input().jsonSchema?.type, 'object')
  assert.deepEqual(resolveMethod.input().jsonSchema?.required, ['visualPath'])

  assert.deepEqual(
    resolveMethod.result.create().parse({ path: 'a.html', html: '<p>ok</p>' }),
    { path: 'a.html', html: '<p>ok</p>' },
  )
})

test('resolveVisual is owner-gated on remote invocations and emits better-ask-user/scope-changed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'better-ask-typert-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'prototypes'), { recursive: true })
  await writeFile(join(dir, 'prototypes', 'card.html'), '<h1>Card</h1>', 'utf8')

  const root = new Context()
  t.after(() => root.fiber.dispose())
  root.reflect.provide('agents', { list: () => [] })
  root.reflect.provide('tools', { get: () => undefined, register: () => () => {} })
  root.reflect.provide('userQuestions', {})

  const events = []
  root.on('better-ask-user/scope-changed', (status) => {
    events.push(status)
  })

  hostPlugin.apply(root, {})
  const service = root.get('betterAskUser')
  assert.ok(service)

  // Scope and preset mutations emit better-ask-user/scope-changed
  const stopPreset = service.requireVisualForPreset('app-center-ordinary')
  service.setSessionScopeFilter(() => true)
  service.setPtcScopeFilter(() => true)
  stopPreset()
  service.setSessionScopeFilter(null)
  service.setPtcScopeFilter(null)

  assert.deepEqual(events, [
    { presets: ['app-center-ordinary'], hasSessionScopeFilter: false, hasPtcScopeFilter: false },
    { presets: ['app-center-ordinary'], hasSessionScopeFilter: true, hasPtcScopeFilter: false },
    { presets: ['app-center-ordinary'], hasSessionScopeFilter: true, hasPtcScopeFilter: true },
    { presets: [], hasSessionScopeFilter: true, hasPtcScopeFilter: true },
    { presets: [], hasSessionScopeFilter: false, hasPtcScopeFilter: true },
    { presets: [], hasSessionScopeFilter: false, hasPtcScopeFilter: false },
  ])

  // In-process call succeeds
  const inProcess = await service.resolveVisual('prototypes/card.html', dir)
  assert.equal(inProcess.html, '<h1>Card</h1>')

  // Remote owner call succeeds
  const ownerCtx = root.extend({
    invocation: {
      request: { namespace: 'betterAskUser', method: 'resolveVisual', args: { visualPath: 'prototypes/card.html', cwd: dir } },
      service: 'betterAskUser',
      peer: {
        id: 'peer-owner',
        ctx: root,
        principal: { kind: 'owner' },
        signal: new AbortController().signal,
        interactions: 'answer',
        dispose: async () => {},
      },
      signal: new AbortController().signal,
      uplink: async function* () {},
    },
  })
  const asOwner = await ownerCtx.get('betterAskUser').resolveVisual('prototypes/card.html', dir)
  assert.equal(asOwner.html, '<h1>Card</h1>')

  // Remote non-owner call throws RemoteError('better-ask-user/forbidden')
  const guestCtx = root.extend({
    invocation: {
      request: { namespace: 'betterAskUser', method: 'resolveVisual', args: { visualPath: 'prototypes/card.html', cwd: dir } },
      service: 'betterAskUser',
      peer: {
        id: 'peer-guest',
        ctx: root,
        principal: { kind: 'guest' },
        signal: new AbortController().signal,
        interactions: 'none',
        dispose: async () => {},
      },
      signal: new AbortController().signal,
      uplink: async function* () {},
    },
  })
  let caught
  try {
    await guestCtx.get('betterAskUser').resolveVisual('prototypes/card.html', dir)
  } catch (error) {
    caught = error
  }
  const remoteErr = remoteErrorOf(caught)
  assert.ok(remoteErr, 'non-owner resolveVisual must throw RemoteError')
  assert.equal(remoteErr.code, 'better-ask-user/forbidden')

  // Read-only getStatus works for non-owner callers
  assert.deepEqual(guestCtx.get('betterAskUser').getStatus(), {
    presets: [],
    hasSessionScopeFilter: false,
    hasPtcScopeFilter: false,
  })
})

test('client registers better-ask-user.embedded-panel Component Factory and renders EmbeddedQuestionPanel', async () => {
  const sessionId = 'factory-session-1'
  const disposers = []
  const registeredFactories = new Map()
  let factoryDisposed = false
  let requestListener

  const ctx = {
    effect(start) {
      const stop = start()
      disposers.push(stop)
      return stop
    },
    locale: {
      register: () => () => {},
      subscribe: () => () => {},
      getSnapshot: () => ({ active: 'en', locales: [], revision: 1 }),
      bind: () => (key) => `bound:${key}`,
    },
    slots: {
      inject: () => () => {},
      register: () => () => {},
      registerFactory(options, component) {
        registeredFactories.set(options.name, { options, component })
        return () => {
          factoryDisposed = true
          registeredFactories.delete(options.name)
        }
      },
    },
    uiConversation: { events: { register() {} } },
    reflect: {
      provide: () => () => {},
    },
    uiSession: { registerPendingInteraction: () => () => () => {} },
    sessions: {
      scopeOf: () => sessionId,
      list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
      binding: () => undefined,
    },
    remote: {
      $on(name, handler) {
        if (name === 'user-questions/request') requestListener = handler
      },
      userQuestions: {
        answer: async () => ({ ok: true, value: true }),
      },
    },
  }

  applyClient(ctx)

  const entry = registeredFactories.get('better-ask-user.embedded-panel')
  assert.ok(entry, 'apply must register better-ask-user.embedded-panel factory')
  assert.deepEqual(entry.options, {
    name: 'better-ask-user.embedded-panel',
    scope: 'root',
    locale: 'question',
  })

  globalThis.window = { addEventListener() {}, removeEventListener() {} }
  globalThis.document = { addEventListener() {}, removeEventListener() {}, activeElement: null, hidden: false }

  const factoryT = (key) => `factory:${key}`
  let tree
  let aiDecideCalls = 0
  try {
    act(() => {
      tree = create(React.createElement(entry.component, {
        sessionId,
        onLetAiDecide: () => { aiDecideCalls += 1 },
        t: factoryT,
        renderFactorySlot: () => null,
        useFactorySlot: (_name, fallback) => fallback,
      }))
    })
    assert.equal(tree.toJSON(), null, 'renders null while no question is pending')

    let answerPromise
    act(() => {
      answerPromise = requestListener.call({}, {
        questions: [{
          id: 'factory-q',
          question: 'Choose layout',
          options: [
            { label: 'Compact', visualPath: 'compact.html', visual: { path: 'compact.html', html: '<main>Compact</main>' } },
          ],
        }],
        wait: { callId: 'factory-call-1' },
      }, () => assert.fail('factory test owns request'))
    })

    assert.ok(tree.root.findByProps({ 'data-visual-question': 'true', 'data-embedded': 'true' }))
    assert.equal(tree.root.findByType('iframe').props.srcDoc, '<main>Compact</main>')
    const aiBtn = tree.root.findByProps({ 'data-let-ai-decide': 'true' })
    assert.ok(aiBtn)

    await act(async () => {
      aiBtn.props.onClick()
      await answerPromise
    })
    const settled = await answerPromise
    assert.deepEqual(settled, {
      answers: [{ id: 'factory-q', selected: [], custom: 'factory:action.letAiDecideMessage' }],
    })
    assert.equal(aiDecideCalls, 1)
  } finally {
    if (tree) act(() => tree.unmount())
    for (const dispose of disposers.reverse()) await dispose?.()
    delete globalThis.window
    delete globalThis.document
  }

  assert.equal(factoryDisposed, true, 'factory registration must dispose on plugin teardown')
})
