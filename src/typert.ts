/** Host Typert contribution for dsh-better-ask-user. */
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry/types'
import {
  createBetterAskUserStatusSchema,
  createResolvedVisualSchema,
  TYPERT_REMOTE,
} from './remote.js'

export const TYPERT: TypertContribution = {
  package: 'dsh-better-ask-user',
  face: 'host',
  schemas: [
    {
      name: 'BetterAskUserStatus',
      create: createBetterAskUserStatusSchema,
    },
    {
      name: 'ResolvedVisual',
      create: createResolvedVisualSchema,
    },
  ],
  get invocations() {
    return TYPERT_REMOTE.descriptors
  },
  model: {
    services: [
      {
        key: 'betterAskUser',
        exportName: 'BetterAskUserService',
        description: 'Host service controlling visual Q&A presets, dynamic session/PTC scope filters, and safe local HTML visual resolution.',
        summary: 'Host service controlling visual Q&A presets, dynamic session/PTC scope filters, and safe local HTML visual resolution.',
        tags: [],
        members: [
          {
            kind: 'method',
            name: 'getStatus',
            signature: '@Remote getStatus(): BetterAskUserStatus',
            summary: 'Read active visual-required preset ids and session/PTC scope filter status.',
          },
          {
            kind: 'method',
            name: 'resolveVisual',
            signature: '@Remote resolveVisual(visualPath: string, options?: ResolveVisualOptions | string): Promise<ResolvedVisual>',
            summary: 'Resolve and safely read a local HTML prototype file using the plugin security rules.',
          },
          {
            kind: 'method',
            name: 'requireVisualForPreset',
            signature: 'requireVisualForPreset(presetId: string, options?: VisualModeOptions): () => void',
            summary: 'Require visual HTML prototype files for sessions matching presetId.',
          },
          {
            kind: 'method',
            name: 'setSessionScopeFilter',
            signature: 'setSessionScopeFilter(filter: SessionScopeFilter | null): void',
            summary: 'Set a dynamic runtime filter controlling which Agents receive the ask_user_question shadow tool.',
          },
          {
            kind: 'method',
            name: 'setPtcScopeFilter',
            signature: 'setPtcScopeFilter(filter: PtcScopeFilter | null): void',
            summary: 'Set an optional dynamic predicate gating ask_user_question PTC deadline exemption.',
          },
          {
            kind: 'method',
            name: 'refreshAgents',
            signature: 'refreshAgents(): void',
            summary: 'Force immediate re-evaluation of scope and visual registrations for all live Agents.',
          },
        ],
        types: [
          {
            name: 'BetterAskUserStatus',
            declaration: 'interface BetterAskUserStatus { readonly presets: readonly string[]; readonly hasSessionScopeFilter: boolean; readonly hasPtcScopeFilter: boolean }',
          },
          {
            name: 'ResolvedVisual',
            declaration: 'interface ResolvedVisual { path: string; resolvedPath?: string; html?: string; error?: string }',
          },
        ],
      },
    ],
    events: [
      {
        name: 'better-ask-user/scope-changed',
        mode: 'emit',
        signature: '(status: BetterAskUserStatus) => void',
        description: 'Emitted whenever betterAskUser visual presets or session/PTC scope filters change.',
        summary: 'Emitted whenever betterAskUser visual presets or session/PTC scope filters change.',
        tags: [],
      },
    ],
    objects: [],
  },
}

export default TYPERT
