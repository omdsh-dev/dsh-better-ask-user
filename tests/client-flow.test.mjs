/** Exercise the public client apply/request/projection boundary, not a duplicate card registry. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const compiled = await build({
  entryPoints: [new URL('../src/client/index.ts', import.meta.url).pathname],
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-store'],
  plugins: [{ name: 'host-css-boundary', setup(builder) {
    builder.onLoad({ filter: /\.module\.css$/ }, () => ({ contents: 'export default {}', loader: 'js' }))
  } }],
})
const require = createRequire(import.meta.url)
const module = { exports: {} }
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(id => {
  if (id === '@deepseek-ai/dsh-client-store') return { defineStore: () => ({}) }
  if (id === '@deepseek-ai/dsh-client-ui-primitives') return {}
  return require(id)
}, module, module.exports)
const { apply } = module.exports

const sessionId = 'session'
const callId = 'ordinary-call'
const questions = [{ id: 'q', question: 'Pick', options: [{ label: 'A' }, { label: 'B' }] }]

function harness(projectionFirst, options = {}) {
  const cardCallId = options.callId ?? callId
  const owner = options.owner ?? {}
  const requestAgent = options.agent
  const disposers = []
  const seats = new Map()
  const questionSubscribers = new Set()
  let projected = { active: projectionFirst ? [{ callId: cardCallId, questions, state: 'continued' }] : [], settled: [] }
  let listener
  let closeClaim
  const questionsFace = {
    getSnapshot: () => projected,
    subscribe(fn) { questionSubscribers.add(fn); return () => questionSubscribers.delete(fn) },
  }
  const inboxFace = { getSnapshot: () => undefined, subscribe: () => () => {} }
  const ctx = {
    ...(options.get === undefined ? {} : { get: options.get }),
    effect(start) {
      const stop = start()
      disposers.push(stop)
      return stop
    },
    locale: { register: () => () => {} },
    slots: { inject: () => () => {}, register: () => () => {} },
    uiConversation: { events: { register() {} } },
    reflect: { provide: () => () => {} },
    uiSession: { registerPendingInteraction: () => pending => {
      seats.set(pending.key, pending)
      return () => seats.delete(pending.key)
    } },
    sessions: {
      scopeOf: options.scopeOf ?? (() => sessionId),
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }), subscribe: () => () => {} },
      binding: () => ({ session: { projections: { faceOf: name => name === 'userQuestions' ? questionsFace : inboxFace } } }),
    },
    remote: {
      $on(name, handler) { assert.equal(name, 'user-questions/request'); listener = handler },
      userQuestions: {
        answer: async () => ({ ok: true, value: true }),
        attachWait(agent, call, signal) {
          assert.equal(agent, sessionId)
          assert.equal(call, cardCallId)
          const end = Promise.withResolvers()
          closeClaim = () => end.resolve({ done: true })
          signal.addEventListener('abort', closeClaim, { once: true })
          let opened = false
          return {
            [Symbol.asyncIterator]() { return this },
            next() {
              if (opened) return end.promise
              opened = true
              return Promise.resolve({ done: false, value: { remainingMs: 5000 } })
            },
            dispose: closeClaim,
          }
        },
      },
    },
  }
  apply(ctx)
  return {
    pending: () => [...seats.values()][0],
    request: (better, nextOverride, requestQuestions = questions) => listener.call(
      owner,
      { questions: requestQuestions, wait: { callId: cardCallId, timed: true }, ...(requestAgent === undefined ? {} : { agent: requestAgent }), better },
      nextOverride ?? (() => assert.fail('the client owns this question')),
    ),
    project() {
      projected = { active: [{ callId: cardCallId, questions, state: 'continued' }], settled: [] }
      for (const fn of questionSubscribers) fn()
    },
    async close() {
      closeClaim?.()
      for (const dispose of disposers.reverse()) await dispose?.()
    },
  }
}

for (const projectionFirst of [false, true]) {
  for (const mode of ['native', 'default']) {
    test((projectionFirst ? 'projection-first' : 'request-first') + ' preserves ordinary ' + mode + ' timing config on the shared card', async () => {
      const h = harness(projectionFirst)
      const previous = h.pending()
      const answer = { answers: [{ id: 'q', selected: ['B'] }], autoSelected: true }
      const result = h.request({ waitMs: 9000, timeoutMode: mode, defaultAnswer: answer })
      // Observe a native rejection before invoking the carrier timeout.
      const observed = result.then(value => ({ value }), error => ({ error }))
      try {
        await Promise.resolve()
        const pending = h.pending()
        assert.ok(pending)
        if (projectionFirst) assert.equal(pending, previous, 'the projection and forwarded request share one public carrier')
        h.project()
        assert.equal(h.pending(), pending)
        assert.equal(pending.snapshot().waitMs, 9000)
        assert.equal(pending.snapshot().timeoutMode, mode)
        pending.bump()
        assert.ok(pending.snapshot().countdown.remainingMs > 8500, 'input extension uses request policy even for an existing card')
        pending.timeout()
        const outcome = await observed
        if (mode === 'default') assert.deepEqual(outcome.value, answer)
        else assert.equal(outcome.error?.code, 'ASK_TIMED_OUT')
      } finally { await h.close() }
    })
  }
}
test('a PTC nested call id keeps its exact identity and answers the live wait', async () => {
  const h = harness(false, { callId: 'call:ptc:1' })
  try {
    const result = h.request({ waitMs: 5000, timeoutMode: 'native' })
    await Promise.resolve()
    const pending = h.pending()
    assert.ok(pending)
    assert.equal(pending.callId, 'call:ptc:1')
    assert.match(pending.key, /:ptc:1$/)
    await pending.answer({ answers: [{ id: 'q', selected: ['A'] }] })
    assert.deepEqual(await result, { answers: [{ id: 'q', selected: ['A'] }] })
  } finally { await h.close() }
})

test('an unscoped event owner falls back to the request agent identity', async () => {
  const agent = {}
  const h = harness(false, {
    owner: {},
    agent,
    scopeOf: ctx => ctx === agent ? sessionId : undefined,
  })
  try {
    const result = h.request({ waitMs: 5000, timeoutMode: 'native' })
    await Promise.resolve()
    const pending = h.pending()
    assert.ok(pending, 'the request agent identity must recover the Session')
    await pending.answer({ answers: [{ id: 'q', selected: ['B'] }] })
    assert.deepEqual(await result, { answers: [{ id: 'q', selected: ['B'] }] })
  } finally { await h.close() }
})

test('a continued PTC projection creates the card without a forwarded request', async () => {
  const h = harness(true, { callId: 'call:ptc:2' })
  try {
    const pending = h.pending()
    assert.ok(pending)
    assert.equal(pending.callId, 'call:ptc:2')
    assert.equal(pending.getSnapshot().state, 'continued')
  } finally { await h.close() }
})

test('delegates waterfall via next() when appCenterAskInterceptor claims the session', async () => {
  const claimed = new Set([sessionId])
  const h = harness(false, {
    callId: 'call:studio:1',
    get: name => name === 'appCenterAskInterceptor' ? { claims: id => claimed.has(id) } : undefined,
  })
  try {
    let nextCalled = 0
    const studioAnswer = { answers: [{ id: 'q', selected: ['A'] }] }
    const visualQuestions = [{
      id: 'q',
      question: 'Pick prototype',
      options: [{ label: 'A', visualPath: 'prototypes/a.html', visual: { path: 'prototypes/a.html', html: '<h1>A</h1>' } }],
    }]
    const result = await h.request(undefined, async () => {
      nextCalled += 1
      return studioAnswer
    }, visualQuestions)
    assert.equal(nextCalled, 1)
    assert.deepEqual(result, studioAnswer)
    assert.equal(h.pending(), undefined, 'better-ask-user must not claim composer seat while delegated')

    // Once unclaimed, requests for the same session are handled normally again
    claimed.delete(sessionId)
    const normalPromise = h.request({ waitMs: 5000, timeoutMode: 'native' })
    await Promise.resolve()
    const pending = h.pending()
    assert.ok(pending, 'unclaimed session falls back to better-ask-user normally')
    await pending.answer({ answers: [{ id: 'q', selected: ['B'] }] })
    assert.deepEqual(await normalPromise, { answers: [{ id: 'q', selected: ['B'] }] })
  } finally { await h.close() }
})
