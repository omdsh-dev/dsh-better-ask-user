/** Public client-side SlotFactory & Cordis Context contract exported by `dsh-better-ask-user/client`. */
import type { ComponentType } from 'react'
import type {} from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

/** Props accepted by the `'better-ask-user.embedded-panel'` Component Factory and `betterAskUserEmbed.EmbeddedQuestionPanel`. */
export interface EmbeddedQuestionPanelProps {
  sessionId: string
  onLetAiDecide?: () => void
  letAiDecideLabel?: string
  letAiDecideMessage?: string
}

/** Client Cordis service letting host surfaces embed live asks inline. */
export interface BetterAskUserEmbedService {
  /** Subscribe to any change in live pending question cards across sessions. */
  subscribe(listener: () => void): () => void
  /** Return the current active (non-review, open/continued) pending question for a sessionId, or null. */
  getPending(sessionId: string): unknown
  /** Ready-to-render React component embedding QuestionComposer/VisualQuestionPanel directly inline. */
  EmbeddedQuestionPanel: ComponentType<EmbeddedQuestionPanelProps>
}

/** Predicate deciding whether the dsh-better-ask-user client handles a session/request. */
export type ClientSessionScopeFilter = (sessionId: string, request?: unknown) => boolean

/** Optional external scope provider registered by a sibling plugin as `betterAskScope`. */
export interface ExternalBetterAskScopeProvider {
  /** Return false to yield to official ui-user-questions via next() and skip continued cards. */
  shouldHandle?: (sessionId: string, request?: unknown) => boolean
  /** Alias for shouldHandle. */
  isSessionInScope?: (sessionId: string, request?: unknown) => boolean
  /** Optional subscription notifying when scope rules change so cards reconcile live. */
  subscribe?: (listener: () => void) => () => void
}

/** Client Cordis service exposed as `ctx.betterAskUserScope` for hot-switching client scope at runtime. */
export interface BetterAskUserClientScopeService {
  /** Set a dynamic session scope filter (`null` restores default `'all'` behavior). */
  setSessionScopeFilter(filter: ClientSessionScopeFilter | null): void
  /** Read the active local scope filter (`null` when handling all sessions). */
  getSessionScopeFilter(): ClientSessionScopeFilter | null
  /** Evaluate whether a session (and optional live request) is currently in scope for Better Ask. */
  isSessionInScope(sessionId: string, request?: unknown): boolean
  /** Trigger immediate reconciliation of active/continued cards after scope state changes. */
  refresh(): void
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    /** Reusable inline embedded question/visual prototype panel, renderable via `renderFactorySlot('better-ask-user.embedded-panel', props)`. */
    'better-ask-user.embedded-panel': {
      scope: 'root'
      props: EmbeddedQuestionPanelProps
      locale: 'question'
    }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    betterAskUserEmbed?: BetterAskUserEmbedService
    betterAskUserScope?: BetterAskUserClientScopeService
    betterAskScope?: ExternalBetterAskScopeProvider
  }
}
