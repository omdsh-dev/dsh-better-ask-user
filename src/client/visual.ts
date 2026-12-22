/** Client-side visual HTML prototype types, routing helpers, cache, and Host read fallback. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { AskUserQuestionItem, AskUserQuestionOption } from '@deepseek-ai/dsh-user-questions/types'

/** Supported visual presentation layouts. */
export type VisualLayout = 'grid' | 'split' | 'tabs'

/** Resolved HTML prototype payload forwarded from Host (or fetched on demand). */
export interface VisualPayload {
  /** Original model-provided visualPath string. */
  readonly path: string
  /** Canonical absolute path resolved on Host when admitted. */
  readonly resolvedPath?: string
  /** HTML content rendered inside `<iframe sandbox="allow-scripts" srcDoc={html} />`. */
  readonly html?: string
  /** Safe error reason when the file could not be read or failed security checks. */
  readonly error?: string
}

/** Option augmented with optional local HTML visual prototype metadata. */
export type VisualQuestionOption = AskUserQuestionOption & {
  readonly visualPath?: string
  readonly visual?: VisualPayload
}

/** Question augmented with optional local HTML visual prototype metadata. */
export type VisualQuestionItem = Omit<AskUserQuestionItem, 'options'> & {
  readonly visualPath?: string
  readonly visualLayout?: VisualLayout
  readonly visual?: VisualPayload
  readonly options?: readonly VisualQuestionOption[]
}

/** Authenticated Host route for cold-cache historical visual prototype reads. */
export const VISUAL_FETCH_ENDPOINT = '/api/better-ask-user/visual'

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** Type guard for valid visualLayout strings. */
export function isVisualLayout(value: unknown): value is VisualLayout {
  return value === 'grid' || value === 'split' || value === 'tabs'
}

/** Whether a single question or any of its options carries visual prototype metadata. */
export function hasVisualItem(question: VisualQuestionItem | AskUserQuestionItem): boolean {
  const item = question as VisualQuestionItem
  if (nonEmpty(item.visualPath) || item.visual !== undefined) return true
  if (Array.isArray(item.options)) {
    for (const option of item.options) {
      if (nonEmpty(option.visualPath) || option.visual !== undefined) return true
    }
  }
  return false
}

/** Whether any question in a batch should route to `<VisualQuestionPanel>`. */
export function hasVisualQuestion(questions: readonly (VisualQuestionItem | AskUserQuestionItem)[]): boolean {
  return questions.some(question => hasVisualItem(question))
}

/** Whether any option on a question carries a visual prototype. */
export function hasOptionVisuals(question: VisualQuestionItem): boolean {
  return (question.options ?? []).some(option => nonEmpty(option.visualPath) || option.visual !== undefined)
}

/** Whether the question itself carries a top-level visual prototype. */
export function hasQuestionVisual(question: VisualQuestionItem): boolean {
  return nonEmpty(question.visualPath) || question.visual !== undefined
}

/** Resolve the effective visual layout for one question. */
export function resolveVisualLayout(question: VisualQuestionItem): VisualLayout {
  if (isVisualLayout(question.visualLayout)) return question.visualLayout
  if (hasOptionVisuals(question)) return 'tabs'
  if (hasQuestionVisual(question)) return 'split'
  return 'tabs'
}

/** Count distinct visual prototypes referenced across a question batch (for history badges). */
export function countVisualPrototypes(questions: readonly (VisualQuestionItem | AskUserQuestionItem)[]): number {
  let count = 0
  for (const raw of questions) {
    const question = raw as VisualQuestionItem
    if (hasQuestionVisual(question)) count += 1
    for (const option of question.options ?? []) {
      if (nonEmpty(option.visualPath) || option.visual !== undefined) count += 1
    }
  }
  return count
}

/** Extract the displayable filename or short path label from a visualPath. */
export function visualPathLabel(visualPath: string | undefined): string {
  if (!nonEmpty(visualPath)) return ''
  const parts = visualPath.split(/[\\/]/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1]! : visualPath
}

interface CachedCallVisuals {
  byPath: Map<string, VisualPayload>
  byQuestionId: Map<string, VisualPayload>
  byOptionKey: Map<string, VisualPayload>
}

const DEFAULT_MAX_CACHED_CALLS = 100

/**
 * Bounded client-side cache of resolved visual HTML payloads keyed by `(sessionId, callId)`.
 * Preserves prototypes across projection reconciliation and `AskHistoryRow` review reopens
 * within the current client session.
 */
export class VisualCache {
  readonly #entries = new Map<string, CachedCallVisuals>()
  readonly #maxEntries: number

  constructor(maxEntries = DEFAULT_MAX_CACHED_CALLS) {
    this.#maxEntries = Math.max(1, maxEntries)
  }

  static keyOf(sessionId: SessionId | string, callId: string): string {
    return `${String(sessionId)}::${callId}`
  }

  remember(sessionId: SessionId | string, callId: string, questions: readonly (VisualQuestionItem | AskUserQuestionItem)[]): void {
    const key = VisualCache.keyOf(sessionId, callId)
    const existing = this.#entries.get(key)
    const entry: CachedCallVisuals = existing ?? {
      byPath: new Map(),
      byQuestionId: new Map(),
      byOptionKey: new Map(),
    }
    let stored = false
    for (const raw of questions) {
      const question = raw as VisualQuestionItem
      if (question.visual !== undefined) {
        entry.byQuestionId.set(question.id, question.visual)
        if (nonEmpty(question.visualPath)) entry.byPath.set(question.visualPath, question.visual)
        if (nonEmpty(question.visual.path)) entry.byPath.set(question.visual.path, question.visual)
        stored = true
      }
      for (const option of question.options ?? []) {
        if (option.visual !== undefined) {
          entry.byOptionKey.set(`${question.id}::${option.label}`, option.visual)
          if (nonEmpty(option.visualPath)) entry.byPath.set(option.visualPath, option.visual)
          if (nonEmpty(option.visual.path)) entry.byPath.set(option.visual.path, option.visual)
          stored = true
        }
      }
    }
    if (!stored) return
    // Refresh LRU order.
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value
      if (oldest === undefined) break
      this.#entries.delete(oldest)
    }
  }

  /** Merge cached visual payloads into a question batch (e.g. from projection or history argsRaw). */
  hydrate<T extends AskUserQuestionItem>(
    sessionId: SessionId | string,
    callId: string | undefined,
    questions: readonly T[],
  ): T[] {
    if (callId === undefined) return [...questions]
    const entry = this.#entries.get(VisualCache.keyOf(sessionId, callId))
    if (entry === undefined) return [...questions]
    return questions.map((raw) => {
      const question = raw as VisualQuestionItem
      const resolvedQVisual = question.visual
        ?? (nonEmpty(question.visualPath) ? entry.byPath.get(question.visualPath) : undefined)
        ?? entry.byQuestionId.get(question.id)
      const resolvedOptions = question.options?.map((option) => {
        const resolvedOVisual = option.visual
          ?? (nonEmpty(option.visualPath) ? entry.byPath.get(option.visualPath) : undefined)
          ?? entry.byOptionKey.get(`${question.id}::${option.label}`)
        if (resolvedOVisual === undefined || option.visual !== undefined) return option
        return {
          ...option,
          ...(option.visualPath === undefined ? { visualPath: resolvedOVisual.path } : {}),
          visual: resolvedOVisual,
        }
      })
      const changed = (resolvedQVisual !== undefined && question.visual === undefined)
        || (resolvedOptions !== undefined && resolvedOptions.some((opt, idx) => opt !== question.options?.[idx]))
      if (!changed) return raw
      return {
        ...raw,
        ...(resolvedQVisual !== undefined && question.visual === undefined
          ? {
              ...(question.visualPath === undefined ? { visualPath: resolvedQVisual.path } : {}),
              visual: resolvedQVisual,
            }
          : {}),
        ...(resolvedOptions !== undefined ? { options: resolvedOptions } : {}),
      } as T
    })
  }

  get size(): number {
    return this.#entries.size
  }

  clear(): void {
    this.#entries.clear()
  }
}

/**
 * Cold-cache fallback: request a local visual HTML prototype from the authenticated Host route.
 * Never throws; returns `{ path, error }` when unavailable.
 */
export async function fetchVisualFromHost(
  sessionId: SessionId | string,
  visualPath: string,
  signal?: AbortSignal,
): Promise<VisualPayload> {
  if (typeof globalThis.fetch !== 'function') {
    return { path: visualPath, error: 'Fetch API is unavailable in this environment' }
  }
  const params = new URLSearchParams({ sessionId: String(sessionId), path: visualPath })
  try {
    const response = await globalThis.fetch(`${VISUAL_FETCH_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      credentials: 'same-origin',
      signal,
    })
    if (!response.ok) {
      return { path: visualPath, error: `Failed to load visual prototype (HTTP ${String(response.status)})` }
    }
    const payload = await response.json() as Partial<VisualPayload> | null
    if (payload === null || typeof payload !== 'object') {
      return { path: visualPath, error: 'Invalid visual prototype response from host' }
    }
    return {
      path: typeof payload.path === 'string' ? payload.path : visualPath,
      ...(typeof payload.resolvedPath === 'string' ? { resolvedPath: payload.resolvedPath } : {}),
      ...(typeof payload.html === 'string' ? { html: payload.html } : {}),
      ...(typeof payload.error === 'string' ? { error: payload.error } : {}),
    }
  } catch (error) {
    return {
      path: visualPath,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
