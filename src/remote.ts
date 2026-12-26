/** Client-mountable Typert Remote contract for dsh-better-ask-user. */
import { z } from 'zod'
import {
  createTypertRemoteInfo,
  type RemoteResult,
  type TypertRemoteInfo,
  type TypertRemoteMethod,
} from '@deepseek-ai/dsh-typert-protocol'
import type { BetterAskUserStatus, ResolvedVisual } from './types.js'

let statusSchemaValue: z.ZodType<BetterAskUserStatus> | undefined
export const createBetterAskUserStatusSchema = (): z.ZodType<BetterAskUserStatus> =>
  (statusSchemaValue ??= z.object({
    presets: z.array(z.string()).describe('Preset ids currently requiring visual HTML prototypes.'),
    hasSessionScopeFilter: z.boolean().describe('Whether a runtime session scope filter is currently active.'),
    hasPtcScopeFilter: z.boolean().describe('Whether a runtime PTC scope filter is currently active.'),
  }))

let resolvedVisualSchemaValue: z.ZodType<ResolvedVisual> | undefined
export const createResolvedVisualSchema = (): z.ZodType<ResolvedVisual> =>
  (resolvedVisualSchemaValue ??= z.object({
    path: z.string().describe('Original model-supplied visualPath string.'),
    resolvedPath: z.string().optional().describe('Canonical resolved absolute path on disk when admitted.'),
    html: z.string().optional().describe('Loaded UTF-8 HTML document content when readable and valid.'),
    error: z.string().optional().describe('Safe user-facing error message when the file could not be loaded or failed security checks.'),
  }))

let stringParamSchemaValue: z.ZodType<string> | undefined
const createStringParamSchema = (): z.ZodType<string> =>
  (stringParamSchemaValue ??= z.string())

const STATUS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    presets: {
      type: 'array',
      items: { type: 'string' },
      description: 'Preset ids currently requiring visual HTML prototypes.',
    },
    hasSessionScopeFilter: {
      type: 'boolean',
      description: 'Whether a runtime session scope filter is currently active.',
    },
    hasPtcScopeFilter: {
      type: 'boolean',
      description: 'Whether a runtime PTC scope filter is currently active.',
    },
  },
  required: ['presets', 'hasSessionScopeFilter', 'hasPtcScopeFilter'],
  additionalProperties: true,
} as const

const RESOLVED_VISUAL_JSON_SCHEMA = {
  type: 'object',
  properties: {
    path: {
      type: 'string',
      description: 'Original model-supplied visualPath string.',
    },
    resolvedPath: {
      type: 'string',
      description: 'Canonical resolved absolute path on disk when admitted.',
    },
    html: {
      type: 'string',
      description: 'Loaded UTF-8 HTML document content when readable and valid.',
    },
    error: {
      type: 'string',
      description: 'Safe user-facing error message when the file could not be loaded or failed security checks.',
    },
  },
  required: ['path'],
  additionalProperties: true,
} as const

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceBetterAskUser {
    getStatus: () => Promise<RemoteResult<BetterAskUserStatus>>
    resolveVisual: (visualPath: string, cwd?: string) => Promise<RemoteResult<ResolvedVisual>>
  }
  interface TypertRemoteMap {
    'betterAskUser/getStatus': () => Promise<RemoteResult<BetterAskUserStatus>>
    'betterAskUser/resolveVisual': (visualPath: string, cwd?: string) => Promise<RemoteResult<ResolvedVisual>>
  }
  interface TypertRemoteNamespaceMap {
    betterAskUser: TypertRemoteNamespaceBetterAskUser
  }
}

export type BetterAskUserRemoteMethods = {
  readonly 'betterAskUser/getStatus': TypertRemoteMethod<Record<string, never>, BetterAskUserStatus>
  readonly 'betterAskUser/resolveVisual': TypertRemoteMethod<
    { readonly visualPath: string; readonly cwd?: string },
    ResolvedVisual
  >
}

export const TYPERT_REMOTE: TypertRemoteInfo<BetterAskUserRemoteMethods> = createTypertRemoteInfo({
  package: 'dsh-better-ask-user',
  methods: {
    'betterAskUser/getStatus': {
      service: 'betterAskUser',
      description: 'Read active visual-required preset ids and session/PTC scope filter status.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: {
        mode: 'strict',
        typeSymbol: 'dsh-better-ask-user/types#BetterAskUserStatus',
        create: createBetterAskUserStatusSchema,
        description: 'Current betterAskUser runtime status snapshot.',
        jsonSchema: STATUS_JSON_SCHEMA,
      },
    },
    'betterAskUser/resolveVisual': {
      service: 'betterAskUser',
      description: 'Resolve and safely read a local HTML prototype file within allowed roots (owner-only when called remotely).',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'visualPath',
          description: 'Relative or absolute path to a local .html/.htm prototype file.',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'dsh-better-ask-user#betterAskUser/resolveVisual:visualPath',
            create: createStringParamSchema,
            jsonSchema: { type: 'string' },
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'dsh-better-ask-user#betterAskUser/resolveVisual:visualPath',
            create: createStringParamSchema,
            jsonSchema: { type: 'string' },
          },
        },
        {
          name: 'cwd',
          description: 'Optional session working directory used to resolve relative paths.',
          source: 'json',
          acceptsUndefined: true,
          codec: {
            mode: 'strict',
            typeSymbol: 'dsh-better-ask-user#betterAskUser/resolveVisual:cwd',
            create: createStringParamSchema,
            jsonSchema: { type: 'string' },
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'dsh-better-ask-user#betterAskUser/resolveVisual:cwd',
            create: createStringParamSchema,
            jsonSchema: { type: 'string' },
          },
        },
      ],
      result: {
        mode: 'strict',
        typeSymbol: 'dsh-better-ask-user/types#ResolvedVisual',
        create: createResolvedVisualSchema,
        description: 'Resolved visual HTML payload or safe error description.',
        jsonSchema: RESOLVED_VISUAL_JSON_SCHEMA,
      },
    },
  },
}, z) as TypertRemoteInfo<BetterAskUserRemoteMethods>

export default TYPERT_REMOTE
