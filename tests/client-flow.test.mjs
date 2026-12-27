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
  const provided = new Map()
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
    reflect: {
      provide: (name, value) => {
        provided.set(name, value)
        return () => { if (provided.get(name) === value) provided.delete(name) }
      },
    },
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
    service: (name) => provided.get(name),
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

test('betterAskUserScope hot-switches session scope: delegates when downstream answers, falls back to vanilla official card when next() returns symbol', async () => {
  const REMOTE_EVENT_NEXT = Symbol('api-gateway.remote-event.next')
  const h = harness(true, { callId: 'call:scope:1' })
  try {
    const scope = h.service('betterAskUserScope')
    assert.ok(scope, 'client must expose betterAskUserScope service')
    assert.equal(scope.getSessionScopeFilter(), null)
    assert.ok(h.pending(), 'default all scope publishes continued card')

    // Restrict scope to exclude this session -> continued card stays answerable with vanilla defaults (better cleared)
    scope.setSessionScopeFilter(id => id === 'app-center-only-session')
    assert.equal(scope.isSessionInScope(sessionId), false)
    const continuedCard = h.pending()
    assert.ok(continuedCard, 'continued card remains answerable when ui-user-questions is disabled')
    assert.equal(continuedCard.snapshot().waitMs, undefined)
    assert.equal(continuedCard.snapshot().timeoutMode, undefined)

    // Case 1: Downstream listener answers next() (non-symbol) -> return downstream answer directly
    let nextCalls = 0
    const officialAnswer = { answers: [{ id: 'q', selected: ['A'] }] }
    const delegated = await h.request(
      { waitMs: 9000, timeoutMode: 'default', defaultAnswer: officialAnswer },
      async () => {
        nextCalls += 1
        return officialAnswer
      },
    )
    assert.equal(nextCalls, 1)
    assert.deepEqual(delegated, officialAnswer)

    // Case 2: No downstream listener (ui-user-questions disabled -> next() returns REMOTE_EVENT_NEXT symbol)
    // -> falls back to vanilla official card with better=undefined (no waitMs/auto-select/visual enhancements)
    const visualQuestions = [{
      id: 'q',
      question: 'Pick',
      visualPath: 'prototypes/a.html',
      visual: { path: 'prototypes/a.html', html: '<h1>A</h1>' },
      options: [
        { label: 'A', visualPath: 'prototypes/a.html', visual: { path: 'prototypes/a.html', html: '<h1>A</h1>' } },
        { label: 'B' },
      ],
    }]
    const hVanilla = harness(false, { callId: 'call:scope:vanilla' })
    try {
      const vanillaScope = hVanilla.service('betterAskUserScope')
      vanillaScope.setSessionScopeFilter(id => id === 'app-center-only-session')
      let vanillaNextCalls = 0
      const pendingPromise = hVanilla.request(
        { waitMs: 9000, timeoutMode: 'default', defaultAnswer: { answers: [{ id: 'q', selected: ['B'] }], autoSelected: true } },
        async () => {
          vanillaNextCalls += 1
          return REMOTE_EVENT_NEXT
        },
        visualQuestions,
      )
      await Promise.resolve()
      await Promise.resolve()
      assert.equal(vanillaNextCalls, 1)
      const vanillaCard = hVanilla.pending()
      assert.ok(vanillaCard, 'falls back to vanilla card when next() returns symbol')
      assert.equal(vanillaCard.hasVisual, false, 'vanilla fallback strips visual enhancements')
      assert.equal(vanillaCard.snapshot().waitMs, undefined, 'vanilla fallback clears Better Ask waitMs')
      assert.equal(vanillaCard.snapshot().timeoutMode, 'native', 'vanilla fallback forces native timeout mode')
      // Native timeout must reject with ASK_TIMED_OUT instead of auto-selecting defaultAnswer
      const observed = pendingPromise.then(value => ({ value }), error => ({ error }))
      vanillaCard.timeout()
      const outcome = await observed
      assert.equal(outcome.error?.code, 'ASK_TIMED_OUT')
    } finally {
      await hVanilla.close()
    }

    // Hot-switch back to null ('all') -> session is back in scope immediately
    scope.setSessionScopeFilter(null)
    assert.equal(scope.isSessionInScope(sessionId), true)
    assert.ok(h.pending())

    assert.throws(() => scope.setSessionScopeFilter('invalid'), TypeError)
  } finally { await h.close() }
})

test('external betterAskScope provider and appCenterAskInterceptor.shouldUseBetterAsk delegate via next()', async () => {
  let allow = false
  const listeners = new Set()
  const h = harness(false, {
    callId: 'call:ext-scope:1',
    get: name => name === 'betterAskScope'
      ? {
          shouldHandle: (id, req) => allow || Boolean(req?.better),
          subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
        }
      : undefined,
  })
  try {
    // Without request.better and allow=false -> delegates to official ui-user-questions
    let nextCalls = 0
    const res = await h.request(undefined, async () => {
      nextCalls += 1
      return { answers: [{ id: 'q', selected: ['A'] }] }
    })
    assert.equal(nextCalls, 1)
    assert.deepEqual(res, { answers: [{ id: 'q', selected: ['A'] }] })
    assert.equal(h.pending(), undefined)

    // With request.better present -> handled by better-ask-user
    const handled = h.request({ waitMs: 5000, timeoutMode: 'native' })
    await Promise.resolve()
    const pending = h.pending()
    assert.ok(pending)
    await pending.answer({ answers: [{ id: 'q', selected: ['B'] }] })
    assert.deepEqual(await handled, { answers: [{ id: 'q', selected: ['B'] }] })

    // External notify when allow flips true + projection exists
    allow = true
    h.project()
    for (const fn of listeners) fn()
    assert.ok(h.pending())
  } finally { await h.close() }

  // Also verify appCenterAskInterceptor.shouldUseBetterAsk delegates cleanly
  let allowViaInterceptor = false
  const h2 = harness(false, {
    callId: 'call:int-scope:1',
    get: name => name === 'appCenterAskInterceptor'
      ? { claims: () => false, shouldUseBetterAsk: () => allowViaInterceptor }
      : undefined,
  })
  try {
    let nextCalls = 0
    const res = await h2.request(undefined, async () => {
      nextCalls += 1
      return { answers: [{ id: 'q', selected: ['A'] }] }
    })
    assert.equal(nextCalls, 1)
    assert.deepEqual(res, { answers: [{ id: 'q', selected: ['A'] }] })
    assert.equal(h2.pending(), undefined)

    allowViaInterceptor = true
    const handled = h2.request({ waitMs: 5000, timeoutMode: 'native' })
    await Promise.resolve()
    const pending = h2.pending()
    assert.ok(pending)
    await pending.answer({ answers: [{ id: 'q', selected: ['B'] }] })
    assert.deepEqual(await handled, { answers: [{ id: 'q', selected: ['B'] }] })
  } finally { await h2.close() }
})

test('request.timeout wires watchTimeout autoReject countdown and holdTimeout on interaction', async () => {
  const disposers = []
  const seats = new Map()
  let listener
  const watchCalls = []
  const holdCalls = []
  let pushFrame
  let finishWatch
  const listSubscribers = new Set()
  let mainViewCount = 0
  const ctx = {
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
      scopeOf: () => sessionId,
      list: {
        getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId, retainedBy: { mainView: mainViewCount } } } }),
        subscribe(fn) { listSubscribers.add(fn); return () => listSubscribers.delete(fn) },
      },
      binding: () => ({ session: { projections: { faceOf: () => ({ getSnapshot: () => ({ active: [], settled: [] }), subscribe: () => () => {} }) } } }),
    },
    remote: {
      $on(name, handler) { assert.equal(name, 'user-questions/request'); listener = handler },
      userQuestions: {
        answer: async () => ({ ok: true, value: true }),
        watchTimeout(sid, id, signal) {
          watchCalls.push({ sid, id })
          const queue = []
          let waiting
          pushFrame = (frame) => {
            if (waiting) { const resolve = waiting; waiting = undefined; resolve({ done: false, value: frame }) }
            else queue.push({ done: false, value: frame })
          }
          finishWatch = () => {
            if (waiting) { const resolve = waiting; waiting = undefined; resolve({ done: true }) }
            else queue.push({ done: true })
          }
          signal.addEventListener('abort', finishWatch, { once: true })
          return {
            [Symbol.asyncIterator]() { return this },
            next() {
              if (queue.length > 0) return Promise.resolve(queue.shift())
              return new Promise(resolve => { waiting = resolve })
            },
          }
        },
        async holdTimeout(sid, id) {
          holdCalls.push({ sid, id })
          pushFrame?.({ held: true })
          return { ok: true, value: true }
        },
      },
    },
  }
  apply(ctx)
  try {
    const requestPromise = listener.call(
      {},
      { questions, timeout: { id: 'timeout-1' } },
      () => assert.fail('client should handle request'),
    )
    await Promise.resolve()
    const pending = [...seats.values()][0]
    assert.ok(pending)
    assert.deepEqual(watchCalls, [{ sid: sessionId, id: 'timeout-1' }])
    pushFrame({ remainingMs: 12000 })
    await Promise.resolve()
    await Promise.resolve()
    const autoReject = pending.snapshot().autoReject
    assert.ok(autoReject, 'watchTimeout frame populates autoReject countdown')
    assert.ok(autoReject.remainingMs > 0 && autoReject.remainingMs <= 12000)

    // Interacting calls holdTimeout and clears autoReject once { held: true } arrives
    autoReject.hold()
    await Promise.resolve()
    await Promise.resolve()
    assert.deepEqual(holdCalls, [{ sid: sessionId, id: 'timeout-1' }])
    assert.equal(pending.snapshot().autoReject, undefined)

    await pending.answer({ answers: [{ id: 'q', selected: ['A'] }] })
    assert.deepEqual(await requestPromise, { answers: [{ id: 'q', selected: ['A'] }] })
  } finally {
    finishWatch?.()
    for (const dispose of disposers.reverse()) await dispose?.()
  }
})
