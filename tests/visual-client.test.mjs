/** Client visual Q&A routing, rendering, sandboxed iframe, lightbox/compare, cache, and history row tests. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import React from 'react'
import { act, create } from 'react-test-renderer'

const compiled = await build({
  stdin: {
    contents: [
      "export { QuestionComposer } from './src/client/QuestionComposer.tsx';",
      "export { VisualQuestionPanel, ScaledPrototypeFrame } from './src/client/VisualQuestionPanel.tsx';",
      "export { AskHistoryRow } from './src/client/AskHistoryRow.tsx';",
      "export { PendingQuestion } from './src/client/contract/slots.ts';",
      "export { apply, QuestionCards } from './src/client/index.ts';",
      "export { hasVisualQuestion, resolveVisualLayout, countVisualPrototypes, VisualCache } from './src/client/visual.ts';",
      "export { en, zh } from './src/client/locales.ts';",
    ].join('\n'),
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-store'],
  plugins: [{
    name: 'css-at-host-boundary',
    setup(builder) {
      builder.onLoad({ filter: /\.module\.css$/ }, () => ({ contents: 'export default {}', loader: 'js' }))
    },
  }],
})

const require = createRequire(import.meta.url)
const mod = { exports: {} }
const hostPrimitives = {
  Tooltip: ({ children }) => children,
  writeClipboard: async () => true,
  Button: ({ children, icon, variant, ...props }) => React.createElement('button', props, icon, children),
  ...Object.fromEntries([
    'IconCopyOutlineRegular',
    'IconQuestionOutlineRegular',
    'IconEditOutlineRegular',
    'IconCheckOutlineRegular',
    'IconChevronDownOutlineRegular',
    'IconChevronLeftOutlineRegular',
    'IconChevronRightOutlineRegular',
    'IconChevronUpOutlineRegular',
    'IconCloseOutlineRegular',
  ].map(name => [name, () => null])),
  MarkdownText: ({ text }) => React.createElement('span', null, text),
  extractMarkdownPlainText: text => text,
}
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)((id) => {
  if (id === '@deepseek-ai/dsh-client-ui-primitives') return hostPrimitives
  if (id === '@deepseek-ai/dsh-client-store') return { defineStore: () => ({}) }
  return require(id)
}, mod, mod.exports)

const {
  apply,
  QuestionComposer,
  ScaledPrototypeFrame,
  AskHistoryRow,
  PendingQuestion,
  QuestionCards,
  hasVisualQuestion,
  resolveVisualLayout,
  countVisualPrototypes,
  VisualCache,
  en,
  zh,
} = mod.exports

const t = (key, params) => Object.entries(params ?? {}).reduce(
  (text, [name, value]) => text.replace('{' + name + '}', String(value)),
  en[key] ?? key,
)

function mountComposer(pending, extraProps = {}) {
  globalThis.window = { addEventListener() {}, removeEventListener() {} }
  globalThis.document = { addEventListener() {}, removeEventListener() {}, activeElement: null, hidden: false }
  function Surface() {
    const [progress, setProgress] = React.useState({})
    const actions = React.useMemo(() => ({
      replace: (key, value) => setProgress(previous => ({ ...previous, [key]: value })),
      clear() {},
      prune() {},
    }), [])
    return React.createElement(QuestionComposer, {
      matched: pending,
      t,
      actions,
      renderSlot: () => null,
      useStore: select => select({ progressByRequest: progress }),
      useQuestionCard: (_key, select) => select(React.useSyncExternalStore(pending.subscribe, pending.getSnapshot)),
      ...extraProps,
    })
  }
  let tree
  act(() => { tree = create(React.createElement(Surface)) })
  return {
    tree,
    close() {
      act(() => tree.unmount())
      pending.close()
      delete globalThis.window
      delete globalThis.document
    },
  }
}

test('visual helpers detect visual questions, infer layouts, and count prototypes', () => {
  const plain = [{ id: 'q1', question: 'Plain?', options: [{ label: 'A' }] }]
  assert.equal(hasVisualQuestion(plain), false)
  assert.equal(countVisualPrototypes(plain), 0)

  const optionVisuals = [{
    id: 'q2',
    question: 'Choose a card',
    options: [
      { label: 'Compact', visualPath: 'prototypes/compact.html' },
      { label: 'Expanded', visualPath: 'prototypes/expanded.html' },
    ],
  }]
  assert.equal(hasVisualQuestion(optionVisuals), true)
  assert.equal(resolveVisualLayout(optionVisuals[0]), 'tabs')
  assert.equal(countVisualPrototypes(optionVisuals), 2)

  const splitVisual = [{ id: 'q3', question: 'Approve preview?', visualPath: 'prototypes/main.html' }]
  assert.equal(hasVisualQuestion(splitVisual), true)
  assert.equal(resolveVisualLayout(splitVisual[0]), 'split')
  assert.equal(countVisualPrototypes(splitVisual), 1)

  const gridVisual = [{ ...optionVisuals[0], visualLayout: 'grid' }]
  assert.equal(resolveVisualLayout(gridVisual[0]), 'grid')

  // Bilingual dictionary completeness
  for (const key of Object.keys(zh)) {
    assert.equal(typeof en[key], 'string', `missing en key ${key}`)
  }
})

test('QuestionComposer routes option-bound visuals to first-level option tabs with auto-selection, lightbox, and standard answer submission', async () => {
  const questions = [{
    id: 'style',
    header: 'UI Style',
    question: 'Pick your preferred dashboard layout',
    options: [
      {
        label: 'Minimal Sidebar (Recommended)',
        description: 'Clean navigation rail',
        visualPath: 'prototypes/minimal.html',
        visual: { path: 'prototypes/minimal.html', html: '<h1>Minimal</h1>' },
      },
      {
        label: 'Dense Workbench',
        description: 'Multi-pane layout',
        visualPath: 'prototypes/dense.html',
        visual: { path: 'prototypes/dense.html', html: '<h1>Dense</h1>' },
      },
      {
        label: 'Broken Prototype',
        visualPath: 'prototypes/missing.html',
        visual: { path: 'prototypes/missing.html', error: 'Visual HTML file not found' },
      },
    ],
  }]

  const pending = new PendingQuestion('session-v1', questions, 'call-v1')
  let submitted
  pending.attachWaterfall({
    deadline: undefined,
    resolve: value => { submitted = value },
    reject() {},
    delegate() {},
  })

  const h = mountComposer(pending)
  try {
    // Routed to VisualQuestionPanel in first-level option-tabs mode
    assert.ok(h.tree.root.findByProps({ 'data-visual-question': 'true' }))
    assert.ok(h.tree.root.findByProps({ 'data-visual-layout': 'tabs' }))

    // Options render as first-level tabs (no duplicate radio list below!)
    const tabs = h.tree.root.findAllByProps({ role: 'tab' })
    assert.equal(tabs.length, 3)

    // Active tab renders sandboxed iframe with srcDoc
    const firstIframe = h.tree.root.findByType('iframe')
    assert.equal(firstIframe.props.sandbox, 'allow-scripts')
    assert.equal(firstIframe.props.srcDoc, '<h1>Minimal</h1>')

    // Switching to broken tab shows graceful fallback badge
    act(() => tabs[2].props.onClick())
    const errNode = h.tree.root.findByProps({ 'data-visual-error': 'true' })
    assert.ok(errNode.findAllByType('span').some(span => span.children.includes('Visual HTML file not found')))

    // Clicking second tab switches preview AND automatically selects Dense Workbench (single-select!)
    act(() => tabs[1].props.onClick())
    assert.equal(h.tree.root.findByType('iframe').props.srcDoc, '<h1>Dense</h1>')

    // Open Expand lightbox on option 1 and toggle Compare view
    const expandBtn = h.tree.root.findByProps({ 'data-visual-expand': 'option-1' })
    act(() => expandBtn.props.onClick())
    assert.ok(h.tree.root.findByProps({ 'data-visual-lightbox': 'true' }))
    const compareBtn = h.tree.root.findAllByType('button').find(b => b.children.includes(en['visual.compare']))
    act(() => compareBtn.props.onClick())
    assert.ok(h.tree.root.findByProps({ 'data-visual-compare': 'true' }))
    const closeBtn = h.tree.root.findByProps({ 'aria-label': en['visual.closeModal'] })
    act(() => closeBtn.props.onClick())
    assert.equal(h.tree.root.findAllByProps({ 'data-visual-lightbox': 'true' }).length, 0)

    // Add custom feedback + submit (Dense Workbench was already selected by clicking its tab!)
    const textarea = h.tree.root.findByType('textarea')
    act(() => textarea.props.onChange({ target: { value: 'Make sidebar collapsible' } }))

    const submitBtn = h.tree.root.findAllByType('button').find(node => node.children.includes('submit'))
    await act(async () => submitBtn.props.onClick())
    assert.deepEqual(submitted, {
      answers: [{
        id: 'style',
        selected: ['Dense Workbench'],
        custom: 'Make sidebar collapsible',
      }],
    })
  } finally {
    h.close()
  }
})

test('QuestionComposer routes question-level visualPath to split layout and supports multi-select & tabs', async () => {
  const splitQuestions = [{
    id: 'split-q',
    question: 'How does this floating widget look?',
    visualPath: 'prototypes/widget.html',
    visual: { path: 'prototypes/widget.html', html: '<div>Widget</div>' },
    multiSelect: true,
    options: [{ label: 'Compact' }, { label: 'Always on top' }],
  }]
  const pending = new PendingQuestion('session-v2', splitQuestions, 'call-v2')
  let submitted
  pending.attachWaterfall({
    deadline: undefined,
    resolve: value => { submitted = value },
    reject() {},
    delegate() {},
  })

  const h = mountComposer(pending)
  try {
    assert.ok(h.tree.root.findByProps({ 'data-visual-layout': 'split' }))
    const iframes = h.tree.root.findAllByType('iframe')
    assert.equal(iframes.length, 1)
    assert.equal(iframes[0].props.sandbox, 'allow-scripts')
    assert.equal(iframes[0].props.srcDoc, '<div>Widget</div>')

    const c1 = h.tree.root.find(node => node.type === 'button' && node.props['aria-label'] === 'Compact')
    const c2 = h.tree.root.find(node => node.type === 'button' && node.props['aria-label'] === 'Always on top')
    act(() => c1.props.onClick())
    act(() => c2.props.onClick())
    const submitBtn = h.tree.root.findAllByType('button').find(node => node.children.includes('submit'))
    await act(async () => submitBtn.props.onClick())
    assert.deepEqual(submitted, {
      answers: [{ id: 'split-q', selected: ['Compact', 'Always on top'] }],
    })
  } finally {
    h.close()
  }
})

test('QuestionComposer leaves ordinary non-visual questions on QuestionFlow untouched', () => {
  const plain = [{ id: 'q', question: 'Plain choice?', options: [{ label: 'Yes' }, { label: 'No' }] }]
  const pending = new PendingQuestion('session-plain', plain, 'call-plain')
  const h = mountComposer(pending)
  try {
    assert.equal(h.tree.root.findAllByProps({ 'data-visual-question': 'true' }).length, 0)
    assert.equal(h.tree.root.findAllByType('iframe').length, 0)
  } finally {
    h.close()
  }
})

test('AskHistoryRow preserves visualPath, renders prototype badge, and QuestionCards hydrates cached HTML on review', () => {
  const argsRaw = JSON.stringify({
    questions: [{
      id: 'ui',
      question: 'Pick layout',
      visualLayout: 'grid',
      options: [
        { label: 'A', visualPath: 'prototypes/a.html' },
        { label: 'B', visualPath: 'prototypes/b.html' },
      ],
    }],
  })
  const answers = [{ id: 'ui', selected: ['A'] }]

  // Populate QuestionCards cache from an earlier live request
  const published = []
  const cards = new QuestionCards((pending) => {
    published.push(pending)
    return () => {}
  })
  const liveCard = cards.ensure('session-hist', [{
    id: 'ui',
    question: 'Pick layout',
    visualLayout: 'grid',
    options: [
      { label: 'A', visualPath: 'prototypes/a.html', visual: { path: 'prototypes/a.html', html: '<h1>A</h1>' } },
      { label: 'B', visualPath: 'prototypes/b.html', visual: { path: 'prototypes/b.html', html: '<h1>B</h1>' } },
    ],
  }], 'call-hist')
  liveCard.remove()

  let reviewedRecord
  let tree
  try {
    act(() => {
      tree = create(React.createElement(AskHistoryRow, {
        callId: 'call-hist',
        phase: 'result',
        block: {
          kind: 'tool-result',
          call: { argsRaw },
          content: [{ type: 'text', text: JSON.stringify({ answers }) }],
        },
        t,
        useProjection: (_key, select) => select(undefined),
        useQuestionPanelLive: (_key, select = v => v) => select(false),
        revealPanel: () => false,
        reviewPanel: (id, record) => {
          reviewedRecord = record
          return cards.review('session-hist', id, record)
        },
      }))
    })
    const badge = tree.root.findByProps({ 'data-visual-history-badge': '2' })
    assert.ok(JSON.stringify(badge.children).includes('2 prototypes'))

    const reviewBtn = tree.root.findAllByType('button').find(node => node.props['data-history-action'] === 'review')
    act(() => reviewBtn.props.onClick())
    assert.equal(reviewedRecord.questions[0].visualLayout, 'grid')
    assert.equal(reviewedRecord.questions[0].options[0].visualPath, 'prototypes/a.html')

    // Review card hydrated from VisualCache carries the cached HTML
    const reviewPending = published.at(-1)
    assert.equal(reviewPending.questions[0].options[0].visual.html, '<h1>A</h1>')
    assert.equal(reviewPending.questions[0].options[1].visual.html, '<h1>B</h1>')
  } finally {
    if (tree) act(() => tree.unmount())
    cards.dispose()
  }
})

test('VisualCache enforces bounded LRU capacity', () => {
  const cache = new VisualCache(2)
  cache.remember('s', 'c1', [{ id: 'q', question: 'Q1', visualPath: 'a.html', visual: { path: 'a.html', html: '<p>1</p>' } }])
  cache.remember('s', 'c2', [{ id: 'q', question: 'Q2', visualPath: 'b.html', visual: { path: 'b.html', html: '<p>2</p>' } }])
  cache.remember('s', 'c3', [{ id: 'q', question: 'Q3', visualPath: 'c.html', visual: { path: 'c.html', html: '<p>3</p>' } }])
  assert.equal(cache.size, 2)
  const h1 = cache.hydrate('s', 'c1', [{ id: 'q', question: 'Q1', visualPath: 'a.html' }])
  assert.equal(h1[0].visual, undefined, 'oldest entry evicted')
  const h3 = cache.hydrate('s', 'c3', [{ id: 'q', question: 'Q3', visualPath: 'c.html' }])
  assert.equal(h3[0].visual.html, '<p>3</p>')
})

test('VisualQuestionPanel supports tabs layout and cold-cache Host fetch fallback', async () => {
  const prevFetch = globalThis.fetch
  const requestedUrls = []
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url))
    return new Response(JSON.stringify({ path: 'prototypes/tab-b.html', html: '<h2>Fetched Tab B</h2>' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  const questions = [{
    id: 'tabs-q',
    question: 'Compare tabbed prototypes',
    visualLayout: 'tabs',
    options: [
      { label: 'Tab A', visualPath: 'prototypes/tab-a.html', visual: { path: 'prototypes/tab-a.html', html: '<h2>Tab A</h2>' } },
      { label: 'Tab B', visualPath: 'prototypes/tab-b.html' },
    ],
  }]
  const pending = new PendingQuestion('session-tabs', questions, 'call-tabs', undefined, [{ id: 'tabs-q', selected: ['Tab B'] }])
  const h = mountComposer(pending)
  try {
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    assert.ok(h.tree.root.findByProps({ 'data-visual-layout': 'tabs' }))
    assert.equal(requestedUrls.length, 1)
    assert.match(requestedUrls[0], /\/api\/better-ask-user\/visual\?sessionId=session-tabs&path=prototypes%2Ftab-b\.html/)
    const tabs = h.tree.root.findAllByProps({ role: 'tab' })
    assert.equal(tabs.length, 2)
    act(() => tabs[1].props.onClick())
    const iframe = h.tree.root.findByType('iframe')
    assert.equal(iframe.props.sandbox, 'allow-scripts')
    assert.equal(iframe.props.srcDoc, '<h2>Fetched Tab B</h2>')
  } finally {
    h.close()
    globalThis.fetch = prevFetch
  }
})

test('ScaledPrototypeFrame scales narrow containers proportionally and compare modal toggles Fit vs 1:1', async () => {
  const prevRO = globalThis.ResizeObserver
  const listeners = []
  globalThis.ResizeObserver = class MockResizeObserver {
    constructor(cb) { this.cb = cb }
    observe() { listeners.push(this.cb) }
    disconnect() {}
  }

  let frameTree
  try {
    act(() => {
      frameTree = create(React.createElement(ScaledPrototypeFrame, {
        html: '<div>Desktop Prototype</div>',
        title: 'Desktop',
        fit: true,
        logicalWidth: 900,
      }), {
        createNodeMock: () => ({ clientWidth: 450, clientHeight: 300 }),
      })
    })
    const host = frameTree.root.findByProps({ 'data-scaled-frame': 'fit' })
    assert.equal(host.props['data-scale'], '0.500')
    const iframe = frameTree.root.findByType('iframe')
    assert.equal(iframe.props.style.width, '900px')
    assert.equal(iframe.props.style.height, '600px')
    assert.equal(iframe.props.style.transform, 'scale(0.5)')
    assert.equal(iframe.props.style.transformOrigin, 'top left')
    act(() => frameTree.unmount())
  } finally {
    globalThis.ResizeObserver = prevRO
  }

  // Verify compare modal CSS layout invariants (adaptive --compare-cols, full-height fill, sticky header flex-shrink: 0)
  const cssText = await readFile(new URL('../src/client/VisualQuestionPanel.module.css', import.meta.url), 'utf8')
  assert.match(cssText, /\.modalCompareGrid\s*\{[^}]*grid-template-columns:\s*repeat\(var\(--compare-cols,\s*2\),\s*minmax\(0,\s*1fr\)\)/)
  assert.match(cssText, /\.modalCompareGridFill\s*\{[^}]*height:\s*100%/)
  assert.match(cssText, /\.modalCompareHead\s*\{[^}]*flex-shrink:\s*0/)

  // Verify modal compare scale toggle switches between fit and native 1:1
  const questions = [{
    id: 'cmp',
    question: 'Compare 4 options',
    options: [
      { label: 'One', visualPath: '1.html', visual: { path: '1.html', html: '<p>1</p>' } },
      { label: 'Two', visualPath: '2.html', visual: { path: '2.html', html: '<p>2</p>' } },
    ],
  }]
  const pending = new PendingQuestion('s-cmp', questions, 'c-cmp')
  const h = mountComposer(pending)
  try {
    const compareBtn = h.tree.root.findByProps({ 'aria-label': en['visual.compare'] })
    act(() => compareBtn.props.onClick())
    assert.equal(h.tree.root.findByProps({ 'data-visual-compare': 'true' }).props['data-visual-compare-scale'], 'fit')
    const nativeBtn = h.tree.root.findByProps({ 'data-visual-scale-mode': 'native' })
    act(() => nativeBtn.props.onClick())
    assert.equal(h.tree.root.findByProps({ 'data-visual-compare': 'true' }).props['data-visual-compare-scale'], 'native')
    const fitBtn = h.tree.root.findByProps({ 'data-visual-scale-mode': 'fit' })
    act(() => fitBtn.props.onClick())
    assert.equal(h.tree.root.findByProps({ 'data-visual-compare': 'true' }).props['data-visual-compare-scale'], 'fit')
  } finally {
    h.close()
  }
})

test('embedded Let AI decide button works on both VisualQuestionPanel and standard QuestionFlow', async () => {
  // 1) VisualQuestionPanel with embedded: true
  const visualQuestions = [
    { id: 'v1', question: 'Layout?', options: [{ label: 'A', visualPath: 'a.html', visual: { path: 'a.html', html: '<p>A</p>' } }] },
    { id: 'v2', question: 'Theme?', options: [{ label: 'Light' }] },
  ]
  const visualPending = new PendingQuestion('s-ai-1', visualQuestions, 'c-ai-1')
  let visualAnswer
  let visualCallbackCount = 0
  visualPending.attachWaterfall({ deadline: undefined, resolve: v => { visualAnswer = v }, reject() {}, delegate() {} })
  const hv = mountComposer(visualPending, {
    embedded: true,
    letAiDecideLabel: 'AI Decide Now',
    letAiDecideMessage: 'Pick best defaults automatically.',
    onLetAiDecide: () => { visualCallbackCount += 1 },
  })
  try {
    assert.equal(hv.tree.root.findByProps({ 'data-visual-question': 'true' }).props['data-embedded'], 'true')
    const aiBtn = hv.tree.root.findByProps({ 'data-let-ai-decide': 'true' })
    assert.equal(aiBtn.children.includes('AI Decide Now'), true)
    await act(async () => aiBtn.props.onClick())
    assert.deepEqual(visualAnswer, {
      answers: [
        { id: 'v1', selected: [], custom: 'Pick best defaults automatically.' },
        { id: 'v2', selected: [], custom: 'Pick best defaults automatically.' },
      ],
    })
    assert.equal(visualCallbackCount, 1)
  } finally {
    hv.close()
  }

  // 2) Standard QuestionFlow with embedded: true
  const textQuestions = [{ id: 't1', question: 'What should we change?', options: [{ label: 'UI' }, { label: 'Logic' }] }]
  const textPending = new PendingQuestion('s-ai-2', textQuestions, 'c-ai-2')
  let textAnswer
  let textCallbackCount = 0
  textPending.attachWaterfall({ deadline: undefined, resolve: v => { textAnswer = v }, reject() {}, delegate() {} })
  const ht = mountComposer(textPending, {
    embedded: true,
    onLetAiDecide: () => { textCallbackCount += 1 },
  })
  try {
    const aiBtn = ht.tree.root.findByProps({ 'data-let-ai-decide': 'true' })
    await act(async () => aiBtn.props.onClick())
    assert.deepEqual(textAnswer, {
      answers: [{ id: 't1', selected: [], custom: en['action.letAiDecideMessage'] }],
    })
    assert.equal(textCallbackCount, 1)
  } finally {
    ht.close()
  }

  // 3) Default non-embedded QuestionFlow does NOT render Let AI Decide button
  const plainPending = new PendingQuestion('s-ai-3', textQuestions, 'c-ai-3')
  const hp = mountComposer(plainPending)
  try {
    assert.equal(hp.tree.root.findAllByProps({ 'data-let-ai-decide': 'true' }).length, 0)
  } finally {
    hp.close()
  }
})

test('betterAskUserEmbed service exposes live pending questions and inline EmbeddedQuestionPanel', async () => {
  const sessionId = 'studio-session-1'
  const provided = new Map()
  const disposers = []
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
      bind: () => t,
    },
    slots: { inject: () => () => {}, register: () => () => {} },
    uiConversation: { events: { register() {} } },
    reflect: {
      provide(name, service) {
        provided.set(name, service)
        return () => { provided.delete(name) }
      },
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

  apply(ctx)
  const embed = provided.get('betterAskUserEmbed')
  assert.ok(embed, 'apply must provide betterAskUserEmbed via ctx.reflect.provide')
  assert.equal(embed.getPending(sessionId), null)

  let notifications = 0
  const unsub = embed.subscribe(() => { notifications += 1 })
  globalThis.window = { addEventListener() {}, removeEventListener() {} }
  globalThis.document = { addEventListener() {}, removeEventListener() {}, activeElement: null, hidden: false }

  let tree
  let aiDecideCalls = 0
  try {
    act(() => {
      tree = create(React.createElement(embed.EmbeddedQuestionPanel, {
        sessionId,
        onLetAiDecide: () => { aiDecideCalls += 1 },
      }))
    })
    assert.equal(tree.toJSON(), null, 'renders nothing when no ask is pending')

    // Trigger a live visual question request for studio-session-1
    let answerPromise
    act(() => {
      answerPromise = requestListener.call({}, {
        questions: [{
          id: 'embed-q',
          question: 'Pick embedded prototype',
          options: [
            { label: 'Card A', visualPath: 'a.html', visual: { path: 'a.html', html: '<h1>Card A</h1>' } },
          ],
        }],
        wait: { callId: 'embed-call-1' },
      }, () => assert.fail('embed test owns request'))
    })

    assert.ok(notifications > 0, 'embed.subscribe must notify when a card arrives')
    const pending = embed.getPending(sessionId)
    assert.ok(pending, 'embed.getPending must return active PendingQuestion')
    assert.equal(pending.callId, 'embed-call-1')
    assert.ok(tree.root.findByProps({ 'data-visual-question': 'true', 'data-embedded': 'true' }))
    assert.equal(tree.root.findByType('iframe').props.srcDoc, '<h1>Card A</h1>')

    // Clicking Let AI Decide settles the waterfall and clears the embedded panel
    const aiBtn = tree.root.findByProps({ 'data-let-ai-decide': 'true' })
    await act(async () => {
      aiBtn.props.onClick()
      await answerPromise
    })
    const settled = await answerPromise
    assert.deepEqual(settled, {
      answers: [{ id: 'embed-q', selected: [], custom: en['action.letAiDecideMessage'] }],
    })
    assert.equal(aiDecideCalls, 1)
    assert.equal(embed.getPending(sessionId), null, 'non-timed card clears after settlement')
  } finally {
    unsub()
    if (tree) act(() => tree.unmount())
    for (const dispose of disposers.reverse()) await dispose?.()
    delete globalThis.window
    delete globalThis.document
  }
})
