/** Host-side local HTML visual prototype resolution, security checks, and authenticated read route. */
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

/** Supported visual presentation layouts. */
export type VisualLayout = 'grid' | 'split' | 'tabs'

/** Maximum allowed visual HTML prototype size in bytes (256 KiB). */
export const MAX_VISUAL_HTML_BYTES = 256 * 1024

/** Allowed file extensions for local HTML prototypes. */
export const ALLOWED_VISUAL_EXTENSIONS: ReadonlySet<string> = new Set(['.html', '.htm'])

/** Allowed layout values for schema validation and normalization. */
export const VISUAL_LAYOUTS = ['grid', 'split', 'tabs'] as const

/** Resolved visual HTML payload forwarded from Host to Client. */
export interface ResolvedVisual {
  /** Original model-supplied visualPath string. */
  path: string
  /** Canonical resolved absolute path on disk when admitted. */
  resolvedPath?: string
  /** Loaded UTF-8 HTML document content when readable and valid. */
  html?: string
  /** Safe user-facing error message when the file could not be loaded or failed security checks. */
  error?: string
}

/** Options controlling local HTML file resolution and root containment. */
export interface ResolveVisualOptions {
  /** Active session working directory (relative paths resolve against this). */
  cwd?: string
  /** Override for `~/.dsh/app-center` (primarily for deterministic testing). */
  appCenterRoot?: string
  /** Maximum file size in bytes; defaults to {@link MAX_VISUAL_HTML_BYTES}. */
  maxBytes?: number
  /** Override for home directory when expanding `~/`. */
  homeDir?: string
}

/** Default App Center directory admitted alongside the active session cwd. */
export function defaultAppCenterRoot(home = homedir()): string {
  return join(home, '.dsh', 'app-center')
}

/** Type guard for valid visualLayout values. */
export function isVisualLayout(value: unknown): value is VisualLayout {
  return value === 'grid' || value === 'split' || value === 'tabs'
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** Whether a single question or any of its options carries a visualPath. */
export function hasQuestionVisualPath(question: {
  visualPath?: unknown
  options?: ReadonlyArray<{ visualPath?: unknown }>
}): boolean {
  if (nonEmptyString(question.visualPath)) return true
  if (Array.isArray(question.options)) {
    for (const option of question.options) {
      if (nonEmptyString(option?.visualPath)) return true
    }
  }
  return false
}

/** Whether any question in a batch carries a visualPath (on question or option). */
export function hasAnyVisualPath(questions: ReadonlyArray<{
  visualPath?: unknown
  options?: ReadonlyArray<{ visualPath?: unknown }>
}>): boolean {
  return questions.some(question => hasQuestionVisualPath(question))
}

function isWithinRoot(candidate: string, root: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function canonicalizeRoot(root: string): Promise<string[]> {
  const resolved = resolve(root)
  try {
    const real = await realpath(resolved)
    return real === resolved ? [resolved] : [resolved, real]
  } catch {
    return [resolved]
  }
}

async function collectAllowedRoots(options: ResolveVisualOptions): Promise<string[]> {
  const roots: string[] = []
  if (nonEmptyString(options.cwd)) {
    roots.push(...await canonicalizeRoot(options.cwd))
  }
  const appCenter = options.appCenterRoot ?? defaultAppCenterRoot(options.homeDir)
  if (nonEmptyString(appCenter)) {
    roots.push(...await canonicalizeRoot(appCenter))
  }
  return [...new Set(roots)]
}

function expandTilde(input: string, home: string): string {
  if (input === '~') return home
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return join(home, input.slice(2))
  }
  return input
}

/**
 * Resolve the current working directory for an Agent's Session.
 * Prefers the live `workingDirectory` service and falls back to `session.header.cwd`.
 */
export function resolveSessionCwd(ctx: Context | undefined, agent: Agent | undefined): string | undefined {
  const session = (agent as { session?: { header?: { cwd?: unknown } } } | undefined)?.session
  if (session !== undefined) {
    const wd = (ctx as { get?: (name: string) => unknown } | undefined)?.get?.('workingDirectory') as
      { get?: (session: unknown) => unknown } | undefined
    const liveCwd = typeof wd?.get === 'function' ? wd.get(session) : undefined
    if (nonEmptyString(liveCwd)) return liveCwd
    if (nonEmptyString(session.header?.cwd)) return session.header.cwd
  }
  const agentCwd = (agent as { cwd?: unknown } | undefined)?.cwd
  if (nonEmptyString(agentCwd)) return agentCwd
  return undefined
}

/**
 * Safely resolve and read a local `.html` / `.htm` prototype file.
 *
 * Security invariants:
 * - Only `.html` and `.htm` extensions are admitted (both before and after symlink resolution).
 * - Path traversal and symlinks escaping both `cwd` and `~/.dsh/app-center/` are rejected.
 * - Non-regular files and files larger than `maxBytes` (default 256 KB) are rejected.
 * - Never throws on user/model file errors: returns `{ path, error }` so the UI can show a fallback badge.
 */
export async function resolveVisualFile(
  rawPath: string,
  options: ResolveVisualOptions = {},
): Promise<ResolvedVisual> {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (trimmed.length === 0) {
    return { path: String(rawPath ?? ''), error: 'visualPath must be a non-empty file path' }
  }
  if (trimmed.includes('\0')) {
    return { path: rawPath, error: 'visualPath contains invalid null byte' }
  }

  const home = options.homeDir ?? homedir()
  const expanded = expandTilde(trimmed, home)
  const maxBytes = options.maxBytes ?? MAX_VISUAL_HTML_BYTES

  let candidate: string
  if (isAbsolute(expanded)) {
    candidate = resolve(expanded)
  } else {
    if (!nonEmptyString(options.cwd)) {
      return {
        path: rawPath,
        error: 'Cannot resolve relative visualPath without a session working directory',
      }
    }
    candidate = resolve(options.cwd, expanded)
  }

  const candidateExt = extname(candidate).toLowerCase()
  if (!ALLOWED_VISUAL_EXTENSIONS.has(candidateExt)) {
    return {
      path: rawPath,
      error: 'Only .html and .htm files are allowed for visualPath',
    }
  }

  const allowedRoots = await collectAllowedRoots(options)
  if (!allowedRoots.some(root => isWithinRoot(candidate, root))) {
    return {
      path: rawPath,
      error: 'visualPath must stay within the session working directory or ~/.dsh/app-center/',
    }
  }

  try {
    // Verify existence before resolving symlinks so missing files report clearly.
    await lstat(candidate)
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code === 'ENOENT') {
      return { path: rawPath, resolvedPath: candidate, error: 'Visual HTML file not found' }
    }
    return {
      path: rawPath,
      resolvedPath: candidate,
      error: `Failed to access visual HTML file: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  let realPath: string
  try {
    realPath = await realpath(candidate)
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code === 'ENOENT') {
      return { path: rawPath, resolvedPath: candidate, error: 'Visual HTML file not found' }
    }
    return {
      path: rawPath,
      resolvedPath: candidate,
      error: `Failed to resolve visual HTML path: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const realExt = extname(realPath).toLowerCase()
  if (!ALLOWED_VISUAL_EXTENSIONS.has(realExt)) {
    return {
      path: rawPath,
      error: 'Only .html and .htm files are allowed for visualPath',
    }
  }

  if (!allowedRoots.some(root => isWithinRoot(realPath, root))) {
    return {
      path: rawPath,
      error: 'visualPath target escapes allowed directories',
    }
  }

  let fileStat
  try {
    fileStat = await stat(realPath)
  } catch (error) {
    return {
      path: rawPath,
      resolvedPath: realPath,
      error: `Failed to stat visual HTML file: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (!fileStat.isFile()) {
    return { path: rawPath, resolvedPath: realPath, error: 'visualPath must point to a regular file' }
  }

  if (fileStat.size > maxBytes) {
    return {
      path: rawPath,
      resolvedPath: realPath,
      error: `Visual HTML file exceeds the ${Math.round(maxBytes / 1024)} KB size limit (${fileStat.size} bytes)`,
    }
  }

  try {
    const html = await readFile(realPath, 'utf8')
    const byteLength = Buffer.byteLength(html, 'utf8')
    if (byteLength > maxBytes) {
      return {
        path: rawPath,
        resolvedPath: realPath,
        error: `Visual HTML file exceeds the ${Math.round(maxBytes / 1024)} KB size limit (${byteLength} bytes)`,
      }
    }
    return { path: rawPath, resolvedPath: realPath, html }
  } catch (error) {
    return {
      path: rawPath,
      resolvedPath: realPath,
      error: `Failed to read visual HTML file: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/** Route path for authenticated client-side history review fallback reads. */
export const VISUAL_HTTP_ROUTE = '/api/better-ask-user/visual'

async function lookupSessionCwdById(ctx: Context, sessionId: string): Promise<string | undefined> {
  const agents = ctx.get('agents') as { list?: () => Iterable<Agent> } | undefined
  if (typeof agents?.list === 'function') {
    for (const agent of agents.list()) {
      if (String(agent.id) === sessionId) {
        const cwd = resolveSessionCwd(ctx, agent)
        if (cwd !== undefined) return cwd
      }
    }
  }
  const persistence = (ctx as { get?: (name: string) => unknown }).get?.('sessionPersistence') as
    { stat?: (id: string) => Promise<{ header?: { cwd?: unknown } } | undefined> } | undefined
  if (typeof persistence?.stat === 'function') {
    try {
      const info = await persistence.stat(sessionId)
      if (nonEmptyString(info?.header?.cwd)) return info.header.cwd
    } catch {
      // Fall back to app-center root only when persistence metadata is unavailable.
    }
  }
  return undefined
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

interface ConnectionFetchRoute {
  path: string
  methods: readonly string[]
  requestBody: 'buffered'
  fetch: (request: Request) => Promise<Response>
}

interface ConnectionServiceLike {
  fetch?: {
    register?: (route: ConnectionFetchRoute) => () => void
  }
}

/**
 * Mount the authenticated Host HTTP route `GET /api/better-ask-user/visual`
 * used by the client as a cold-cache fallback when reviewing historical visual asks.
 *
 * Uses optional `ctx.inject(['connection'], ...)` on real Cordis contexts so the plugin
 * never reads `ctx.connection` without inject and still attaches if `connection` loads later.
 */
export function mountVisualHttpRoute(ctx: Context): void {
  const registerWithConnection = (target: Context, connection: ConnectionServiceLike | undefined): void => {
    const fetchRegistry = connection?.fetch
    if (typeof fetchRegistry?.register !== 'function') return
    const dispose = fetchRegistry.register({
      path: VISUAL_HTTP_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        let url: URL
        try {
          url = new URL(request.url, 'http://127.0.0.1')
        } catch {
          return jsonResponse({ path: '', error: 'Invalid request URL' }, 400)
        }
        const rawPath = url.searchParams.get('path') ?? ''
        const sessionId = url.searchParams.get('sessionId') ?? ''
        if (!nonEmptyString(rawPath)) {
          return jsonResponse({ path: rawPath, error: 'Missing required path query parameter' }, 400)
        }
        const cwd = nonEmptyString(sessionId) ? await lookupSessionCwdById(ctx, sessionId) : undefined
        const resolved = await resolveVisualFile(rawPath, { cwd })
        return jsonResponse(resolved, 200)
      },
    })
    if (typeof target.effect === 'function') {
      target.effect(() => dispose, 'better-ask-user: /api/better-ask-user/visual')
    }
  }

  // Real Cordis contexts always expose `ctx.reflect` and `ctx.inject`: use optional
  // `ctx.inject(['connection'], ...)` so we never read `ctx.connection` without inject.
  if (typeof ctx.inject === 'function' && typeof (ctx as { reflect?: unknown }).reflect === 'object') {
    ctx.inject(['connection'], (inner) => {
      const connection = typeof inner.get === 'function'
        ? inner.get('connection') as ConnectionServiceLike | undefined
        : (inner as { connection?: ConnectionServiceLike }).connection
      registerWithConnection(inner, connection)
    })
    return
  }

  // Minimal non-Cordis test doubles without `ctx.reflect`: read strictly via `ctx.get`.
  const direct = typeof ctx.get === 'function'
    ? ctx.get('connection') as ConnectionServiceLike | undefined
    : undefined
  if (direct !== undefined) {
    registerWithConnection(ctx, direct)
  }
}
