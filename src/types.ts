/** Shared public Host types for dsh-better-ask-user. */
export type { AskConfig } from './config.js'
export type { ResolvedVisual, ResolveVisualOptions, VisualLayout } from './visual.js'
export type {
  PtcExemptionContext,
  PtcScopeFilter,
  SessionScopeFilter,
  VisualModeOptions,
} from './visual-mode.js'

/** Read-only status snapshot exposed by `betterAskUser.getStatus()` and `'better-ask-user/scope-changed'`. */
export interface BetterAskUserStatus {
  /** Preset ids currently requiring visual HTML prototypes. */
  readonly presets: readonly string[]
  /** Whether a runtime session scope filter is currently active. */
  readonly hasSessionScopeFilter: boolean
  /** Whether a runtime PTC scope filter is currently active. */
  readonly hasPtcScopeFilter: boolean
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Non-owner peer attempted a privileged betterAskUser remote operation. */
    'better-ask-user/forbidden': Record<string, never>
  }
}
