/**
 * One unpublished live Session for host integration tests.
 *
 * DSH 0.3.0 moved the concrete Session out of `@deepseek-ai/dsh-session` (the
 * package now exports only the interface) and bound every Session to the
 * `sessionData` service that created it. This fixture mounts the smallest
 * in-memory provider the tests need and constructs a detached Session over it,
 * mirroring the host testkit without depending on a second copy of Cordis.
 */

/** Mount an in-memory `sessionData` provider on the host Context once. */
async function memoryProvider(ctx, load) {
  const existing = ctx.get('sessionData')
  if (existing !== undefined) return existing
  const { SessionDataService, ArraySessionData } = await load('@deepseek-ai/dsh-session-data')
  const { checkSessionLog } = await load('@deepseek-ai/dsh-session')
  class MemorySessionDataService extends SessionDataService {
    createData(header, options) {
      return Promise.resolve().then(() => {
        const log = checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot')
        return new ArraySessionData(log, this)
      })
    }

    open(id) {
      return Promise.resolve().then(() => {
        throw new Error(`no stored session ${id}`)
      })
    }
  }
  return new MemorySessionDataService(ctx)
}

/**
 * Create one empty, unpublished Session carrying the given id.
 * @param ctx - host Context the tests already mounted their plugins on.
 * @param load - host module loader used by the test file.
 * @param id - Session identity.
 * @returns the detached Session instance.
 */
export async function unpublishedSession(ctx, load, id) {
  const { buildSessionHeader } = await load('@deepseek-ai/dsh-session')
  const { Session } = await load('@deepseek-ai/dsh-session-store')
  const provider = await memoryProvider(ctx, load)
  const data = await provider.create(buildSessionHeader(id))
  return Session.fromData(data, { mode: 'create' })
}
