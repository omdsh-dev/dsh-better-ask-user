/** Register ask_user_question with the shared PTC deadline exemption service. */
import type { Context } from '@deepseek-ai/cordis'
import type { PtcScopeFilter } from './visual-mode.js'

export function mountPtcExemption(ctx: Context, shouldExempt?: PtcScopeFilter) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['betterPtc'], (runtime) => {
    if (runtime?.betterPtc === undefined) return
    const dispose = shouldExempt === undefined
      ? runtime.betterPtc.register('ask_user_question')
      : runtime.betterPtc.register('ask_user_question', { shouldExempt })
    if (typeof runtime.effect === 'function') {
      runtime.effect(() => dispose, 'better-ask-user: PTC deadline exemption')
    }
  })
}
