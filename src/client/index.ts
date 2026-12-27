/**
 * Web question plugin, browser half: QuestionComposer registered as a
 * selector-routed entry of the conversation-declared composer chain, plus the
 * `question` dictionaries. The selector narrows the owner's currency to the
 * question carrier (matched prop), and the whole behavior surface rides the
 * carrier (domain encoding in contract/slots.ts PendingQuestion); copy rides
 * the standard locale seat. Export discipline: packages/client/AGENTS.md.
 *
 * One entry, two presentations: the composer renders a request with a
 * `plan-review` intent as the plan decision card and every other request as
 * the generic question flow. Both use the same carrier and composer seat.
 */
import { createElement, useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { InboxWireState } from '@deepseek-ai/dsh-agent/types'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PendingInteractionPublisher } from '@deepseek-ai/dsh-client-ui-session/client'
import type { FactoryComponentPropsOf, HostObservable, SlotComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { TypertClientEventListener } from '@deepseek-ai/dsh-typert-protocol'
import type { AskUserQuestionItem, PendingUserQuestion, QuestionTimeoutId, UserQuestionProjectionView } from '@deepseek-ai/dsh-user-questions/types'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { UserQuestionPanels, UserQuestionRecord } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  createWaterfallRequest,
  PendingQuestion,
  type BetterAskConfig,
  type BetterAskUserClientScopeService,
  type BetterAskUserEmbedService,
  type ClientSessionScopeFilter,
  type EmbeddedQuestionPanelProps,
  type ExternalBetterAskScopeProvider,
  type QuestionCardSnapshot,
  type QuestionComposerProps,
  type QuestionRpcChannel,
} from './contract/slots.ts'
import { createQuestionDraftStore, type QuestionDraftProgress } from './draft-store.ts'
import { AskHistoryRow } from './AskHistoryRow.tsx'
import { QuestionComposer } from './QuestionComposer.tsx'
import { questionReplyDefinition } from './question-reply.ts'
import { QuestionReplyView } from './QuestionReplyView.tsx'
import { en, zh, type QuestionKey } from './locales.ts'
import { SettingsEntry } from './settings.tsx'
import { type SettingsKey, settingsEn, settingsZh } from './settings-locales.ts'
import { hasVisualQuestion, VisualCache } from './visual.ts'

// PendingQuestion is re-exported as the runtime class below; repeating it in
// this type-only list collides as a duplicate identifier (TS2300).
export type {
  BetterAskUserClientScopeService,
  BetterAskUserEmbedService,
  ClientSessionScopeFilter,
  EmbeddedQuestionPanelProps,
  ExternalBetterAskScopeProvider,
  PlanReview,
  QuestionAnswer,
  QuestionComposerProps,
  QuestionWait,
} from './contract/slots.ts'
export type { QuestionKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The question composer's copy. */
    question: QuestionKey
    /** The Plugins-page row configuration copy. */
    'better-ask-user-settings': SettingsKey
  }

  interface SlotMap {
    /**
     * A bundle row's configuration page, owned by the Plugins page. The host
     * package declares this slot with its own owner-props share; this package
     * does not compile against that package, so the local declaration carries
     * only the axes the lookup and the (cast) registration are checked against.
     */
    'plugins.row.config': { kind: 'keyed'; scope: 'root' }
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'question'

type QuestionListener = TypertClientEventListener<'user-questions/request'>
type ClientQuestionRequest = Parameters<QuestionListener>[0]
type ClientQuestionNext = Parameters<QuestionListener>[1]
type ClientQuestionAnswer = Awaited<ReturnType<QuestionListener>>

/** Required services: Agent scopes, Remote Events, Session UI, Slot registry, conversation nodes, and copy. */
export const inject = ['sessions', 'remote', 'remote:userQuestions', 'uiSession', 'slots', 'locale', 'uiConversation']

/** One card and the composer seat it moves in and out of. */
interface QuestionCard {
  readonly pending: PendingQuestion
  /** Withdraw the panel from the composer seat; the request and its countdown stand. */
  readonly hide: () => void
  /** Publish the panel last, so it wins the seat against any other pending question. */
  readonly reveal: () => void
  /** Drop the card for good: the projection no longer lists its call. */
  readonly remove: () => void
  /** Track forwarded requests through claim opening and waterfall settlement. */
  readonly trackRequest: (completion: Promise<void>) => () => void
  /** Whether the forwarded request is still opening or waiting for settlement. */
  readonly hasRequest: () => boolean
}

/** Strip visual HTML prototype metadata when falling back to vanilla official question rendering. */
function stripVisualFields(questions: readonly AskUserQuestionItem[]): readonly AskUserQuestionItem[] {
  if (!hasVisualQuestion(questions)) return questions
  return questions.map((q) => {
    const copy = { ...(q as unknown as Record<string, unknown>) }
    delete copy.visual
    delete copy.visualPath
    delete copy.visualLayout
    if (Array.isArray(q.options)) {
      copy.options = q.options.map((opt) => {
        const optCopy = { ...(opt as unknown as Record<string, unknown>) }
        delete optCopy.visual
        delete optCopy.visualPath
        return optCopy
      })
    }
    return copy as unknown as AskUserQuestionItem
  })
}

/**
 * Cards published to the Session pending-interaction registry, keyed by
 * `PendingQuestion.key`. A tool-call-keyed card is shared by the forwarded
 * waterfall and the Session projection.
 *
 * A card outlives its seat. Closing the panel only unpublishes it, which keeps
 * the request answerable from its tool call row, so this registry — not the
 * pending-interaction registry — decides when a request is over.
 */
class QuestionCards {
  readonly #cards = new Map<string, QuestionCard>()
  readonly #presenceSources = new Map<string, HostObservable<boolean>>()
  readonly #presenceListeners = new Set<() => void>()
  readonly #visualCache = new VisualCache()

  constructor(private readonly publish: PendingInteractionPublisher<PendingQuestion>) {}

  byCallId(sessionId: SessionId, callId: string): QuestionCard | undefined {
    return this.#cards.get(PendingQuestion.keyOf(sessionId, callId))
  }

  /** Observable state for one card while the registry owns it. */
  source(key: string): PendingQuestion | undefined {
    return this.#cards.get(key)?.pending
  }

  /**
   * Observable existence of one tool call's card. The transcript row offers
   * reopening only while the registry still holds that card; a removed card
   * flips the snapshot so the stale affordance disappears with it.
   * @param sessionId - owning Session.
   * @param callId - tool call identity as the transcript row spells it.
   * @returns a stable source that notifies when the card is added or removed.
   */
  presence(sessionId: SessionId, callId: string): HostObservable<boolean> {
    const key = PendingQuestion.keyOf(sessionId, callId)
    let source = this.#presenceSources.get(key)
    if (source === undefined) {
      source = {
        getSnapshot: () => this.#cards.has(key),
        subscribe: (listener) => {
          this.#presenceListeners.add(listener)
          return () => { this.#presenceListeners.delete(listener) }
        },
      }
      this.#presenceSources.set(key, source)
    }
    return source
  }

  #publishPresence(): void {
    for (const listener of [...this.#presenceListeners]) listener()
  }

  /** Subscribe to any change in live pending question cards across sessions. */
  subscribeCards(listener: () => void): () => void {
    this.#presenceListeners.add(listener)
    return () => { this.#presenceListeners.delete(listener) }
  }

  /** Return the current active (non-review) PendingQuestion for one sessionId, or null. */
  getPendingForSession(sessionId: string): PendingQuestion | null {
    let match: PendingQuestion | null = null
    for (const card of this.#cards.values()) {
      if (String(card.pending.sessionId) === sessionId && card.pending.review === undefined) {
        match = card.pending
      }
    }
    return match
  }

  values(): readonly QuestionCard[] {
    return [...this.#cards.values()]
  }

  /** Keys of every card registered for one Session. */
  keysFor(sessionId: SessionId): readonly string[] {
    return this.values().filter(card => card.pending.sessionId === sessionId).map(card => card.pending.key)
  }

  /**
   * Return the card of a tool call, creating and publishing it when absent.
   * A request without a call id always gets a fresh card.
   */
  ensure(
    sessionId: SessionId,
    questions: readonly AskUserQuestionItem[],
    callId: ToolCallId | undefined,
    settings?: BetterAskConfig,
    options?: { hydrateVisual?: boolean },
  ): QuestionCard {
    const hydrateVisual = options?.hydrateVisual !== false
    const effectiveQuestions = hydrateVisual ? questions : stripVisualFields(questions)
    if (callId !== undefined) {
      if (hydrateVisual && hasVisualQuestion(effectiveQuestions)) {
        this.#visualCache.remember(sessionId, callId, effectiveQuestions)
      }
      const hydrated = hydrateVisual
        ? this.#visualCache.hydrate(sessionId, callId, effectiveQuestions)
        : effectiveQuestions
      const existing = this.byCallId(sessionId, callId)
      if (existing !== undefined) {
        let updated = false
        if (hydrateVisual && hasVisualQuestion(hydrated)) {
          existing.pending.mergeQuestions(hydrated)
          updated = true
        }
        if (settings !== undefined) {
          existing.pending.configure(settings)
          updated = true
        }
        if (updated) this.#publishPresence()
        return existing
      }
      return this.#create(new PendingQuestion(sessionId, hydrated, callId, () => this.keysFor(sessionId), undefined, settings))
    }
    return this.#create(new PendingQuestion(sessionId, effectiveQuestions, callId, () => this.keysFor(sessionId), undefined, settings))
  }

  /** Publish one carrier into the composer seat and register the card that owns it. */
  #create(pending: PendingQuestion): QuestionCard {
    const requests = new Set<Promise<void>>()
    const delegate = async (): Promise<void> => {
      pending.delegate()
      await Promise.all(requests)
    }
    // Republishing is how a revealed card reaches the seat: the registry keeps
    // the last entry of equal precedence, and it rejects a duplicate key.
    let unpublish: (() => void) | undefined = this.publish(pending, delegate)
    const card: QuestionCard = {
      pending,
      hide: () => {
        unpublish?.()
        unpublish = undefined
      },
      reveal: () => {
        unpublish?.()
        unpublish = this.publish(pending, delegate)
      },
      remove: () => {
        /* v8 ignore next -- a card leaves the registry once; no caller holds a card the registry already replaced. */
        if (this.#cards.get(pending.key) !== card) return
        this.#cards.delete(pending.key)
        this.#publishPresence()
        pending.close()
        unpublish?.()
        unpublish = undefined
      },
      trackRequest: (completion) => {
        requests.add(completion)
        return () => { requests.delete(completion) }
      },
      hasRequest: () => requests.size > 0,
    }
    // A review card has no request left to park: closing it drops the card, and
    // the tool call row builds another one from the same transcript record.
    pending.attachSeat({ hide: pending.review === undefined ? card.hide : card.remove })
    this.#cards.set(pending.key, card)
    this.#publishPresence()
    return card
  }

  /**
   * Show the panel of one answerable tool call.
   * @param sessionId - Session the tool call belongs to.
   * @param callId - `ask_user_question` call whose panel to show, as its
   * transcript row spells it.
   * @returns whether a card for that call is still answerable.
   */
  reveal(sessionId: SessionId, callId: string): boolean {
    const card = this.byCallId(sessionId, callId)
    if (card === undefined) return false
    card.reveal()
    return true
  }

  /**
   * Show one settled tool call's recorded answers as a read-only card. A call
   * that somehow still holds a card is shown as it stands, so a live request is
   * never replaced by a stale copy of itself.
   * @param sessionId - Session the tool call belongs to.
   * @param callId - `ask_user_question` call whose record to show, as its
   * transcript row spells it.
   * @param record - the call's questions and recorded answers.
   * @returns true; a record always produces a card.
   */
  review(sessionId: SessionId, callId: string, record: UserQuestionRecord): boolean {
    const hydratedQuestions = this.#visualCache.hydrate(sessionId, callId, record.questions)
    const card = this.byCallId(sessionId, callId) ?? this.#create(new PendingQuestion(
      sessionId,
      hydratedQuestions,
      brandString<ToolCallId>(callId),
      () => this.keysFor(sessionId),
      record.answers,
    ))
    card.reveal()
    return true
  }

  /** Remember resolved visual HTML payloads even when another surface handles the live waterfall. */
  rememberVisual(sessionId: SessionId, callId: string, questions: readonly AskUserQuestionItem[]): void {
    if (hasVisualQuestion(questions)) {
      this.#visualCache.remember(sessionId, callId, questions)
    }
  }

  /**
   * Hand every live waterfall back at plugin teardown. The pending-interaction
   * registry only drains what it currently holds, and a hidden card is not in
   * it, so its Host request would wait for its own abort instead.
   */
  dispose(): void {
    for (const card of this.values()) {
      card.pending.delegate()
      card.remove()
    }
  }
}

interface AppCenterAskInterceptorLike {
  claims?: (sessionId: string) => boolean
  shouldUseBetterAsk?: (sessionId: string, request?: unknown) => boolean
  isBetterAskEnabled?: (sessionId: string, request?: unknown) => boolean
}

function createClientScopeController(
  ctx: ClientContext,
  onScopeChange: () => void,
): BetterAskUserClientScopeService {
  let localFilter: ClientSessionScopeFilter | null = null

  const isSessionInScope = (sessionId: string, request?: unknown): boolean => {
    if (localFilter !== null && !localFilter(sessionId, request)) {
      return false
    }
    const external = (ctx as { get?: (name: string) => unknown }).get?.('betterAskScope') as
      ExternalBetterAskScopeProvider | undefined
    if (external !== undefined) {
      if (typeof external.shouldHandle === 'function' && !external.shouldHandle(sessionId, request)) {
        return false
      }
      if (typeof external.isSessionInScope === 'function' && !external.isSessionInScope(sessionId, request)) {
        return false
      }
    }
    const interceptor = (ctx as { get?: (name: string) => unknown }).get?.('appCenterAskInterceptor') as
      AppCenterAskInterceptorLike | undefined
    if (interceptor !== undefined) {
      if (typeof interceptor.shouldUseBetterAsk === 'function' && !interceptor.shouldUseBetterAsk(sessionId, request)) {
        return false
      }
      if (typeof interceptor.isBetterAskEnabled === 'function' && !interceptor.isBetterAskEnabled(sessionId, request)) {
        return false
      }
    }
    return true
  }

  return {
    setSessionScopeFilter(filter: ClientSessionScopeFilter | null): void {
      if (filter !== null && typeof filter !== 'function') {
        throw new TypeError('betterAskUserScope.setSessionScopeFilter requires a function or null')
      }
      localFilter = filter
      onScopeChange()
    },
    getSessionScopeFilter(): ClientSessionScopeFilter | null {
      return localFilter
    },
    isSessionInScope,
    refresh(): void {
      onScopeChange()
    },
  }
}

/** Observe a blocking Host deadline without claiming the wait or settling the answer locally. */
async function watchTimeout(ctx: ClientContext, pending: PendingQuestion, id: QuestionTimeoutId, signal: AbortSignal): Promise<void> {
  const userQuestions = ctx.remote.userQuestions as {
    watchTimeout?: (sessionId: SessionId, id: QuestionTimeoutId, signal: AbortSignal) => AsyncIterable<{ remainingMs: number } | { held: true }>
    holdTimeout?: (sessionId: SessionId, id: QuestionTimeoutId) => Promise<{ ok: boolean; value?: boolean }>
  }
  if (typeof userQuestions.watchTimeout !== 'function') return
  const { sessionId } = pending
  let holding = false
  const release = (): void => { holding = false }
  let confirmHold: (() => void) | undefined
  const hold = (): void => {
    if (holding || signal.aborted || typeof userQuestions.holdTimeout !== 'function') return
    holding = true
    void userQuestions.holdTimeout(sessionId, id).then((result: { ok: boolean; value?: boolean }) => {
      release()
      if (result.ok && result.value) confirmHold?.()
    }, release)
  }

  const visible = (): boolean => (ctx.sessions.list.getSnapshot().byId[sessionId]?.retainedBy.mainView ?? 0) > 0
  let wasVisible = visible()
  const unsubscribe = ctx.sessions.list.subscribe(() => {
    const active = visible()
    if (active && !wasVisible) hold()
    wasVisible = active
  })

  let timer: ReturnType<typeof setInterval> | undefined
  try {
    for await (const frame of userQuestions.watchTimeout(sessionId, id, signal)) {
      if ('held' in frame || signal.aborted) return
      const deadline = Date.now() + frame.remainingMs
      const tick = (): void => {
        const remainingMs = Math.max(0, deadline - Date.now())
        if (remainingMs === 0) clearInterval(timer)
        pending.setAutoReject({ remainingMs, hold })
      }
      clearInterval(timer)
      timer = setInterval(tick, 1000)
      tick()
    }
  } catch (error) {
    if (signal.aborted) return
    const logger = (ctx as { get?: (name: string) => unknown }).get?.('logger') as
      { warn?: (message: string, ...args: unknown[]) => void } | undefined
    logger?.warn?.('question countdown stream failed: %s', error)
    const ended = Promise.withResolvers<void>()
    confirmHold = ended.resolve
    signal.addEventListener('abort', () => { ended.resolve() }, { once: true })
    await ended.promise
  } finally {
    clearInterval(timer)
    unsubscribe()
    pending.setAutoReject(undefined)
  }
}

/** Present one forwarded request through its card until the waterfall settles. */
async function answerQuestion(
  ctx: ClientContext,
  owner: ClientContext,
  request: ClientQuestionRequest,
  next: ClientQuestionNext,
  cards: QuestionCards,
  scope: BetterAskUserClientScopeService,
): Promise<ClientQuestionAnswer> {
  const sessionId = ctx.sessions.scopeOf(owner)
    ?? (request.agent === undefined ? undefined : ctx.sessions.scopeOf(request.agent as unknown as ClientContext))
  if (sessionId === undefined) {
    const logger = (ctx as { get?: (name: string) => unknown }).get?.('logger') as
      { warn?: (message: string) => void } | undefined
    logger?.warn?.(`Better Ask User: could not resolve the Session for ${request.wait?.callId ?? 'a question without a call id'}; the question card cannot be created`)
    return next()
  }
  const callId = request.wait?.callId
  // Yield to an active App Center Creation Studio surface that explicitly claims this session.
  const interceptor = (ctx as { get?: (name: string) => unknown }).get?.('appCenterAskInterceptor') as
    AppCenterAskInterceptorLike | undefined
  if (interceptor?.claims?.(String(sessionId)) === true) {
    if (callId !== undefined) cards.rememberVisual(sessionId, callId, request.questions)
    return next()
  }
  // When this session is outside Better Ask scope:
  // 1. Give any downstream listener (e.g. official ui-user-questions) first crack via next().
  // 2. If next() returns a non-symbol answer, a downstream listener handled it -> return it.
  // 3. If next() returns the end-of-chain symbol (e.g. ui-user-questions is disabled),
  //    fall back cleanly to vanilla official rendering with better = undefined and no visual enhancements.
  const inScope = scope.isSessionInScope(String(sessionId), request)
  if (!inScope) {
    const delegated = await next()
    if (typeof delegated !== 'symbol') {
      return delegated
    }
  }
  const better = inScope ? (request as { better?: BetterAskConfig }).better : undefined
  const effectiveQuestions = inScope ? request.questions : stripVisualFields(request.questions)
  const card = cards.ensure(sessionId, effectiveQuestions, callId, better, { hydrateVisual: inScope })
  if (!inScope) {
    card.pending.configure({})
  }
  const claimLifetime = new AbortController()
  const fiberSignal = (ctx as { fiber?: { signal?: AbortSignal } }).fiber?.signal
  const claimSignals: AbortSignal[] = [claimLifetime.signal]
  if (request.signal !== undefined) claimSignals.push(request.signal)
  if (fiberSignal !== undefined) claimSignals.push(fiberSignal)
  const claimSignal = claimSignals.length === 1 ? claimLifetime.signal : AbortSignal.any(claimSignals)
  let claim: ReturnType<typeof ctx.remote.userQuestions.attachWait> | undefined
  let claimEnded: Promise<never> | undefined
  let delegateRequest: (() => void) | undefined
  const releaseClaim = request.wait?.timed === true && callId !== undefined
    ? ctx.effect(() => {
      claim = ctx.remote.userQuestions.attachWait(sessionId, callId, claimSignal)
      return async () => {
        delegateRequest?.()
        claimLifetime.abort()
        claim?.dispose()
        if (claimEnded !== undefined) await Promise.allSettled([claimEnded])
      }
    }, 'ui-user-questions: foreground claim')
    : undefined
  const observation = request.timeout === undefined
    ? undefined
    : watchTimeout(ctx, card.pending, request.timeout.id, claimSignal)
  const completed = Promise.withResolvers<void>()
  const finishRequest = card.trackRequest(completed.promise)
  try {
    const iterator = claim?.[Symbol.asyncIterator]()
    const opening = iterator === undefined ? undefined : await iterator.next()
    if (opening?.done === true) return await next()
    const waterfall = createWaterfallRequest(
      opening === undefined ? undefined : Date.now() + opening.value.remainingMs,
      claimSignal,
      (channel) => { card.pending.detachWaterfall(channel) },
    )
    // Cancellation may win between the first claim frame and this continuation.
    // The request has already settled, so its channel must never reach the card.
    if (claimSignal.aborted) return await waterfall.result
    delegateRequest = () => { waterfall.channel.delegate() }
    card.pending.attachWaterfall(waterfall.channel)
    if (iterator !== undefined) {
      claimEnded = (async () => {
        await iterator.next()
        throw new Error('the foreground question wait ended')
      })()
    }
    try {
      return await (claimEnded === undefined ? waterfall.result : Promise.race([waterfall.result, claimEnded]))
    } catch (error) {
      if (waterfall.isDelegation(error)) {
        if (observation !== undefined) claimLifetime.abort()
        await releaseClaim?.()
        return await next()
      }
      throw error
    }
  } finally {
    if (releaseClaim === undefined) {
      claimLifetime.abort()
      if (observation !== undefined) await observation
    } else if (claimEnded === undefined) await releaseClaim()
    else {
      // The Host closes the claim after accepting the waterfall outcome.
      // A local return precedes transmission and cannot release that claim.
      void Promise.allSettled([claimEnded]).then(() => { void releaseClaim() })
    }
    // A blocking request (without a call id or non-timed) is not tracked by the
    // continued-question projection; its live card ends when its waterfall settles.
    if (callId === undefined || request.wait?.timed !== true) card.remove()
    completed.resolve()
    finishRequest()
  }
}

/**
 * Mirror answerable calls onto cards. A submitted reply in the durable Inbox
 * removes the editable card until the reply is admitted or discarded.
 */
function publishContinuedQuestions(
  ctx: ClientContext,
  cards: QuestionCards,
  scope: BetterAskUserClientScopeService,
): { reconcile: () => void; dispose: () => void } {
  const sessions = ctx.sessions
  const stopProjections = new Map<SessionId, () => void>()

  const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T => {
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const rpcFor = (sessionId: SessionId, callId: ToolCallId): QuestionRpcChannel => ({
    answer: async answer => unwrap(await ctx.remote.userQuestions.answer(sessionId, callId, answer)),
  })

  const reconcile = (): void => {
    const snapshot = sessions.list.getSnapshot()
    const bound = new Map(Object.values(snapshot.byId).flatMap((summary) => {
      const binding = sessions.binding(summary.id)
      return binding === undefined ? [] : [[summary.id, binding] as const]
    }))
    for (const [sessionId, stop] of stopProjections) {
      if (bound.has(sessionId)) continue
      stop()
      stopProjections.delete(sessionId)
    }
    for (const [sessionId, binding] of bound) {
      if (stopProjections.has(sessionId)) continue
      const stopQuestions = binding.session.projections.faceOf('userQuestions').subscribe(reconcile)
      const stopInbox = binding.session.projections.faceOf('inbox').subscribe(reconcile)
      stopProjections.set(sessionId, () => { stopQuestions(); stopInbox() })
    }
    const rows = new Map<string, { sessionId: SessionId; row: PendingUserQuestion }>()
    for (const [sessionId, binding] of bound) {
      const projected = binding.session.projections.faceOf('userQuestions').getSnapshot() as
        UserQuestionProjectionView | undefined
      const inbox = binding.session.projections.faceOf('inbox').getSnapshot() as InboxWireState | undefined
      const queued = new Set<string>()
      for (const message of [...(inbox?.['next-step'] ?? []), ...(inbox?.['next-turn'] ?? [])]) {
        if (typeof message !== 'object' || message === null || Array.isArray(message)) continue
        const source = message.source
        if (typeof source !== 'object' || source === null || Array.isArray(source)) continue
        if (source.kind === 'user-question-reply' && typeof source.callId === 'string') queued.add(source.callId)
      }
      for (const row of projected?.active ?? []) {
        if (row.state === 'continued' && queued.has(row.callId)) continue
        rows.set(PendingQuestion.keyOf(sessionId, row.callId), { sessionId, row })
      }
    }
    for (const { sessionId, row } of rows.values()) {
      const inScope = scope.isSessionInScope(String(sessionId))
      if (row.state === 'continued') {
        const card = cards.ensure(
          sessionId,
          inScope ? row.questions : stripVisualFields(row.questions),
          row.callId,
          undefined,
          { hydrateVisual: inScope },
        )
        if (!inScope) {
          card.pending.configure({})
        }
        card.pending.attachRpc(rpcFor(sessionId, row.callId))
        card.pending.setState('continued')
        continue
      }
      const existing = cards.byCallId(sessionId, row.callId)
      if (existing !== undefined) {
        if (!inScope) existing.pending.configure({})
        existing.pending.setState('open')
      }
    }
    for (const card of cards.values()) {
      // A review card's call already settled, so the projection no longer lists it as answerable.
      if (card.pending.review !== undefined) continue
      if (!scope.isSessionInScope(String(card.pending.sessionId))) {
        card.pending.configure({})
      }
      if (card.pending.callId === undefined
        || rows.has(card.pending.key)
        || card.hasRequest()
        || card.pending.hasWaterfall()) continue
      card.remove()
    }
  }

  reconcile()
  const stopList = sessions.list.subscribe(reconcile)
  let stopExternal: (() => void) | undefined
  const attachExternal = (provider: ExternalBetterAskScopeProvider | undefined): void => {
    stopExternal?.()
    stopExternal = typeof provider?.subscribe === 'function'
      ? provider.subscribe(reconcile)
      : undefined
    reconcile()
  }
  const initialExternal = (ctx as { get?: (name: string) => unknown }).get?.('betterAskScope') as
    ExternalBetterAskScopeProvider | undefined
  if (initialExternal !== undefined) {
    attachExternal(initialExternal)
  }
  if (typeof (ctx as { inject?: unknown }).inject === 'function') {
    ctx.inject(['betterAskScope' as never], (scopeCtx: ClientContext) => {
      const provided = (scopeCtx as { get?: (name: string) => unknown }).get?.('betterAskScope') as
        ExternalBetterAskScopeProvider | undefined
      attachExternal(provided)
      scopeCtx.effect(() => () => {
        stopExternal?.()
        stopExternal = undefined
        reconcile()
      }, 'better-ask-user: external scope subscription')
    })
  }
  return {
    reconcile,
    dispose: () => {
      stopExternal?.()
      stopList()
      for (const stop of stopProjections.values()) stop()
      stopProjections.clear()
    },
  }
}

/**
 * Client plugin body: register the `question` dictionaries, the question
 * composer into the composer chain, and the late-reply conversation node.
 * Zero business face — data and verbs live on the matched carrier; t rides
 * the standard locale seat.
 * @param ctx - client root context.
 */
const SETTINGS_NS = 'better-ask-user-settings'
// Standalone first, then Better DSH and the legacy Apollo integration aliases.
// The profile inserts the row from its bundle patch, so the Plugins page looks
// the page up as '<declaring bundle>#dsh-better-ask-user'.
const ROW_CONFIG_KEYS = Object.freeze([
  'dsh-better-ask-user#dsh-better-ask-user',
  'dsh-better-dsh#dsh-better-ask-user',
  '@menghuan1918/dsh-apollo#dsh-better-ask-user',
  'dsh-apollo#dsh-better-ask-user',
])

const NOOP_SUBSCRIBE = () => () => {}
const NOOP_SNAPSHOT = () => undefined
const NOOP_LOCALE_SNAPSHOT = () => 0
const RENDER_EMPTY_SLOT: QuestionComposerProps['renderSlot'] = () => null

function createFallbackTranslate(): QuestionComposerProps['t'] {
  const preferZh = typeof navigator !== 'undefined' && typeof navigator.language === 'string'
    && navigator.language.toLowerCase().startsWith('zh')
  const dict: Record<string, string> = preferZh
    ? { ...zh, submit: '提交', submitting: '提交中…', copy: '复制', copied: '已复制', 'codeBlock.title': '代码', 'codeBlock.wrap': '换行', 'codeBlock.unwrap': '不换行', 'markdown.footnotes': '脚注' }
    : { ...en, submit: 'Submit', submitting: 'Submitting…', copy: 'Copy', copied: 'Copied', 'codeBlock.title': 'Code', 'codeBlock.wrap': 'Wrap', 'codeBlock.unwrap': 'Unwrap', 'markdown.footnotes': 'Footnotes' }
  return ((key: string, params?: Record<string, string | number>) => {
    const template = dict[key] ?? en[key as QuestionKey] ?? key
    if (params === undefined) return template
    return Object.entries(params).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      template,
    )
  }) as QuestionComposerProps['t']
}

interface EmbeddedPanelInternalProps extends EmbeddedQuestionPanelProps {
  overrideT?: QuestionComposerProps['t']
}

function createEmbeddedQuestionPanel(
  ctx: ClientContext,
  cards: QuestionCards,
): {
  EmbeddedQuestionPanel: BetterAskUserEmbedService['EmbeddedQuestionPanel']
  EmbeddedFactoryPanel: SlotComponent<FactoryComponentPropsOf<'better-ask-user.embedded-panel'>>
} {
  const fallbackT = createFallbackTranslate()
  const subscribeCards = (listener: () => void) => cards.subscribeCards(listener)

  function EmbeddedQuestionPanelInner({
    sessionId,
    onLetAiDecide,
    letAiDecideLabel,
    letAiDecideMessage,
    overrideT,
  }: EmbeddedPanelInternalProps) {
    const pending = useSyncExternalStore(
      subscribeCards,
      () => cards.getPendingForSession(sessionId),
      () => cards.getPendingForSession(sessionId),
    )

    // Subscribe to locale revisions so the embedded panel updates live on language switches.
    const localeService = ctx.locale
    const subscribeLocale = useCallback(
      (listener: () => void) => (typeof localeService?.subscribe === 'function' ? localeService.subscribe(listener) : () => {}),
      [localeService],
    )
    const getLocaleRevision = useCallback(
      () => (typeof localeService?.getSnapshot === 'function' ? localeService.getSnapshot().revision : 0),
      [localeService],
    )
    const localeRevision = useSyncExternalStore(subscribeLocale, getLocaleRevision, NOOP_LOCALE_SNAPSHOT)

    const t = useMemo<QuestionComposerProps['t']>(() => {
      if (overrideT !== undefined) return overrideT
      void localeRevision
      if (typeof localeService?.bind === 'function') {
        return localeService.bind(NS)
      }
      return fallbackT
    }, [overrideT, localeService, localeRevision])

    const [progressByRequest, setProgressByRequest] = useState<Record<string, QuestionDraftProgress>>({})
    const useStore = useCallback<QuestionComposerProps['useStore']>(
      select => select({ progressByRequest }),
      [progressByRequest],
    )
    const actions = useMemo<QuestionComposerProps['actions']>(() => ({
      replace: (requestKey, progress) => {
        setProgressByRequest(prev => ({ ...prev, [requestKey]: progress }))
      },
      clear: (requestKey) => {
        setProgressByRequest((prev) => {
          if (!(requestKey in prev)) return prev
          const next = { ...prev }
          delete next[requestKey]
          return next
        })
      },
      prune: (keep) => {
        const live = new Set(keep)
        setProgressByRequest((prev) => {
          const keys = Object.keys(prev)
          if (keys.every(k => live.has(k))) return prev
          return Object.fromEntries(keys.filter(k => live.has(k)).map(k => [k, prev[k]!]))
        })
      },
    }), [])

    const useQuestionCard = useCallback((
      key: string,
      select?: (snapshot: QuestionCardSnapshot | undefined) => unknown,
    ) => {
      const source = cards.source(key)
      const snapshot = useSyncExternalStore<QuestionCardSnapshot | undefined>(
        source !== undefined ? source.subscribe : NOOP_SUBSCRIBE,
        source !== undefined ? source.getSnapshot : NOOP_SNAPSHOT,
        source !== undefined ? source.getSnapshot : NOOP_SNAPSHOT,
      )
      return select === undefined ? snapshot : select(snapshot)
    }, []) as QuestionComposerProps['useQuestionCard']

    if (pending === null) return null

    return createElement(QuestionComposer, {
      matched: pending,
      t,
      useStore,
      useQuestionCard,
      actions,
      renderSlot: RENDER_EMPTY_SLOT,
      embedded: true,
      onLetAiDecide,
      letAiDecideLabel,
      letAiDecideMessage,
    } as QuestionComposerProps)
  }

  function EmbeddedQuestionPanel(props: EmbeddedQuestionPanelProps) {
    return createElement(EmbeddedQuestionPanelInner, props)
  }

  function EmbeddedFactoryPanel({
    sessionId,
    onLetAiDecide,
    letAiDecideLabel,
    letAiDecideMessage,
    t,
  }: FactoryComponentPropsOf<'better-ask-user.embedded-panel'>) {
    return createElement(EmbeddedQuestionPanelInner, {
      sessionId,
      onLetAiDecide,
      letAiDecideLabel,
      letAiDecideMessage,
      overrideT: t,
    })
  }

  return { EmbeddedQuestionPanel, EmbeddedFactoryPanel }
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-user-questions: dictionaries')
  ctx.effect(() => ctx.locale.register(SETTINGS_NS, { zh: settingsZh, en: settingsEn }), 'better-ask-user: settings dictionaries')
  ctx.effect(() => ctx.slots.inject('plugins.row.config', () => {
    const disposers: Array<() => void> = []
    for (const key of ROW_CONFIG_KEYS) {
      try {
        const dispose = ctx.slots.register({
          name: 'plugins.row.config',
          key,
          locale: SETTINGS_NS,
        } as any, SettingsEntry as any)
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch {
        // A rejected alias must not prevent the other keys from registering.
      }
    }
    return () => { for (const dispose of disposers) dispose() }
  }), 'better-ask-user: row config page')
  const questionDraftStore = createQuestionDraftStore()
  const registerPendingInteraction = ctx.uiSession.registerPendingInteraction<PendingQuestion>(
    pending => pending.kind === 'plan-review' ? 2 : 1,
  )
  const cards = new QuestionCards(registerPendingInteraction)
  ctx.effect(() => () => { cards.dispose() }, 'ui-user-questions: cards')
  const disposePanels = ctx.reflect.provide('userQuestionPanels', {
    reveal: (sessionId, callId) => cards.reveal(sessionId, callId),
    review: (sessionId, callId, record) => cards.review(sessionId, callId, record),
  } satisfies UserQuestionPanels)
  ctx.effect(() => disposePanels, 'ui-user-questions: answer panels')
  const { EmbeddedQuestionPanel, EmbeddedFactoryPanel } = createEmbeddedQuestionPanel(ctx, cards)
  if (typeof ctx.slots?.registerFactory === 'function') {
    const disposeFactory = ctx.slots.registerFactory(
      {
        name: 'better-ask-user.embedded-panel',
        scope: 'root',
        locale: NS,
      },
      EmbeddedFactoryPanel,
    )
    ctx.effect(() => disposeFactory, 'better-ask-user: embedded panel factory')
  }
  const disposeEmbed = ctx.reflect.provide('betterAskUserEmbed', {
    subscribe: (listener) => cards.subscribeCards(listener),
    getPending: (sessionId) => cards.getPendingForSession(sessionId),
    EmbeddedQuestionPanel,
  } satisfies BetterAskUserEmbedService)
  ctx.effect(() => disposeEmbed, 'better-ask-user: inline embed service')
  let reconcileContinued: (() => void) | undefined
  const scope = createClientScopeController(ctx, () => { reconcileContinued?.() })
  const disposeScope = ctx.reflect.provide('betterAskUserScope', scope)
  ctx.effect(() => disposeScope, 'better-ask-user: client scope service')
  ctx.effect(() => {
    const continued = publishContinuedQuestions(ctx, cards, scope)
    reconcileContinued = continued.reconcile
    return () => {
      if (reconcileContinued === continued.reconcile) reconcileContinued = undefined
      continued.dispose()
    }
  }, 'ui-user-questions: continued questions')
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview',
    key: 'ask_user_question',
    locale: NS,
    // The host already owns this key at priority 0; lower priority shadows it.
    priority: -1,
    inject: (sessionId: SessionId) => ({
      revealPanel: (callId: string) => ctx.get('userQuestionPanels')?.reveal(sessionId, callId) ?? false,
      reviewPanel: (callId: string, record: UserQuestionRecord) => ctx.get('userQuestionPanels')?.review(sessionId, callId, record) ?? false,
      keyedHooks: {
        questionPanelLive: (callId: string) => cards.presence(sessionId, callId),
      },
    }),
  }, AskHistoryRow))
  ctx.slots.inject('conversation.composer', () => ctx.slots.register(
    {
      name: 'conversation.composer',
      select: ({ pendingInteraction }: ComposerChainProps): PendingQuestion | null =>
        pendingInteraction instanceof PendingQuestion ? pendingInteraction : null,
      locale: NS,
      store: questionDraftStore,
      inject: () => ({ keyedHooks: { questionCard: (key: string) => cards.source(key) } }),
      children: { 'conversation.plan-review.actions': { kind: 'list', scope: 'session' } },
    },
    QuestionComposer,
  ))
  ctx.uiConversation.events.register(questionReplyDefinition)
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'question-reply',
    locale: NS,
  }, QuestionReplyView))
  ctx.remote.$on('user-questions/request', function (this: ClientContext, request: ClientQuestionRequest, next: ClientQuestionNext) {
    return answerQuestion(ctx, this, request, next, cards, scope)
  })
}

// Exported for the built-closure behavior tests; the client loader ignores it.
export { PendingQuestion, QuestionCards, SettingsEntry, VisualCache, hasVisualQuestion }
