/**
 * Per-preset / per-agent forced visual Q&A mode registry, TypertRemoteService,
 * and preset-scoped plugin.
 *
 * Normal sessions stay completely unaffected unless they opt in via one of:
 * 1. Including `dsh-better-ask-user/visual-mode` in an agent preset's `config.plugins`.
 * 2. Calling `ctx.betterAskUser.requireVisualForPreset(presetId)` from a Host plugin.
 * 3. Calling `ctx.betterAskUser.requireVisualForAgent(agent)` or `requireVisualForScope(agentCtx)`.
 * 4. Providing an isolated `betterAskUserVisualMode` service on `agentCtx`.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { resolveVisualFile, type ResolvedVisual, type ResolveVisualOptions } from './visual.js'
import type { BetterAskUserStatus } from './types.js'

/** Configuration for forced visual HTML Q&A mode on a preset or agent. */
export interface VisualModeOptions {
  /** Whether visual prototypes are required (defaults to true). */
  required?: boolean
  /** Optional extra instruction appended to the ask_user_question tool description. */
  descriptionHint?: string
}

/** Predicate deciding whether dsh-better-ask-user shadows `ask_user_question` for a given Agent. */
export type SessionScopeFilter = (agent: Agent) => boolean

/** Context passed to optional PTC deadline exemption predicates. */
export interface PtcExemptionContext {
  toolName?: string
  spec?: unknown
  bindings?: unknown[]
  sessionId?: string
}

/** Predicate deciding whether `ask_user_question` PTC deadline exemption applies for a run/call. */
export type PtcScopeFilter = (context?: PtcExemptionContext) => boolean

/** Structural contract shared by `BetterAskUserService` and standalone `VisualModeRegistry`. */
export interface BetterAskUserServiceContract {
  getStatus(): BetterAskUserStatus
  requireVisualForPreset(presetId: string, options?: VisualModeOptions): () => void
  requireVisualForAgent(agent: Agent, options?: VisualModeOptions): () => void
  requireVisualForScope(agentCtx: Context, options?: VisualModeOptions): () => void
  isVisualRequired(agent: Agent | undefined): boolean
  getVisualMode(agent: Agent | undefined): VisualModeOptions | undefined
  setSessionScopeFilter(filter: SessionScopeFilter | null): void
  getSessionScopeFilter(): SessionScopeFilter | null
  isAgentInScope(agent: Agent | undefined): boolean
  setPtcScopeFilter(filter: PtcScopeFilter | null): void
  getPtcScopeFilter(): PtcScopeFilter | null
  shouldExemptPtc(context?: PtcExemptionContext): boolean
  refreshAgents(): void
  resolveVisual(visualPath: string, options?: ResolveVisualOptions | string): Promise<ResolvedVisual>
  onChange(listener: () => void): () => void
  dispose(): void
}

/** Read-only subset consumed by `createBetterAskTool`. */
export interface VisualModeReader {
  getVisualMode(agent: Agent | undefined): VisualModeOptions | undefined
}

/** Model-facing tool description addendum when forced visual mode is active. */
export const VISUAL_MODE_DESCRIPTION_APPEND =
  '\n\n[Visual Q&A Mode] Before asking the user about UI, layout, visual style, or interaction choices, '
  + 'write minimalist, self-contained local .html prototype file(s) in the session working directory '
  + '(e.g. prototypes/option-a.html). '
  + 'STRICT BINDING RULES: '
  + '(1) When comparing multiple options, attach a dedicated `visualPath` on EACH option (options automatically render as first-level switching tabs — NEVER embed competing "Option A / Option B" switchers or confirm/submit buttons inside an option HTML; each HTML must only depict that single option). '
  + '(2) Only attach `visualPath` on the question itself (without per-option `visualPath`) when a single unified prototype genuinely needs internal state switching while options below confirm the decision. '
  + 'Only omit `visualPath` when a visual prototype genuinely does not apply, and set `allowTextOnly: true` on the question.'

/** Tool validation error returned to the model when visual mode is required but no visualPath is supplied. */
export const VISUAL_REQUIRED_ERROR_MESSAGE =
  'Visual Q&A mode is active for this session: write minimalist local .html prototype file(s) in the working directory '
  + 'and attach their path(s) via `visualPath` on the question or its options before calling ask_user_question '
  + '(or explicitly set `allowTextOnly: true` on the question if a visual prototype is not applicable).'

interface GlobalVisualScopeStore {
  scopes: WeakMap<object, VisualModeOptions>
  listeners: Set<() => void>
}

const GLOBAL_STORE_KEY = Symbol.for('dsh-better-ask-user.visual-mode-scopes')

function getGlobalScopeStore(): GlobalVisualScopeStore {
  const g = globalThis as Record<symbol, GlobalVisualScopeStore | undefined>
  let store = g[GLOBAL_STORE_KEY]
  if (store === undefined) {
    store = { scopes: new WeakMap(), listeners: new Set() }
    g[GLOBAL_STORE_KEY] = store
  }
  return store
}

function normalizeVisualModeValue(value: unknown): VisualModeOptions | undefined {
  if (value === true) return { required: true }
  if (value !== null && typeof value === 'object') {
    const record = value as VisualModeOptions
    if (record.required === false) return undefined
    return {
      required: true,
      ...(typeof record.descriptionHint === 'string' && record.descriptionHint.trim() !== ''
        ? { descriptionHint: record.descriptionHint }
        : {}),
    }
  }
  return undefined
}

function readAgentPreset(agent: Agent | undefined): string | undefined {
  const preset = (agent as { session?: { header?: { agentPreset?: unknown } } } | undefined)?.session?.header?.agentPreset
  return typeof preset === 'string' && preset.trim() !== '' ? preset : undefined
}

function readScopedMarker(rootCtx: Context | undefined, agent: Agent | undefined): VisualModeOptions | undefined {
  const agentCtx = (agent as { ctx?: Context } | undefined)?.ctx
  if (agentCtx === undefined || typeof agentCtx !== 'object') return undefined
  const store = getGlobalScopeStore()
  const fromScopeMap = store.scopes.get(agentCtx)
  if (fromScopeMap !== undefined) return fromScopeMap
  // Also support an isolated `betterAskUserVisualMode` Cordis service on agent.ctx,
  // while guarding against accidental un-isolated root leakage.
  const getter = (agentCtx as { get?: (name: string) => unknown }).get
  if (typeof getter === 'function') {
    const candidate = getter.call(agentCtx, 'betterAskUserVisualMode')
    if (candidate !== undefined) {
      const rootValue = rootCtx !== undefined && typeof (rootCtx as { get?: (name: string) => unknown }).get === 'function'
        ? (rootCtx as { get: (name: string) => unknown }).get('betterAskUserVisualMode')
        : undefined
      if (agentCtx !== rootCtx && candidate !== rootValue) {
        return normalizeVisualModeValue(candidate)
      }
    }
  }
  return undefined
}

/**
 * Standalone helper to inspect whether an agent carries a scope-level visual mode marker
 * (even when `createBetterAskTool` is constructed without an explicit `VisualModeRegistry`).
 */
export function getScopedVisualMode(rootCtx: Context | undefined, agent: Agent | undefined): VisualModeOptions | undefined {
  const fromService = (rootCtx as { get?: (name: string) => unknown } | undefined)?.get?.('betterAskUser') as
    { getVisualMode?: (agent: Agent | undefined) => VisualModeOptions | undefined } | undefined
  if (typeof fromService?.getVisualMode === 'function') {
    return fromService.getVisualMode(agent)
  }
  return readScopedMarker(rootCtx, agent)
}

/** Build the enhanced ask_user_question description when forced visual mode is active. */
export function enhanceDescriptionForVisualMode(baseDescription: string, options: VisualModeOptions): string {
  const hint = typeof options.descriptionHint === 'string' && options.descriptionHint.trim() !== ''
    ? `\n${options.descriptionHint.trim()}`
    : ''
  return `${baseDescription}${VISUAL_MODE_DESCRIPTION_APPEND}${hint}`
}

/** Standalone registry for minimal non-Cordis test doubles and backing state of `BetterAskUserService`. */
export class VisualModeRegistry implements BetterAskUserServiceContract {
  readonly #rootCtx: Context
  readonly #presets = new Map<string, VisualModeOptions>()
  readonly #agents = new WeakMap<object, VisualModeOptions>()
  readonly #changeListeners = new Set<() => void>()
  readonly #stopGlobalListener: () => void
  #sessionScopeFilter: SessionScopeFilter | null = null
  #ptcScopeFilter: PtcScopeFilter | null = null

  constructor(rootCtx: Context) {
    this.#rootCtx = rootCtx
    const store = getGlobalScopeStore()
    const notify = () => { this.#notify() }
    store.listeners.add(notify)
    this.#stopGlobalListener = () => { store.listeners.delete(notify) }
  }

  onChange(listener: () => void): () => void {
    this.#changeListeners.add(listener)
    return () => { this.#changeListeners.delete(listener) }
  }

  #notify(): void {
    for (const listener of [...this.#changeListeners]) listener()
  }

  getStatus(): BetterAskUserStatus {
    return {
      presets: [...this.#presets.keys()],
      hasSessionScopeFilter: this.#sessionScopeFilter !== null,
      hasPtcScopeFilter: this.#ptcScopeFilter !== null,
    }
  }

  setSessionScopeFilter(filter: SessionScopeFilter | null): void {
    if (filter !== null && typeof filter !== 'function') {
      throw new TypeError('betterAskUser.setSessionScopeFilter requires a function or null')
    }
    this.#sessionScopeFilter = filter
    this.#notify()
  }

  getSessionScopeFilter(): SessionScopeFilter | null {
    return this.#sessionScopeFilter
  }

  isAgentInScope(agent: Agent | undefined): boolean {
    if (this.#sessionScopeFilter === null) return true
    if (agent === undefined || agent === null || typeof agent !== 'object') return false
    return Boolean(this.#sessionScopeFilter(agent))
  }

  setPtcScopeFilter(filter: PtcScopeFilter | null): void {
    if (filter !== null && typeof filter !== 'function') {
      throw new TypeError('betterAskUser.setPtcScopeFilter requires a function or null')
    }
    this.#ptcScopeFilter = filter
  }

  getPtcScopeFilter(): PtcScopeFilter | null {
    return this.#ptcScopeFilter
  }

  shouldExemptPtc(context?: PtcExemptionContext): boolean {
    if (this.#ptcScopeFilter === null) return true
    return Boolean(this.#ptcScopeFilter(context))
  }

  refreshAgents(): void {
    this.#notify()
  }

  requireVisualForPreset(presetId: string, options: VisualModeOptions = {}): () => void {
    if (typeof presetId !== 'string' || presetId.trim() === '') {
      throw new TypeError('betterAskUser.requireVisualForPreset requires a non-empty presetId')
    }
    const normalized = normalizeVisualModeValue({ required: true, ...options })
    if (normalized === undefined) return () => {}
    this.#presets.set(presetId, normalized)
    this.#notify()
    let active = true
    return () => {
      if (!active) return
      active = false
      if (this.#presets.get(presetId) === normalized) {
        this.#presets.delete(presetId)
        this.#notify()
      }
    }
  }

  requireVisualForAgent(agent: Agent, options: VisualModeOptions = {}): () => void {
    if (agent === null || typeof agent !== 'object') {
      throw new TypeError('betterAskUser.requireVisualForAgent requires a valid agent')
    }
    const normalized = normalizeVisualModeValue({ required: true, ...options })
    if (normalized === undefined) return () => {}
    this.#agents.set(agent, normalized)
    this.#notify()
    let active = true
    return () => {
      if (!active) return
      active = false
      if (this.#agents.get(agent) === normalized) {
        this.#agents.delete(agent)
        this.#notify()
      }
    }
  }

  requireVisualForScope(agentCtx: Context, options: VisualModeOptions = {}): () => void {
    return markScopeVisualRequired(agentCtx, options)
  }

  getVisualMode(agent: Agent | undefined): VisualModeOptions | undefined {
    if (agent === undefined || agent === null || typeof agent !== 'object') return undefined
    const direct = this.#agents.get(agent)
    if (direct !== undefined) return direct
    const scoped = readScopedMarker(this.#rootCtx, agent)
    if (scoped !== undefined) return scoped
    const presetId = readAgentPreset(agent)
    if (presetId !== undefined) return this.#presets.get(presetId)
    return undefined
  }

  isVisualRequired(agent: Agent | undefined): boolean {
    return this.getVisualMode(agent) !== undefined
  }

  resolveVisual(visualPath: string, options?: ResolveVisualOptions | string): Promise<ResolvedVisual> {
    const resolvedOptions: ResolveVisualOptions = typeof options === 'string'
      ? { cwd: options }
      : (options ?? {})
    return resolveVisualFile(visualPath, resolvedOptions)
  }

  dispose(): void {
    this.#stopGlobalListener()
    this.#presets.clear()
    this.#changeListeners.clear()
    this.#sessionScopeFilter = null
    this.#ptcScopeFilter = null
  }
}

/**
 * Official Cordis + TypertRemoteService powering `ctx.betterAskUser`.
 * Mounted via `ctx.plugin(BetterAskUserService)`.
 */
export class BetterAskUserService extends TypertRemoteService implements BetterAskUserServiceContract {
  private readonly registry: VisualModeRegistry

  constructor(ctx: Context) {
    super(ctx, 'betterAskUser', { namespace: 'betterAskUser' })
    this.registry = new VisualModeRegistry(ctx)
    ctx.effect(() => () => { this.registry.dispose() }, 'dsh-better-ask-user: service')
  }

  private emitScopeChanged(): void {
    const status = this.registry.getStatus()
    if (typeof this.ctx.emit === 'function') {
      this.ctx.emit('better-ask-user/scope-changed', status)
    }
  }

  onChange(listener: () => void): () => void {
    return this.registry.onChange(listener)
  }

  /** Read active visual-required preset ids and session/PTC scope filter status. */
  @Remote
  getStatus(): BetterAskUserStatus {
    return this.registry.getStatus()
  }

  setSessionScopeFilter(filter: SessionScopeFilter | null): void {
    this.registry.setSessionScopeFilter(filter)
    this.emitScopeChanged()
  }

  getSessionScopeFilter(): SessionScopeFilter | null {
    return this.registry.getSessionScopeFilter()
  }

  isAgentInScope(agent: Agent | undefined): boolean {
    return this.registry.isAgentInScope(agent)
  }

  setPtcScopeFilter(filter: PtcScopeFilter | null): void {
    this.registry.setPtcScopeFilter(filter)
    this.emitScopeChanged()
  }

  getPtcScopeFilter(): PtcScopeFilter | null {
    return this.registry.getPtcScopeFilter()
  }

  shouldExemptPtc(context?: PtcExemptionContext): boolean {
    return this.registry.shouldExemptPtc(context)
  }

  refreshAgents(): void {
    this.registry.refreshAgents()
    this.emitScopeChanged()
  }

  requireVisualForPreset(presetId: string, options: VisualModeOptions = {}): () => void {
    const dispose = this.registry.requireVisualForPreset(presetId, options)
    this.emitScopeChanged()
    let active = true
    return () => {
      if (!active) return
      active = false
      dispose()
      this.emitScopeChanged()
    }
  }

  requireVisualForAgent(agent: Agent, options: VisualModeOptions = {}): () => void {
    return this.registry.requireVisualForAgent(agent, options)
  }

  requireVisualForScope(agentCtx: Context, options: VisualModeOptions = {}): () => void {
    return this.registry.requireVisualForScope(agentCtx, options)
  }

  getVisualMode(agent: Agent | undefined): VisualModeOptions | undefined {
    return this.registry.getVisualMode(agent)
  }

  isVisualRequired(agent: Agent | undefined): boolean {
    return this.registry.isVisualRequired(agent)
  }

  /**
   * Resolve and safely read a local HTML prototype file using the plugin's security rules.
   * Owner-gated when invoked over Typert Remote; trusted in-process calls are always permitted.
   */
  @Remote
  resolveVisual(visualPath: string, options?: ResolveVisualOptions | string): Promise<ResolvedVisual> {
    const invocation = this.ctx.invocation
    if (invocation !== undefined && invocation.peer.principal.kind !== 'owner') {
      throw new RemoteError('better-ask-user/forbidden', 'Only the host owner may resolve visual files remotely', {})
    }
    return this.registry.resolveVisual(visualPath, options)
  }

  dispose(): void {
    this.registry.dispose()
  }
}

/**
 * Mark a single Agent Cordis scope (`agentCtx`) as visual-required without leaking to root.
 * Cleans up automatically when the scope disposes.
 */
export function markScopeVisualRequired(agentCtx: Context, options: VisualModeOptions = {}): () => void {
  if (agentCtx === null || typeof agentCtx !== 'object') {
    throw new TypeError('markScopeVisualRequired requires a Cordis Context')
  }
  const normalized = normalizeVisualModeValue({ required: true, ...options })
  if (normalized === undefined) return () => {}
  const store = getGlobalScopeStore()
  store.scopes.set(agentCtx, normalized)
  for (const listener of [...store.listeners]) listener()
  let active = true
  const release = () => {
    if (!active) return
    active = false
    if (store.scopes.get(agentCtx) === normalized) {
      store.scopes.delete(agentCtx)
      for (const listener of [...store.listeners]) listener()
    }
  }
  if (typeof agentCtx.effect === 'function') {
    agentCtx.effect(() => release, 'dsh-better-ask-user: visual mode scope')
  }
  return release
}

/**
 * Preset-scoped Cordis plugin: add `{ id: 'better-ask-user-visual-mode', name: 'dsh-better-ask-user/visual-mode' }`
 * inside an `@deepseek-ai/dsh-agent-preset` `config.plugins` list to require visual HTML prototypes
 * strictly inside sessions created from that preset.
 */
export const name = 'dsh-better-ask-user-visual-mode'

export function apply(ctx: Context, config: VisualModeOptions = {}): void {
  markScopeVisualRequired(ctx, config)
}

/** Named plugin object alias for programmatic `agentCtx.plugin(visualModePlugin)`. */
export const visualModePlugin = { name, apply }
