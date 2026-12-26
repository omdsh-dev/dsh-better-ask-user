/** dsh-better-ask-user host row: ask_user_question shadow, settings, visual Q&A mode, PTC exemption, Typert service. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolRegistryUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolsService } from '@deepseek-ai/dsh-tools'
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry/types'
import { Config, readConfig as snapshotConfig } from './config.js'
import { createBetterAskTool } from './ask-tool.js'
import { officialAskBase } from './official-ask.js'
import { mountPtcExemption } from './ptc.js'
import { mountLegacyMigration, mountSettings } from './settings.js'
import { TYPERT } from './typert.js'
import { mountVisualHttpRoute, resolveVisualFile, MAX_VISUAL_HTML_BYTES, VISUAL_HTTP_ROUTE } from './visual.js'
import {
  BetterAskUserService,
  VisualModeRegistry,
  visualModePlugin,
  markScopeVisualRequired,
  VISUAL_MODE_DESCRIPTION_APPEND,
  VISUAL_REQUIRED_ERROR_MESSAGE,
  type BetterAskUserServiceContract,
} from './visual-mode.js'

export {
  BetterAskUserService,
  Config,
  VisualModeRegistry,
  visualModePlugin,
  markScopeVisualRequired,
  resolveVisualFile,
  MAX_VISUAL_HTML_BYTES,
  VISUAL_HTTP_ROUTE,
  VISUAL_MODE_DESCRIPTION_APPEND,
  VISUAL_REQUIRED_ERROR_MESSAGE,
}
export type { BetterAskUserStatus } from './types.js'
export type { ResolvedVisual, ResolveVisualOptions, VisualLayout } from './visual.js'
export type {
  BetterAskUserServiceContract,
  PtcExemptionContext,
  PtcScopeFilter,
  SessionScopeFilter,
  VisualModeOptions,
} from './visual-mode.js'

export const name = 'dsh-better-ask-user'
export const inject = ['agents', 'tools', 'userQuestions']

interface AgentState {
  agent: Agent
  actor: Context
  base: ToolDefinition | undefined
  visualSignature: string | undefined
  askDispose: (() => void) | undefined
}

interface LoaderEntryLike {
  options?: { name?: unknown; disabled?: unknown }
  disabled?: unknown
}

interface LoaderServiceLike {
  entries?(): Iterable<LoaderEntryLike>
}

interface TypertRegisterLike {
  getPackage?(packageName: string, face?: 'host' | 'client'): unknown
  register?(contribution: TypertContribution): unknown
}

function isManagedByTypertLoader(ctx: Context): boolean {
  const loader = (ctx as { get?: (key: string) => unknown }).get?.('loader') as LoaderServiceLike | undefined
  if (typeof loader?.entries !== 'function') return false
  try {
    for (const entry of loader.entries()) {
      const entryName = entry?.options?.name
      const disabled = entry?.disabled === true || entry?.options?.disabled === true
      if (entryName === '@deepseek-ai/dsh-typert-loader' && !disabled) {
        return true
      }
    }
  } catch {
    return false
  }
  return false
}

function visualModeSignature(registry: BetterAskUserServiceContract, agent: Agent): string | undefined {
  const mode = registry.getVisualMode(agent)
  if (mode === undefined) return undefined
  return JSON.stringify(mode)
}

function mountTypertContribution(ctx: Context): void {
  if (!Context.is(ctx) || typeof ctx.inject !== 'function') return
  ctx.inject(['typert' as never], (inner) => {
    if (isManagedByTypertLoader(inner)) return
    const typert = (inner as { get?: (key: string) => unknown }).get?.('typert') as TypertRegisterLike | undefined
    if (typeof typert?.register !== 'function') return
    if (typert.getPackage?.(TYPERT.package, 'host') !== undefined) return
    typert.register(TYPERT)
  })
}

export function apply(ctx: Context, config: unknown = {}) {
  const readConfig = () => snapshotConfig(config)
  mountSettings(ctx)
  mountLegacyMigration(ctx)
  mountVisualHttpRoute(ctx)
  mountTypertContribution(ctx)

  let visualMode: BetterAskUserServiceContract
  let disposeFallbackService: (() => void) | undefined
  if (Context.is(ctx)) {
    visualMode = new BetterAskUserService(ctx)
  } else {
    const rawCtx = ctx as unknown as {
      reflect?: { provide?: (name: string, value: unknown) => () => void }
    }
    const standalone = new VisualModeRegistry(ctx)
    visualMode = standalone
    const disposeService = typeof rawCtx.reflect?.provide === 'function'
      ? rawCtx.reflect.provide('betterAskUser', standalone)
      : undefined
    disposeFallbackService = () => {
      disposeService?.()
      standalone.dispose()
    }
  }

  mountPtcExemption(ctx, ptcCtx => visualMode.shouldExemptPtc(ptcCtx))

  const states = new Map<Agent, AgentState>()

  /**
   * Read the official definition the composition offers.
   *
   * A native root resolves the scope's registrations, so the ask row is the
   * base. A PTC root only answers its program entry: the ask row is bound in
   * programs but invisible to `get()`, so the vendored contract stands in.
   * Registering the shadow in the Agent scope then shadows that binding.
   */
  function resolveBase(tools: ToolsService, agent: Agent): ToolDefinition | undefined {
    const read = (toolName: string): ToolDefinition | undefined => {
      try {
        return tools.get(toolName, agent)
      } catch (error) {
        // No selected root (or one still loading) offers nothing to shadow.
        if (error instanceof ToolRegistryUnavailableError) return undefined
        throw error
      }
    }
    const base = read('ask_user_question')
    if (base !== undefined) return base
    return read('run_code') === undefined ? undefined : officialAskBase()
  }

  function register(state: AgentState) {
    const tools = state.actor.get('tools')!
    const base = state.base ?? resolveBase(tools, state.agent)
    if (base === undefined) return
    state.base = base
    state.visualSignature = visualModeSignature(visualMode, state.agent)
    state.askDispose?.()
    state.askDispose = tools.register(createBetterAskTool(ctx, base, readConfig, {
      agent: state.agent,
      visualMode,
    }))
  }

  function syncAgent(state: AgentState) {
    if (!visualMode.isAgentInScope(state.agent)) {
      cleanup(state)
      return
    }
    const nextSignature = visualModeSignature(visualMode, state.agent)
    if (state.askDispose === undefined || nextSignature !== state.visualSignature) {
      register(state)
    }
  }

  function refreshRegistrations() {
    for (const state of states.values()) {
      syncAgent(state)
    }
  }

  const stopVisualWatch = visualMode.onChange(refreshRegistrations)

  function setup(agent: Agent) {
    if (states.has(agent)) return states.get(agent)
    const state: AgentState = {
      agent,
      actor: agent.ctx,
      base: undefined,
      visualSignature: undefined,
      askDispose: undefined,
    }
    states.set(agent, state)
    syncAgent(state)
    return state
  }

  function cleanup(state: AgentState) {
    state.askDispose?.()
    state.askDispose = undefined
    state.visualSignature = undefined
  }

  ctx.on('agent/created', ({ agent }): undefined => { setup(agent) })
  ctx.on('agent/disposed', ({ agent }) => {
    const state = states.get(agent)
    if (state !== undefined) cleanup(state)
    states.delete(agent)
  })
  for (const agent of ctx.agents.list()) setup(agent)
  ctx.effect(() => () => {
    stopVisualWatch()
    disposeFallbackService?.()
    for (const state of states.values()) cleanup(state)
    states.clear()
  }, 'better-ask-user: per-agent controls')
}
