/** Minimal optional plugin seams not declared by the public host packages. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsService } from './settings.js'
import type { AskConfig } from './config.js'
import type { ResolvedVisual, VisualLayout } from './visual.js'
import type { BetterAskUserService, VisualModeOptions } from './visual-mode.js'
import type { BetterAskUserStatus } from './types.js'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'

/** Additive wire payload forwarded by the host to this plugin's client. */
declare module '@deepseek-ai/dsh-user-questions' {
  interface AskUserQuestionOption {
    visualPath?: string
    visual?: ResolvedVisual
  }

  interface AskUserQuestionItem {
    visualPath?: string
    visualLayout?: VisualLayout
    visual?: ResolvedVisual
  }

  interface AskUserQuestionRequest {
    better?: {
      waitMs: number
      timeoutMode: AskConfig['timeoutBehavior']
      defaultAnswer?: AskUserQuestionAnswer & { autoSelected?: boolean; warning?: string }
    }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Emitted whenever betterAskUser visual presets or session/PTC scope filters change. */
    'better-ask-user/scope-changed'(status: BetterAskUserStatus): void
  }

  interface Context {
    settings: SettingsService & {
      configure(options: { auto: boolean }, fiber: Context['fiber']): () => void
    }
    betterPtc?: {
      register(
        name: string,
        options?: {
          shouldExempt?: (context?: {
            toolName?: string
            spec?: unknown
            bindings?: unknown[]
            sessionId?: string
          }) => boolean
        },
      ): () => void
      setScopeFilter?(
        predicate: ((context: {
          toolName?: string
          spec?: unknown
          bindings?: unknown[]
          sessionId?: string
        }) => boolean) | null,
      ): void
      setGlobalEnabled?(enabled: boolean): void
      isExemptAllowed?(toolName: string, spec?: unknown): boolean
    }
    betterAskUser?: BetterAskUserService
    betterAskUserVisualMode?: boolean | VisualModeOptions
    goals?: {
      get?(agent: Agent): { phase?: string; activation?: string } | undefined
    }
    workingDirectory?: {
      get?(session: unknown): string | undefined
    }
    sessionPersistence?: {
      stat?(sessionId: string): Promise<{ header?: { cwd?: string } } | undefined>
    }
    connection?: {
      fetch?: {
        register(route: {
          path: string
          methods: readonly string[]
          requestBody: 'buffered'
          fetch: (request: Request) => Promise<Response>
        }): () => void
      }
    }
  }
}
