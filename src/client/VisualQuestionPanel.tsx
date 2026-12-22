/** Visual HTML prototype Q&A panel: sandboxed iframe cards, split/tabs layouts, lightbox & compare modal. */
import {
  useEffect, useMemo, useRef, useState,
  type ChangeEvent, type FocusEvent, type KeyboardEvent,
} from 'react'
import clsx from 'clsx'
import {
  Button, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular,
  IconEditOutlineRegular, MarkdownText,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PendingQuestion, QuestionAnswer, QuestionCardSnapshot, QuestionComposerProps } from './contract/slots.ts'
import type { QuestionDraftAnswer, QuestionDraftProgress } from './draft-store.ts'
import { QuestionWaitBar } from './QuestionWaitBar.tsx'
import {
  fetchVisualFromHost,
  hasOptionVisuals,
  hasQuestionVisual,
  resolveVisualLayout,
  visualPathLabel,
  type VisualPayload,
  type VisualQuestionItem,
  type VisualQuestionOption,
} from './visual.ts'
import css from './VisualQuestionPanel.module.css'

type Feedback =
  | { key: 'error.incomplete' | 'error.unanswered' | 'error.unavailable' | 'error.resubmit' | 'status.sent' }
  | { text: string }

const REMOVED_CARD: QuestionCardSnapshot = {
  state: 'open', waitState: 'counting', countdown: undefined, channel: 'none', closed: true,
}

function parseRecommendedLabel(label: string): { label: string; recommended: boolean } {
  const suffix = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i
  return suffix.test(label)
    ? { label: label.replace(suffix, ''), recommended: true }
    : { label, recommended: false }
}

function isQuestionDraftProgress(value: unknown, questionCount: number): value is QuestionDraftProgress {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const progress = value as Record<string, unknown>
  if (typeof progress.index !== 'number' || !Number.isInteger(progress.index)
    || progress.index < 0 || progress.index >= questionCount
    || !Array.isArray(progress.drafts) || progress.drafts.length !== questionCount
    || (progress.wait !== undefined && progress.wait !== 'editing' && progress.wait !== 'waiting')) return false
  return progress.drafts.every((item: unknown) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false
    const draft = item as Record<string, unknown>
    return Array.isArray(draft.selected) && draft.selected.every((label: unknown) => typeof label === 'string')
      && typeof draft.custom === 'string' && typeof draft.skipped === 'boolean'
  })
}

function isComposing(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return event.nativeEvent.isComposing || Reflect.get(event.nativeEvent, 'keyCode') === 229
}

function ExpandIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 2h4v4M14 2l-5 5M6 14H2v-4M2 14l5-5" />
    </svg>
  )
}

function CompareIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.5" y="2.5" width="5" height="11" rx="1" />
      <rect x="9.5" y="2.5" width="5" height="11" rx="1" />
    </svg>
  )
}

function PrototypeBadgeIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M2 6h12M6 6v7.5" />
    </svg>
  )
}

interface PreviewItem {
  readonly id: string
  readonly title: string
  readonly optionLabel?: string
  readonly visualPath?: string
  readonly visual?: VisualPayload
}

interface LightboxState {
  readonly activeId: string
  readonly compare: boolean
  readonly fitScale: boolean
}

const DEFAULT_LOGICAL_WIDTH = 900

/**
 * Auto-scaled iframe container: renders desktop HTML prototypes at a logical width
 * (default 900px) and scales them down proportionally via `transform: scale(...)`
 * whenever the host box is narrower, eliminating horizontal clipping and scrollbars.
 */
export function ScaledPrototypeFrame({
  html,
  title,
  fit = true,
  logicalWidth = DEFAULT_LOGICAL_WIDTH,
}: {
  html: string
  title: string
  fit?: boolean
  logicalWidth?: number
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 })

  useEffect(() => {
    if (!fit) return
    const node = hostRef.current
    if (node === null) return
    const update = (width: number, height: number) => {
      setSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }))
    }
    if (typeof node.clientWidth === 'number' && node.clientWidth > 0) {
      update(node.clientWidth, node.clientHeight ?? 0)
    }
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect !== undefined) update(rect.width, rect.height)
    })
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [fit])

  const shouldScale = fit && size.width > 0 && size.width < logicalWidth
  const scale = shouldScale ? size.width / logicalWidth : 1
  const scaledHeight = shouldScale && size.height > 0 ? Math.ceil(size.height / scale) : undefined

  return (
    <div
      ref={hostRef}
      className={css.scaledHost}
      data-scaled-frame={fit ? 'fit' : 'native'}
      data-scale={shouldScale ? scale.toFixed(3) : '1'}
    >
      {shouldScale ? (
        <iframe
          className={css.scaledIframe}
          sandbox="allow-scripts"
          srcDoc={html}
          title={title}
          style={{
            width: `${String(logicalWidth)}px`,
            height: scaledHeight !== undefined ? `${String(scaledHeight)}px` : '100%',
            transform: `scale(${String(scale)})`,
            transformOrigin: 'top left',
          }}
        />
      ) : (
        <iframe
          className={css.iframe}
          sandbox="allow-scripts"
          srcDoc={html}
          title={title}
        />
      )}
    </div>
  )
}

export type VisualQuestionPanelProps =
  { pending: PendingQuestion }
  & Pick<
    QuestionComposerProps,
    't' | 'useStore' | 'useQuestionCard' | 'actions' | 'embedded' | 'onLetAiDecide' | 'letAiDecideLabel' | 'letAiDecideMessage'
  >

export function VisualQuestionPanel({
  pending,
  t,
  useStore,
  useQuestionCard,
  actions,
  embedded,
  onLetAiDecide,
  letAiDecideLabel,
  letAiDecideMessage,
}: VisualQuestionPanelProps) {
  const questions = pending.questions as readonly VisualQuestionItem[]
  const review = pending.review
  const markdownLabels = useMemo(() => ({
    code: { copyLabel: t('copy'), copiedLabel: t('copied'), toolbarLabels: { codeLabel: t('codeBlock.title'), wrapLabel: t('codeBlock.wrap'), unwrapLabel: t('codeBlock.unwrap') } },
    footnotes: t('markdown.footnotes'),
  }), [t])

  const initialDrafts = useMemo<QuestionDraftAnswer[]>(() => {
    const recorded = new Map((review ?? []).map(answer => [answer.id, answer]))
    return questions.map((item) => {
      const answer = recorded.get(item.id)
      const custom = answer?.custom ?? ''
      const firstLabel = item.options?.[0]?.label
      const recommended = review === undefined && firstLabel !== undefined && parseRecommendedLabel(firstLabel).recommended
        ? firstLabel
        : undefined
      return {
        selected: answer === undefined && recommended !== undefined ? [recommended] : [...answer?.selected ?? []],
        custom,
        skipped: answer !== undefined && answer.selected.length === 0 && custom === '',
      }
    })
  }, [questions, review])

  const stored = useStore(state => state.progressByRequest[pending.key])
  const validStored = isQuestionDraftProgress(stored, questions.length) ? stored : undefined
  const storedProgress = review === undefined ? validStored : undefined
  const index = validStored?.index ?? 0
  const drafts = storedProgress?.drafts ?? initialDrafts

  const [busy, setBusy] = useState<'answer' | 'cancel' | null>(null)
  const [error, setError] = useState<Feedback | null>(null)
  const [minimized, setMinimized] = useState(false)
  const [activeTabIndex, setActiveTabIndex] = useState(0)
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)
  const [fetchedVisuals, setFetchedVisuals] = useState<Record<string, VisualPayload>>({})

  const card = useQuestionCard(pending.key, snapshot => snapshot ?? REMOVED_CARD)
  const canSubmit = !card.closed && card.channel !== 'none'
  const locked = busy !== null || review !== undefined
  const sentVia = useRef<'waterfall' | null>(null)
  const answerSurface = useRef<HTMLElement>(null)
  const fsDialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (sentVia.current !== 'waterfall' || card.state !== 'continued') return
    sentVia.current = null
    setBusy(null)
    setError({ key: 'error.resubmit' })
  }, [card.state])

  useEffect(() => {
    if (card.closed) actions.clear(pending.key)
  }, [actions, card.closed, pending.key])

  useEffect(() => {
    actions.prune(pending.liveKeys())
  }, [actions, pending])

  useEffect(() => {
    setActiveTabIndex(0)
    setLightbox(null)
  }, [index, pending.key])

  // Cold-cache fallback: fetch missing HTML prototypes from the authenticated Host route
  // (e.g. when reviewing a historical visual ask after a full browser reload).
  useEffect(() => {
    const missingPaths = new Set<string>()
    for (const q of questions) {
      if (typeof q.visualPath === 'string' && q.visualPath.trim() !== '' && q.visual === undefined && fetchedVisuals[q.visualPath] === undefined) {
        missingPaths.add(q.visualPath)
      }
      for (const opt of q.options ?? []) {
        if (typeof opt.visualPath === 'string' && opt.visualPath.trim() !== '' && opt.visual === undefined && fetchedVisuals[opt.visualPath] === undefined) {
          missingPaths.add(opt.visualPath)
        }
      }
    }
    if (missingPaths.size === 0 || typeof globalThis.fetch !== 'function') return
    const controller = new AbortController()
    let active = true
    for (const visualPath of missingPaths) {
      void fetchVisualFromHost(pending.sessionId, visualPath, controller.signal).then((payload) => {
        if (!active || controller.signal.aborted) return
        setFetchedVisuals(prev => ({ ...prev, [visualPath]: payload }))
      })
    }
    return () => {
      active = false
      controller.abort()
    }
  }, [pending.sessionId, questions, fetchedVisuals])

  // Open/close native <dialog> in Browser Top Layer so fullscreen escapes any
  // ancestor transform/contain/overflow clipping in DSH Desktop & WKWebView.
  useEffect(() => {
    const dialog = fsDialogRef.current
    if (dialog === null) return
    if (lightbox !== null) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        try {
          dialog.showModal()
        } catch {
          // ignore if already modal or unsupported in test renderer
        }
      }
    } else if (dialog.open && typeof dialog.close === 'function') {
      try {
        dialog.close()
      } catch {
        // ignore
      }
    }
  }, [lightbox])

  // Escape key closes lightbox modal.
  useEffect(() => {
    if (lightbox === null || typeof window === 'undefined') return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setLightbox(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [lightbox])

  const question = questions[index]!
  const draft = drafts[index]!
  const options = question.options ?? []
  const hasOptions = options.length > 0
  const layout = resolveVisualLayout(question)
  const questionId = `visual-question-${pending.key}-${String(index)}`

  const resolvePayload = (visual: VisualPayload | undefined, visualPath: string | undefined): VisualPayload | undefined => {
    if (visual !== undefined) return visual
    if (typeof visualPath === 'string' && visualPath.trim() !== '') return fetchedVisuals[visualPath]
    return undefined
  }

  const questionVisual = resolvePayload(question.visual, question.visualPath)

  const previewItems = useMemo<PreviewItem[]>(() => {
    const items: PreviewItem[] = []
    if (hasQuestionVisual(question)) {
      items.push({
        id: 'question-visual',
        title: question.header ?? visualPathLabel(question.visualPath) ?? question.question,
        visualPath: question.visualPath,
        visual: questionVisual,
      })
    }
    options.forEach((opt, optIndex) => {
      if ((typeof opt.visualPath === 'string' && opt.visualPath.trim() !== '') || opt.visual !== undefined) {
        items.push({
          id: `option-${String(optIndex)}`,
          title: parseRecommendedLabel(opt.label).label,
          optionLabel: opt.label,
          visualPath: opt.visualPath,
          visual: resolvePayload(opt.visual, opt.visualPath),
        })
      }
    })
    return items
  }, [question, questionVisual, options, fetchedVisuals])

  const replaceProgress = (nextIndex: number, nextDrafts: QuestionDraftAnswer[]): void => {
    pending.bump()
    actions.replace(pending.key, { index: nextIndex, drafts: nextDrafts })
  }

  const takeTime = (): void => {
    pending.takeTime()
    replaceProgress(index, drafts)
  }

  const focusAnswerSurface = (event: FocusEvent<HTMLElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget)) pending.holdFocus()
  }

  const blurAnswerSurface = (event: FocusEvent<HTMLElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget)) pending.releaseFocus()
  }

  const updateDraft = (
    update: (current: QuestionDraftAnswer) => QuestionDraftAnswer,
    nextIndex = index,
  ): void => {
    const nextDrafts = drafts.map((item, itemIndex) => itemIndex === index ? update(item) : item)
    replaceProgress(nextIndex, nextDrafts)
    setError(null)
  }

  const choose = (label: string): void => {
    if (locked) return
    updateDraft((current) => {
      if (question.multiSelect === true) {
        const selected = current.selected.includes(label)
          ? current.selected.filter(item => item !== label)
          : [...current.selected, label]
        return { ...current, selected, skipped: false }
      }
      return { ...current, selected: [label], skipped: false }
    })
  }

  const draftCustom = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    const value = event.target.value
    updateDraft(current => ({ ...current, custom: value, skipped: false }))
  }

  const answered = (item: QuestionDraftAnswer): boolean =>
    item.selected.length > 0 || item.custom.trim() !== ''

  const completed = (item: QuestionDraftAnswer): boolean => answered(item) || item.skipped

  const submitDrafts = (values: QuestionDraftAnswer[]): void => {
    const missing = values.findIndex(item => !completed(item))
    if (missing >= 0) {
      replaceProgress(missing, values)
      setError({ key: 'error.incomplete' })
      return
    }
    if (!canSubmit) {
      setError({ key: 'error.unavailable' })
      return
    }
    const answer: QuestionAnswer = {
      answers: questions.map((item, itemIndex) => {
        const value = values[itemIndex] as QuestionDraftAnswer
        if (value.skipped) return { id: item.id, selected: [] }
        const custom = value.custom.trim()
        return {
          id: item.id,
          selected: [...value.selected],
          ...(custom === '' ? {} : { custom }),
        }
      }),
    }
    setBusy('answer')
    setError(null)
    const channel = pending.snapshot().channel
    sentVia.current = channel === 'waterfall' ? 'waterfall' : null
    void pending.answer(answer)
      .then(() => {
        if (channel !== 'rpc') return
        sentVia.current = null
        setBusy(null)
        setError(null)
        void pending.dismiss().catch(() => { setError({ key: 'status.sent' }) })
      })
      .catch((cause: unknown) => {
        sentVia.current = null
        setBusy(null)
        setError({ text: cause instanceof Error ? cause.message : String(cause) })
      })
  }

  const continueFlow = (): void => {
    if (!answered(draft)) {
      setError({ key: 'error.unanswered' })
      return
    }
    if (index < questions.length - 1) {
      replaceProgress(index + 1, drafts)
      setError(null)
      return
    }
    submitDrafts(drafts)
  }

  const continueFromCustom = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.defaultPrevented || event.repeat || event.key !== 'Enter' || event.shiftKey || isComposing(event)) return
    event.preventDefault()
    continueFlow()
  }

  const skipQuestion = (): void => {
    const nextDrafts = drafts.map((item, itemIndex) => itemIndex === index
      ? { selected: [], custom: '', skipped: true }
      : item)
    replaceProgress(index < questions.length - 1 ? index + 1 : index, nextDrafts)
    setError(null)
    if (index === questions.length - 1) submitDrafts(nextDrafts)
  }

  const letAiDecide = (): void => {
    if (!canSubmit) {
      setError({ key: 'error.unavailable' })
      return
    }
    const message = (letAiDecideMessage ?? t('action.letAiDecideMessage')).trim()
    const answer: QuestionAnswer = {
      answers: questions.map(item => ({ id: item.id, selected: [], custom: message })),
    }
    setBusy('answer')
    setError(null)
    const channel = pending.snapshot().channel
    sentVia.current = channel === 'waterfall' ? 'waterfall' : null
    void pending.answer(answer)
      .then(() => {
        onLetAiDecide?.()
        if (channel !== 'rpc') return
        sentVia.current = null
        setBusy(null)
        setError(null)
        void pending.dismiss().catch(() => { setError({ key: 'status.sent' }) })
      })
      .catch((cause: unknown) => {
        sentVia.current = null
        setBusy(null)
        setError({ text: cause instanceof Error ? cause.message : String(cause) })
      })
  }

  const showLetAiDecide = review === undefined && (embedded === true || letAiDecideMessage !== undefined)

  const dismissFlow = (): void => {
    if (pending.dismissal === 'hide') {
      void pending.dismiss()
      return
    }
    if (!canSubmit) {
      setError({ key: 'error.unavailable' })
      return
    }
    setBusy('cancel')
    setError(null)
    sentVia.current = 'waterfall'
    void pending.dismiss().catch((cause: unknown) => {
      sentVia.current = null
      setBusy(null)
      setError({ text: cause instanceof Error ? cause.message : String(cause) })
    })
  }

  const renderPrototypeSurface = (
    payload: VisualPayload | undefined,
    visualPath: string | undefined,
    title: string,
    previewId: string,
    selectedBadge?: boolean,
    tall?: boolean,
  ) => {
    const hasHtml = typeof payload?.html === 'string'
    const hasError = typeof payload?.error === 'string'
    const isLoading = !hasHtml && !hasError && typeof visualPath === 'string' && visualPath.trim() !== ''
    return (
      <div className={clsx(css.previewShell, tall && css.previewShellTall)} data-visual-preview={previewId}>
        {selectedBadge && (
          <span className={css.selectedTag}>
            <IconCheckOutlineRegular size={11} />
            {t('visual.selected')}
          </span>
        )}
        {hasHtml && (
          <button
            type="button"
            className={css.expandButton}
            data-visual-expand={previewId}
            aria-label={`${t('visual.expand')} · ${title}`}
            onClick={() => { setLightbox({ activeId: previewId, compare: false, fitScale: true }) }}
          >
            <ExpandIcon />
            <span>{t('visual.expand')}</span>
          </button>
        )}
        {hasHtml ? (
          <ScaledPrototypeFrame html={payload.html} title={title} fit={true} />
        ) : hasError ? (
          <div className={css.fallbackState} data-visual-error="true">
            <span className={css.errorBadge}>{t('visual.loadFailed')}</span>
            <span className={css.errorDetail}>{payload.error}</span>
            {visualPath && <span className={css.pathCaption} title={visualPath}>{visualPathLabel(visualPath)}</span>}
          </div>
        ) : isLoading ? (
          <div className={css.fallbackState}>
            <span>{t('visual.loading')}</span>
            {visualPath && <span className={css.pathCaption}>{visualPathLabel(visualPath)}</span>}
          </div>
        ) : (
          <div className={css.fallbackState}>
            <span>{t('visual.noPreview')}</span>
          </div>
        )}
      </div>
    )
  }

  const renderOptionIndicator = (selected: boolean) => (
    question.multiSelect === true
      ? (
        <span className={clsx(css.checkbox, selected && css.checkboxChecked)} aria-hidden="true">
          {selected && <IconCheckOutlineRegular size={12} />}
        </span>
      )
      : <span className={clsx(css.radio, selected && css.radioChecked)} aria-hidden="true" />
  )

  const renderOptionButton = (option: VisualQuestionOption, optionIndex: number, asCardFooter: boolean) => {
    const selected = draft.selected.includes(option.label)
    const display = parseRecommendedLabel(option.label)
    return (
      <button
        type="button"
        className={asCardFooter ? css.cardFooter : clsx(css.optionRow, selected && css.optionRowSelected)}
        role={question.multiSelect === true ? 'checkbox' : 'radio'}
        aria-checked={selected}
        aria-label={display.recommended ? `${display.label}, ${t('option.recommended')}` : display.label}
        disabled={locked}
        onClick={() => { choose(option.label) }}
      >
        {renderOptionIndicator(selected)}
        <span className={css.optionCopy}>
          <span className={css.optionLine}>
            <span className={css.optionLabel}>
              <MarkdownText text={display.label} variant="compact" labels={markdownLabels} />
            </span>
            {display.recommended && <span className={css.badge}>{t('option.recommended')}</span>}
          </span>
          {option.description !== undefined && (
            <span className={css.description} id={`${questionId}-option-${String(optionIndex)}`}>
              <MarkdownText text={option.description} variant="compact" labels={markdownLabels} />
            </span>
          )}
          {option.visualPath && (
            <span className={css.pathCaption} title={option.visualPath}>{visualPathLabel(option.visualPath)}</span>
          )}
        </span>
      </button>
    )
  }

  const renderBodyContent = () => {
    const optionsHaveVisuals = hasOptionVisuals(question)
    const questionHasTopVisual = hasQuestionVisual(question)
    const isMulti = question.multiSelect === true

    // Mode A: Option-bound HTML prototypes -> Options ARE the first-level tabs.
    // Single-select: clicking a tab switches preview AND immediately selects that option (no duplicate list below!).
    // Multi-select: clicking a tab switches preview; clicking the checkbox inside the tab toggles selection.
    if (layout === 'tabs' && optionsHaveVisuals && hasOptions) {
      const clampedTab = Math.min(activeTabIndex, options.length - 1)
      const activeOpt = options[clampedTab]!
      const activeDisplay = parseRecommendedLabel(activeOpt.label)
      const activeSelected = draft.selected.includes(activeOpt.label)
      const activeVisual = resolvePayload(activeOpt.visual, activeOpt.visualPath)
      const activePreviewId = `option-${String(clampedTab)}`
      return (
        <div className={css.tabsContainer} data-visual-layout="tabs">
          <div className={css.tabHeaderRow}>
            <div className={css.tabBar} role="tablist" aria-labelledby={questionId}>
              {options.map((opt, optIdx) => {
                const display = parseRecommendedLabel(opt.label)
                const isActive = optIdx === clampedTab
                const isSelectedOpt = draft.selected.includes(opt.label)
                return (
                  <button
                    key={`${opt.label}-${String(optIdx)}`}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-label={display.recommended ? `${display.label}, ${t('option.recommended')}` : display.label}
                    className={clsx(
                      css.tabButton,
                      isActive && css.tabButtonActive,
                      isSelectedOpt && css.tabButtonSelected,
                    )}
                    onClick={() => {
                      setActiveTabIndex(optIdx)
                      if (!isMulti && !locked) {
                        choose(opt.label)
                      }
                    }}
                  >
                    {isMulti ? (
                      <span
                        role="checkbox"
                        aria-checked={isSelectedOpt}
                        className={clsx(css.tabCheck, isSelectedOpt && css.tabCheckChecked)}
                        onClick={(ev) => {
                          ev.stopPropagation()
                          setActiveTabIndex(optIdx)
                          choose(opt.label)
                        }}
                      >
                        {isSelectedOpt && <IconCheckOutlineRegular size={10} />}
                      </span>
                    ) : (
                      <span
                        className={clsx(css.tabRadio, isSelectedOpt && css.tabRadioChecked)}
                        aria-hidden="true"
                      />
                    )}
                    <span className={css.tabLabel}>{display.label}</span>
                    {display.recommended && <span className={css.tabBadge}>{t('option.recommended')}</span>}
                  </button>
                )
              })}
            </div>
            {previewItems.length > 1 && (
              <button
                type="button"
                className={css.comparePillButton}
                onClick={() => { setLightbox({ activeId: activePreviewId, compare: true, fitScale: true }) }}
              >
                <CompareIcon />
                <span>{t('visual.compare')}</span>
              </button>
            )}
          </div>

          <div className={css.tabPane}>
            {activeOpt.description !== undefined && (
              <div className={css.tabActiveDesc}>
                <MarkdownText text={activeOpt.description} variant="compact" labels={markdownLabels} />
              </div>
            )}
            {renderPrototypeSurface(
              activeVisual,
              activeOpt.visualPath,
              activeDisplay.label,
              activePreviewId,
              activeSelected,
              true,
            )}
          </div>
        </div>
      )
    }

    if (layout === 'tabs' && previewItems.length > 0) {
      const clampedTab = Math.min(activeTabIndex, previewItems.length - 1)
      const activeItem = previewItems[clampedTab]!
      const activeSelected = activeItem.optionLabel !== undefined && draft.selected.includes(activeItem.optionLabel)
      return (
        <div className={css.tabsContainer} data-visual-layout="tabs">
          <div className={css.tabBar} role="tablist">
            {previewItems.map((item, idx) => {
              const isSelectedOpt = item.optionLabel !== undefined && draft.selected.includes(item.optionLabel)
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === clampedTab}
                  className={clsx(css.tabButton, idx === clampedTab && css.tabButtonActive)}
                  onClick={() => { setActiveTabIndex(idx) }}
                >
                  <span>{item.title}</span>
                  {isSelectedOpt && <IconCheckOutlineRegular size={12} />}
                </button>
              )
            })}
          </div>
          <div className={css.tabPane}>
            {renderPrototypeSurface(activeItem.visual, activeItem.visualPath, activeItem.title, activeItem.id, activeSelected, true)}
          </div>
          {hasOptions && !optionsHaveVisuals && (
            <div className={css.splitOptions} role={isMulti ? 'group' : 'radiogroup'} aria-labelledby={questionId}>
              {options.map((option, optIndex) => (
                <div key={`${option.label}-${String(optIndex)}`}>
                  {renderOptionButton(option, optIndex, false)}
                </div>
              ))}
            </div>
          )}
        </div>
      )
    }

    if (layout === 'split' && questionHasTopVisual) {
      return (
        <div className={css.split} data-visual-layout="split">
          <div className={css.splitPreview}>
            {renderPrototypeSurface(questionVisual, question.visualPath, question.header ?? question.question, 'question-visual', false, true)}
            {question.visualPath && (
              <span className={css.pathCaption} title={question.visualPath}>{question.visualPath}</span>
            )}
          </div>
          {hasOptions && (
            <div className={css.splitOptions} role={isMulti ? 'group' : 'radiogroup'} aria-labelledby={questionId}>
              {options.map((option, optIndex) => (
                <div key={`${option.label}-${String(optIndex)}`}>
                  {renderOptionButton(option, optIndex, false)}
                </div>
              ))}
            </div>
          )}
        </div>
      )
    }

    // Default / grid layout: optional top question prototype + option prototype card grid
    return (
      <div data-visual-layout="grid">
        {questionHasTopVisual && (
          <div style={{ marginBottom: '12px' }}>
            {renderPrototypeSurface(questionVisual, question.visualPath, question.header ?? question.question, 'question-visual', false, true)}
          </div>
        )}
        {hasOptions && (
          <div
            className={optionsHaveVisuals ? css.grid : css.splitOptions}
            role={question.multiSelect === true ? 'group' : 'radiogroup'}
            aria-labelledby={questionId}
          >
            {options.map((option, optIndex) => {
              const selected = draft.selected.includes(option.label)
              const optVisual = resolvePayload(option.visual, option.visualPath)
              const hasThisVisual = (typeof option.visualPath === 'string' && option.visualPath.trim() !== '') || optVisual !== undefined
              if (!optionsHaveVisuals) {
                return (
                  <div key={`${option.label}-${String(optIndex)}`}>
                    {renderOptionButton(option, optIndex, false)}
                  </div>
                )
              }
              return (
                <div
                  key={`${option.label}-${String(optIndex)}`}
                  className={clsx(css.optionCard, selected && css.optionCardSelected)}
                  data-visual-option-card={option.label}
                  data-selected={selected || undefined}
                >
                  {hasThisVisual
                    ? renderPrototypeSurface(optVisual, option.visualPath, parseRecommendedLabel(option.label).label, `option-${String(optIndex)}`, selected, false)
                    : (
                      <div className={css.previewShell}>
                        <div className={css.fallbackState}><span>{t('visual.noPreview')}</span></div>
                      </div>
                    )}
                  {renderOptionButton(option, optIndex, true)}
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const activeLightboxItem = lightbox === null
    ? undefined
    : previewItems.find(item => item.id === lightbox.activeId) ?? previewItems[0]

  const isMulti = question.multiSelect === true
  const optionsHaveVisualsNow = hasOptionVisuals(question)

  const openFullscreenForActive = (compare = false): void => {
    const targetId =
      optionsHaveVisualsNow && options[activeTabIndex] !== undefined
        ? `option-${String(activeTabIndex)}`
        : previewItems[0]?.id
    if (targetId === undefined) return
    setLightbox({ activeId: targetId, compare, fitScale: true })
  }

  const handleFullscreenPickOption = (opt: VisualQuestionOption, optIdx: number): void => {
    const optPreviewId = `option-${String(optIdx)}`
    const hasOptPreview = previewItems.some(item => item.id === optPreviewId)
    if (hasOptPreview) {
      setActiveTabIndex(optIdx)
      setLightbox(curr => (curr === null ? null : { ...curr, activeId: optPreviewId }))
    }
    if (!locked) {
      choose(opt.label)
    }
  }

  return (
    <div
      className={clsx(css.frame, embedded && css.frameEmbedded)}
      data-question-key={pending.key}
      data-visual-question="true"
      data-embedded={embedded ? 'true' : undefined}
    >
      <section
        ref={answerSurface}
        className={clsx(css.card, minimized && css.cardMinimized, embedded && css.cardEmbedded)}
        onFocusCapture={focusAnswerSurface}
        onBlurCapture={blurAnswerSurface}
        aria-labelledby={questionId}
        aria-busy={busy !== null}
      >
        <header className={css.header}>
          <div className={css.headingBlock}>
            <div className={css.eyebrowRow}>
              <span className={css.visualPill}>
                <PrototypeBadgeIcon />
                {t('visual.badge')}
              </span>
              {question.header !== undefined && question.header.trim() !== question.question.trim() && (
                <span className={css.eyebrow}>
                  <MarkdownText text={question.header} variant="compact" labels={markdownLabels} />
                </span>
              )}
            </div>
            <div className={css.title} id={questionId} role="heading" aria-level={2}>
              <MarkdownText text={question.question} variant="compact" labels={markdownLabels} />
            </div>
          </div>
          <div className={css.headerActions}>
            {previewItems.length > 0 && (
              <button
                type="button"
                className={css.headerActionPill}
                aria-label={t('visual.expand')}
                title={t('visual.expand')}
                onClick={() => { openFullscreenForActive(false) }}
              >
                <ExpandIcon />
                <span>{t('visual.expand')}</span>
              </button>
            )}
            {previewItems.length > 1 && (
              <button
                type="button"
                className={css.iconButton}
                aria-label={t('visual.compare')}
                title={t('visual.compare')}
                onClick={() => { openFullscreenForActive(true) }}
              >
                <CompareIcon />
              </button>
            )}
            <button
              type="button"
              className={css.iconButton}
              aria-label={t(minimized ? 'nav.maximize' : 'nav.minimize')}
              title={t(minimized ? 'nav.maximize' : 'nav.minimize')}
              aria-expanded={!minimized}
              disabled={busy !== null}
              onClick={() => { setMinimized(current => !current) }}
            >
              {minimized ? <IconChevronUpOutlineRegular /> : <IconChevronDownOutlineRegular />}
            </button>
            <button
              type="button"
              className={css.iconButton}
              aria-label={t(pending.dismissal === 'hide' ? 'nav.close' : 'nav.cancel')}
              title={t(pending.dismissal === 'hide' ? 'nav.close' : 'nav.cancel')}
              disabled={busy !== null}
              onClick={dismissFlow}
            >
              <IconCloseOutlineRegular />
            </button>
          </div>
        </header>

        <QuestionWaitBar card={card} t={t} busy={busy !== null} onTakeTime={takeTime} />
        {review !== undefined && <div className={css.reviewStatus}>{review.length === 0 ? t('review.unanswered') : t('review.status')}</div>}

        {!minimized && (
          <>
            <div className={css.body} data-question-scroll>
              {question.detail !== undefined && (
                <div className={css.detail}><MarkdownText text={question.detail} labels={markdownLabels} /></div>
              )}

              {previewItems.length > 0 && (
                <div className={css.narrowVisualBar}>
                  <button
                    type="button"
                    className={css.narrowFullscreenBtn}
                    onClick={() => { openFullscreenForActive(false) }}
                  >
                    <ExpandIcon />
                    <span>{t('visual.openFullscreen')}</span>
                  </button>
                  {previewItems.length > 1 && (
                    <button
                      type="button"
                      className={css.narrowCompareBtn}
                      onClick={() => { openFullscreenForActive(true) }}
                    >
                      <CompareIcon />
                      <span>{t('visual.compare')}</span>
                    </button>
                  )}
                </div>
              )}

              {renderBodyContent()}

              {review !== undefined && draft.skipped && (
                <p className={css.reviewNote}>{t('review.skipped')}</p>
              )}

              {(review === undefined || draft.custom !== '') && (
                <div className={clsx(css.customRow, draft.custom !== '' && css.customRowActive)}>
                  <span className={css.customIcon} aria-hidden="true">
                    <IconEditOutlineRegular size={12} />
                  </span>
                  <textarea
                    className={css.customInput}
                    value={draft.custom}
                    disabled={locked}
                    rows={1}
                    placeholder={t('visual.customPlaceholder')}
                    aria-labelledby={questionId}
                    onChange={draftCustom}
                    onKeyDown={continueFromCustom}
                  />
                </div>
              )}
            </div>

            <footer className={css.footer}>
              {questions.length > 1 && (
                <div className={css.pager}>
                  <button
                    type="button"
                    className={css.iconButton}
                    aria-label={t('nav.prev')}
                    disabled={index === 0 || busy !== null}
                    onClick={() => { replaceProgress(index - 1, drafts); setError(null) }}
                  >
                    <IconChevronLeftOutlineRegular />
                  </button>
                  <span className={css.progress}>{index + 1} / {questions.length}</span>
                  <button
                    type="button"
                    className={css.iconButton}
                    aria-label={t('nav.next')}
                    disabled={index === questions.length - 1 || busy !== null}
                    onClick={() => { replaceProgress(index + 1, drafts); setError(null) }}
                  >
                    <IconChevronRightOutlineRegular />
                  </button>
                </div>
              )}
              <div
                className={css.feedback}
                role="status"
                aria-atomic="true"
                data-error={error !== null && (!('key' in error) || error.key !== 'status.sent') || undefined}
              >
                {error === null ? null : 'key' in error ? t(error.key) : error.text}
              </div>
              {review === undefined && (
                <div className={css.footerActions}>
                  {showLetAiDecide && (
                    <button
                      type="button"
                      className={css.letAiDecideButton}
                      data-let-ai-decide="true"
                      disabled={busy !== null || !canSubmit}
                      onClick={letAiDecide}
                    >
                      {letAiDecideLabel ?? t('action.letAiDecide')}
                    </button>
                  )}
                  <Button variant="outline" className={css.button} disabled={busy !== null} onClick={skipQuestion}>
                    {t('action.skip')}
                  </Button>
                  <Button
                    variant="primary"
                    className={css.primary}
                    aria-busy={busy === 'answer'}
                    disabled={busy !== null || !answered(draft) || (index === questions.length - 1 && !canSubmit)}
                    onClick={continueFlow}
                  >
                    {busy === 'answer'
                      ? t('submitting')
                      : index === questions.length - 1 ? t('submit') : t('action.next')}
                  </Button>
                </div>
              )}
            </footer>
          </>
        )}
      </section>

      {lightbox !== null && activeLightboxItem !== undefined && (
        <dialog
          ref={fsDialogRef}
          className={css.modalBackdrop}
          aria-modal="true"
          aria-label={activeLightboxItem.title}
          data-visual-lightbox="true"
          onCancel={(event) => {
            event.preventDefault()
            setLightbox(null)
          }}
          onClick={(event) => { if (event.target === event.currentTarget) setLightbox(null) }}
        >
          <div className={css.modalDialog}>
            <div className={css.modalHeader}>
              <div className={css.modalTitleBlock}>
                <span className={css.visualPill}>
                  <PrototypeBadgeIcon />
                  {t('visual.badge')}
                </span>
                <span className={css.modalTitle} title={question.question}>
                  {question.question}
                </span>
                {questions.length > 1 && (
                  <span className={css.progress}>{index + 1} / {questions.length}</span>
                )}
              </div>
              <div className={css.modalActions}>
                {lightbox.compare && (
                  <div className={css.scaleToggleGroup} role="group" aria-label={t('visual.scaleFit')} data-visual-scale-toggle="true">
                    <button
                      type="button"
                      className={clsx(css.scaleToggleBtn, lightbox.fitScale && css.scaleToggleBtnActive)}
                      aria-pressed={lightbox.fitScale}
                      data-visual-scale-mode="fit"
                      onClick={() => { setLightbox(curr => curr === null ? null : { ...curr, fitScale: true }) }}
                    >
                      {t('visual.scaleFit')}
                    </button>
                    <button
                      type="button"
                      className={clsx(css.scaleToggleBtn, !lightbox.fitScale && css.scaleToggleBtnActive)}
                      aria-pressed={!lightbox.fitScale}
                      data-visual-scale-mode="native"
                      onClick={() => { setLightbox(curr => curr === null ? null : { ...curr, fitScale: false }) }}
                    >
                      {t('visual.scaleNative')}
                    </button>
                  </div>
                )}
                {previewItems.length > 1 && (
                  <Button
                    variant="outline"
                    className={css.button}
                    onClick={() => { setLightbox(curr => curr === null ? null : { ...curr, compare: !curr.compare }) }}
                  >
                    {lightbox.compare ? t('visual.singleView') : t('visual.compare')}
                  </Button>
                )}
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={t('visual.closeModal')}
                  title={t('visual.closeModal')}
                  onClick={() => { setLightbox(null) }}
                >
                  <IconCloseOutlineRegular />
                </button>
              </div>
            </div>

            {lightbox.compare ? (
              <div className={clsx(css.modalBody, previewItems.length <= 3 && css.modalBodyCompareFill)}>
                <div
                  className={clsx(
                    css.modalCompareGrid,
                    previewItems.length <= 1 && css.modalCompareGridSingle,
                    previewItems.length <= 3 && css.modalCompareGridFill,
                  )}
                  style={{ '--compare-cols': String(Math.max(1, Math.min(previewItems.length, 3))) } as React.CSSProperties}
                  data-visual-compare="true"
                  data-visual-compare-scale={lightbox.fitScale ? 'fit' : 'native'}
                >
                  {previewItems.map((item) => {
                    const isSelected = item.optionLabel !== undefined && draft.selected.includes(item.optionLabel)
                    return (
                      <div key={item.id} className={clsx(css.modalComparePane, isSelected && css.modalComparePaneSelected)}>
                        <div className={css.modalCompareHead}>
                          <span className={css.optionLabel}>{item.title}</span>
                          {item.optionLabel !== undefined && !locked && (
                            <Button
                              variant={isSelected ? 'primary' : 'outline'}
                              className={isSelected ? css.primary : css.button}
                              onClick={() => { choose(item.optionLabel!) }}
                            >
                              {isSelected ? t('visual.selected') : t('visual.selectOption')}
                            </Button>
                          )}
                        </div>
                        <div className={clsx(css.modalCompareFrame, !lightbox.fitScale && css.modalCompareFrameNative)}>
                          {typeof item.visual?.html === 'string' ? (
                            <ScaledPrototypeFrame
                              html={item.visual.html}
                              title={item.title}
                              fit={lightbox.fitScale}
                            />
                          ) : (
                            <div className={css.fallbackState}>
                              <span className={css.errorBadge}>{t('visual.loadFailed')}</span>
                              {item.visual?.error && <span className={css.errorDetail}>{item.visual.error}</span>}
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className={css.fsSingleShell} data-visual-single-workbench="true">
                {hasOptions && (
                  <>
                    {/* Narrow (<720px): Full-width highlighted option strip */}
                    <div className={css.fsTopOptionBar} role={isMulti ? 'group' : 'radiogroup'} aria-label={t('visual.optionsHeading')}>
                      {options.map((opt, optIdx) => {
                        const display = parseRecommendedLabel(opt.label)
                        const isSelectedOpt = draft.selected.includes(opt.label)
                        const isViewing = activeLightboxItem.id === `option-${String(optIdx)}`
                        return (
                          <button
                            key={`fs-top-${opt.label}-${String(optIdx)}`}
                            type="button"
                            role={isMulti ? 'checkbox' : 'radio'}
                            aria-checked={isSelectedOpt}
                            className={clsx(
                              css.fsTopOptionBtn,
                              isViewing && css.fsTopOptionBtnViewing,
                              isSelectedOpt && css.fsTopOptionBtnSelected,
                            )}
                            disabled={locked && !optionsHaveVisualsNow}
                            onClick={() => { handleFullscreenPickOption(opt, optIdx) }}
                          >
                            {isMulti ? (
                              <span className={clsx(css.tabCheck, isSelectedOpt && css.tabCheckChecked)} aria-hidden="true">
                                {isSelectedOpt && <IconCheckOutlineRegular size={10} />}
                              </span>
                            ) : (
                              <span className={clsx(css.tabRadio, isSelectedOpt && css.tabRadioChecked)} aria-hidden="true" />
                            )}
                            <span className={css.fsTopOptionLabel}>{display.label}</span>
                            {isSelectedOpt && <span className={css.fsSelectedChip}>{t('visual.selected')}</span>}
                          </button>
                        )
                      })}
                    </div>

                    {/* Wide (>=720px): Left 250px Prominent Option Sidebar */}
                    <aside className={css.fsSidebar} aria-label={t('visual.optionsHeading')}>
                      <div className={css.fsSidebarHeader}>
                        <span className={css.fsSidebarHeading}>{t('visual.optionsHeading')}</span>
                        <span className={css.progress}>{options.length}</span>
                      </div>
                      {question.detail !== undefined && (
                        <div className={css.fsSidebarDetail}>
                          <MarkdownText text={question.detail} variant="compact" labels={markdownLabels} />
                        </div>
                      )}
                      <div className={css.fsOptionList} role={isMulti ? 'group' : 'radiogroup'}>
                        {options.map((opt, optIdx) => {
                          const display = parseRecommendedLabel(opt.label)
                          const isSelectedOpt = draft.selected.includes(opt.label)
                          const isViewing = activeLightboxItem.id === `option-${String(optIdx)}`
                          return (
                            <button
                              key={`fs-side-${opt.label}-${String(optIdx)}`}
                              type="button"
                              role={isMulti ? 'checkbox' : 'radio'}
                              aria-checked={isSelectedOpt}
                              className={clsx(
                                css.fsOptionCard,
                                isViewing && css.fsOptionCardViewing,
                                isSelectedOpt && css.fsOptionCardSelected,
                              )}
                              disabled={locked && !optionsHaveVisualsNow}
                              onClick={() => { handleFullscreenPickOption(opt, optIdx) }}
                            >
                              <div className={css.fsOptionCardTop}>
                                <div className={css.fsOptionTitleRow}>
                                  {isMulti ? (
                                    <span className={clsx(css.tabCheck, isSelectedOpt && css.tabCheckChecked)} aria-hidden="true">
                                      {isSelectedOpt && <IconCheckOutlineRegular size={10} />}
                                    </span>
                                  ) : (
                                    <span className={clsx(css.tabRadio, isSelectedOpt && css.tabRadioChecked)} aria-hidden="true" />
                                  )}
                                  <span className={css.fsOptionCardTitle}>{display.label}</span>
                                </div>
                                <div className={css.fsOptionBadges}>
                                  {display.recommended && <span className={css.tabBadge}>{t('option.recommended')}</span>}
                                  {isSelectedOpt && <span className={css.fsSelectedChip}>{t('visual.selected')}</span>}
                                </div>
                              </div>
                              {opt.description !== undefined && (
                                <div className={css.fsOptionCardDesc}>
                                  <MarkdownText text={opt.description} variant="compact" labels={markdownLabels} />
                                </div>
                              )}
                            </button>
                          )
                        })}
                      </div>
                    </aside>
                  </>
                )}

                <div className={css.fsStage}>
                  {typeof activeLightboxItem.visual?.html === 'string' ? (
                    <iframe
                      className={css.iframe}
                      sandbox="allow-scripts"
                      srcDoc={activeLightboxItem.visual.html}
                      title={activeLightboxItem.title}
                    />
                  ) : (
                    <div className={css.fallbackState}>
                      <span className={css.errorBadge}>{t('visual.loadFailed')}</span>
                      {activeLightboxItem.visual?.error && <span className={css.errorDetail}>{activeLightboxItem.visual.error}</span>}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Persistent Fullscreen Bottom Action Bar (Feedback + Submit directly in fullscreen!) */}
            {review === undefined && (
              <footer className={css.fsFooter}>
                <div className={clsx(css.customRow, css.fsCustomRow, draft.custom !== '' && css.customRowActive)}>
                  <span className={css.customIcon} aria-hidden="true">
                    <IconEditOutlineRegular size={12} />
                  </span>
                  <textarea
                    className={css.customInput}
                    value={draft.custom}
                    disabled={locked}
                    rows={1}
                    placeholder={t('visual.customPlaceholder')}
                    aria-label={t('visual.customPlaceholder')}
                    onChange={draftCustom}
                    onKeyDown={continueFromCustom}
                  />
                </div>
                <div className={css.footerActions}>
                  {showLetAiDecide && (
                    <button
                      type="button"
                      className={css.letAiDecideButton}
                      disabled={busy !== null || !canSubmit}
                      onClick={letAiDecide}
                    >
                      {letAiDecideLabel ?? t('action.letAiDecide')}
                    </button>
                  )}
                  <Button variant="outline" className={css.button} disabled={busy !== null} onClick={skipQuestion}>
                    {t('action.skip')}
                  </Button>
                  <Button
                    variant="primary"
                    className={css.primary}
                    aria-busy={busy === 'answer'}
                    disabled={busy !== null || !answered(draft) || (index === questions.length - 1 && !canSubmit)}
                    onClick={continueFlow}
                  >
                    {busy === 'answer'
                      ? t('submitting')
                      : index === questions.length - 1 ? t('submit') : t('action.next')}
                  </Button>
                </div>
              </footer>
            )}
          </div>
        </dialog>
      )}
    </div>
  )
}
