/** ask_user_question scope shadow: official contract plus the plugin-managed wait and optional visual HTML prototypes. */
import { ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { TIMED_WAIT_PARAMETER } from '@deepseek-ai/dsh-user-questions'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JsonSchemaNode, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { AskUserQuestionAnswer, AskUserQuestionItem, AskUserQuestionOption, AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import type { AskConfig } from './config.js'
import { buildDefaultAnswer } from './default-answer.js'
import type { ModelQuestion } from './default-answer.js'
import {
  hasAnyVisualPath,
  isVisualLayout,
  resolveSessionCwd,
  resolveVisualFile,
  VISUAL_LAYOUTS,
  type ResolveVisualOptions,
} from './visual.js'
import {
  enhanceDescriptionForVisualMode,
  getScopedVisualMode,
  VISUAL_REQUIRED_ERROR_MESSAGE,
  type VisualModeReader,
} from './visual-mode.js'

/** Model-visible notice for the native pending result. */
export const PENDING_QUESTION_NOTICE = 'No answer batch arrived before the timeout. This is pending, not a skipped answer. Continue useful independent work. The user can still answer; their reply will be a user message identified as answer_to_pending_question with this callId and the original questions. Do not treat this as permission.'

/** Model-visible warning for a host auto-selected default batch. */
export const AUTO_SELECTED_WARNING = 'These answers were auto-selected by the host timeout behavior, not submitted by the user. Do not treat them as user confirmation.'

/** Optional extra controls for `createBetterAskTool`. */
export interface CreateBetterAskToolOptions {
  /** Agent this tool definition is being registered for (used to tailor description when visual mode is active). */
  agent?: Agent
  /** Live visual-mode registry reader. */
  visualMode?: VisualModeReader
  /** Optional overrides for visual file resolution (primarily for tests). */
  visualOptions?: Omit<ResolveVisualOptions, 'cwd'>
}

type BaseQuestionRequest = Pick<AskUserQuestionRequest, 'questions' | 'agent' | 'signal'>

type BetterTimedQuestionRequest = Parameters<Context['userQuestions']['askTimed']>[0] & {
  better?: {
    waitMs: number
    timeoutMode: AskConfig['timeoutBehavior']
    defaultAnswer?: AskUserQuestionAnswer & { autoSelected?: boolean; warning?: string }
  }
}

function questionRequest(questions: ModelQuestion[], exec: ToolRunContext): BaseQuestionRequest {
  return {
    questions: questions.map(question => ({
      id: question.id,
      question: question.question,
      ...(question.header !== undefined ? { header: question.header } : {}),
      ...(question.detail !== undefined ? { detail: question.detail } : {}),
      ...(question.options !== undefined ? {
        options: question.options.map(option => ({ ...option })),
      } : {}),
      ...(question.multi_select !== undefined ? { multiSelect: question.multi_select } : {}),
    })),
    ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
    signal: exec.signal,
  }
}

async function visualQuestionRequest(
  ctx: Context,
  questions: ModelQuestion[],
  exec: ToolRunContext,
  visualOptions?: Omit<ResolveVisualOptions, 'cwd'>,
): Promise<BaseQuestionRequest> {
  const cwd = resolveSessionCwd(ctx, exec.agent)
  const resolveOpts: ResolveVisualOptions = { ...visualOptions, cwd }

  const resolvedQuestions: AskUserQuestionItem[] = await Promise.all(
    questions.map(async (question): Promise<AskUserQuestionItem> => {
      const [questionVisual, resolvedOptions] = await Promise.all([
        typeof question.visualPath === 'string' && question.visualPath.trim() !== ''
          ? resolveVisualFile(question.visualPath, resolveOpts)
          : Promise.resolve(undefined),
        question.options === undefined
          ? Promise.resolve(undefined)
          : Promise.all(question.options.map(async (option): Promise<AskUserQuestionOption> => {
            const optionVisual = typeof option.visualPath === 'string' && option.visualPath.trim() !== ''
              ? await resolveVisualFile(option.visualPath, resolveOpts)
              : undefined
            return {
              label: option.label,
              ...(option.description !== undefined ? { description: option.description } : {}),
              ...(option.visualPath !== undefined ? { visualPath: option.visualPath } : {}),
              ...(optionVisual !== undefined ? { visual: optionVisual } : {}),
            }
          })),
      ])

      return {
        id: question.id,
        question: question.question,
        ...(question.header !== undefined ? { header: question.header } : {}),
        ...(question.detail !== undefined ? { detail: question.detail } : {}),
        ...(resolvedOptions !== undefined ? { options: resolvedOptions } : {}),
        ...(question.multi_select !== undefined ? { multiSelect: question.multi_select } : {}),
        ...(question.visualPath !== undefined ? { visualPath: question.visualPath } : {}),
        ...(isVisualLayout(question.visualLayout) ? { visualLayout: question.visualLayout } : {}),
        ...(questionVisual !== undefined ? { visual: questionVisual } : {}),
      }
    }),
  )

  return {
    questions: resolvedQuestions,
    ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
    signal: exec.signal,
  }
}

function validateQuestionIds(questions: ModelQuestion[]) {
  const ids = new Set()
  for (const question of questions) {
    if (ids.has(question.id)) throw new Error('question id ' + JSON.stringify(question.id) + ' must be unique within this call')
    ids.add(question.id)
  }
}

function answerResult(result: AskUserQuestionAnswer & { autoSelected?: boolean }) {
  return {
    answers: result.answers.map(answer => ({
      id: answer.id,
      selected: [...answer.selected],
      ...(answer.custom !== undefined ? { custom: answer.custom } : {}),
    })),
    ...(result.autoSelected === true ? { autoSelected: true, warning: AUTO_SELECTED_WARNING } : {}),
  }
}

/** Add detail, optional visual HTML prototype fields, and the next host marker used to replay pending questions. */
function parametersWithDetail(parameters: ToolDefinition['parameters']) {
  if (parameters === undefined) return parameters
  const next = structuredClone(parameters) as JsonSchemaNode & typeof parameters
  // DSH classifies logged ask calls by this schema key, not by askTimed usage.
  next.properties![TIMED_WAIT_PARAMETER] = {
    type: 'integer',
    description: 'Host continuation marker; omit. The plugin setting, not this argument, controls foreground wait duration.',
  }
  const properties = next?.properties?.questions?.items?.properties
  if (properties !== undefined) {
    if (properties.detail === undefined) {
      properties.detail = {
        type: 'string',
        description: 'Optional longer detail or context rendered as sanitized markdown below the question.',
      }
    }
    if (properties.visualPath === undefined) {
      properties.visualPath = {
        type: 'string',
        description: 'Optional path to a single local .html/.htm prototype file bound to the whole question (use only when one unified prototype needs internal switching; for comparing multiple designs, put visualPath on each option instead).',
      }
    }
    if (properties.visualLayout === undefined) {
      properties.visualLayout = {
        type: 'string',
        enum: [...VISUAL_LAYOUTS],
        description: 'Optional layout for visual HTML prototypes: "tabs" (default for option-bound prototypes; options act directly as first-level tabs), "split" (default for a single question-level prototype + options), or "grid".',
      }
    }
    if (properties.allowTextOnly === undefined) {
      properties.allowTextOnly = {
        type: 'boolean',
        description: 'Only relevant when visual Q&A mode is enforced on the session: set true to explicitly allow a text-only question without visualPath.',
      }
    }
    const optionProperties = properties.options?.items?.properties
    if (optionProperties !== undefined && optionProperties.visualPath === undefined) {
      optionProperties.visualPath = {
        type: 'string',
        description: 'Optional path to a local .html/.htm prototype file bound 1-to-1 to this option (rendered under this option tab; do NOT put competing option switchers inside the HTML).',
      }
    }
  }
  return next
}

/** Allow the additive auto-selected warning fields on the normal answer branch. */
function extendAutoSelectedSchema(schema: JsonSchemaNode) {
  const branches = Array.isArray(schema?.oneOf) ? schema.oneOf : [schema]
  for (const branch of branches) {
    const properties = branch?.properties
    if (properties?.answers === undefined) continue
    if (properties.autoSelected === undefined) {
      properties.autoSelected = {
        type: 'boolean',
        description: 'True when the host auto-selected the default batch after the timeout; not a user answer.',
      }
    }
    if (properties.warning === undefined) {
      properties.warning = { type: 'string', description: 'Model-visible warning for an auto-selected batch.' }
    }
  }
  return schema
}

/** The timed path can return the official pending shape; keep it valid. */
function outputWithPending(base: ToolDefinition) {
  const output = { ...base.output }
  const schema = extendAutoSelectedSchema(structuredClone(base.output.schema))
  if (Array.isArray(schema?.oneOf) && schema.oneOf.some(branch => branch?.properties?.pending !== undefined)) {
    output.schema = schema
    return output
  }
  output.schema = {
    oneOf: [
      schema,
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          pending: { type: 'boolean' },
          callId: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['pending', 'callId', 'message'],
      },
    ],
  }
  return output
}

/**
 * Build the ask_user_question shadow from the currently registered base tool.
 * @param ctx - root host context with userQuestions and optional goals.
 * @param base - existing official ask_user_question definition.
 * @param readConfig - live config reader.
 * @param options - optional per-agent visual mode reader and file resolution options.
 * @returns a ToolDefinition with the official contract and the plugin wait.
 */
export function createBetterAskTool(
  ctx: Context,
  base: ToolDefinition,
  readConfig: () => AskConfig,
  options?: CreateBetterAskToolOptions,
): ToolDefinition {
  const output = outputWithPending(base)
  const parameters = parametersWithDetail(base.parameters)
  const initialVisualMode = options?.visualMode?.getVisualMode(options.agent)
    ?? getScopedVisualMode(ctx, options?.agent)
  const description = initialVisualMode === undefined
    ? base.description
    : enhanceDescriptionForVisualMode(base.description, initialVisualMode)

  const execute = async (input: unknown, exec: ToolRunContext) => {
    const violations = validateJsonSchemaValue(parameters, input, '')
    if (violations.length > 0) throw new ToolArgsError(violations)
    // The official input schema has validated this model-facing question shape.
    const args = input as { questions: ModelQuestion[] }
    validateQuestionIds(args.questions)

    const targetAgent = exec.agent ?? options?.agent
    const visualMode = options?.visualMode?.getVisualMode(targetAgent)
      ?? getScopedVisualMode(ctx, targetAgent)
    const hasVisual = hasAnyVisualPath(args.questions)
    if (visualMode !== undefined && !hasVisual && !args.questions.every(question => question.allowTextOnly === true)) {
      throw new Error(VISUAL_REQUIRED_ERROR_MESSAGE)
    }

    const userQuestions = ctx.get('userQuestions')
    if (userQuestions === undefined) throw new Error('ask_user_question requires the userQuestions service')

    const config = readConfig()
    const goal = exec.agent === undefined ? undefined : ctx.get('goals')?.get?.(exec.agent)
    const goalActive = goal?.phase === 'active' && goal.activation === 'armed'
    const mode = goalActive ? config.goalTimeoutBehavior : config.timeoutBehavior
    const seconds = config.questionTimeoutSeconds
    const questions = hasVisual
      ? await visualQuestionRequest(ctx, args.questions, exec, options?.visualOptions)
      : questionRequest(args.questions, exec)
    const defaultAnswer = mode === 'default' && seconds !== -1 && !hasVisual
      ? answerResult(buildDefaultAnswer(args.questions))
      : undefined

    // Visual prototype review always runs blocking so the HTML payload is never
    // dropped by a post-timeout continued projection while the user inspects prototypes.
    if (seconds === -1 || hasVisual) {
      const result = await userQuestions.ask({ ...questions, wait: { callId: exec.callId } })
      return answerResult(result)
    }
    if (exec.agent === undefined) throw new Error('timed questions require a live agent')

    const waitMs = seconds * 1000
    const request: BetterTimedQuestionRequest = {
      ...questions,
      agent: exec.agent,
      better: {
        waitMs,
        timeoutMode: mode,
        ...(defaultAnswer !== undefined ? { defaultAnswer } : {}),
      },
    }
    const result = await userQuestions.askTimed(request, exec.callId, waitMs)
    if ('pending' in result) {
      if (mode === 'default' && defaultAnswer !== undefined) return answerResult(defaultAnswer)
      return { ...result, message: PENDING_QUESTION_NOTICE }
    }
    return answerResult(result)
  }

  return { ...base, description, parameters, output, execute }
}