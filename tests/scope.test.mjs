/** Host runtime dynamic scope filtering tests for dsh-better-ask-user. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../lib/index.js'

const baseTool = {
  name: 'ask_user_question',
  description: 'Base official description.',
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            question: { type: 'string' },
          },
          required: ['id', 'question'],
        },
      },
    },
    required: ['questions'],
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: { answers: { type: 'array' } },
      required: ['answers'],
    },
    render: () => [{ type: 'text', text: 'base' }],
  },
  async execute() { return { answers: [] } },
}

test('setSessionScopeFilter hot-switches shadowing on existing and newly created agents without restart', async (t) => {
  const root = new Context()
  t.after(() => root.fiber.dispose())

  const registeredByAgent = new Map()
  const makeAgent = (id, agentPreset) => {
    const scope = root.isolate(['tools'])
    const agentTools = {
      get: (name) => name === 'ask_user_question' ? baseTool : undefined,
      register: (def) => {
        registeredByAgent.set(id, def)
        return () => {
          if (registeredByAgent.get(id) === def) registeredByAgent.delete(id)
        }
      },
    }
    scope.reflect.provide('tools', agentTools)
    return {
      id,
      session: { id, header: { agentPreset } },
      ctx: scope,
    }
  }

  const normalAgent = makeAgent('general-1', 'ptc')
  const appCenterAgent = makeAgent('app-center-1', 'app-center-ordinary')
  const agentList = [normalAgent, appCenterAgent]

  root.reflect.provide('agents', { list: () => agentList })
  root.reflect.provide('tools', { get: () => baseTool, register: () => () => {} })
  root.reflect.provide('userQuestions', {
    ask: async () => ({ answers: [] }),
    askTimed: async () => ({ answers: [] }),
  })

  apply(root, { questionTimeoutSeconds: 30, timeoutBehavior: 'native', goalTimeoutBehavior: 'native' })

  const service = root.get('betterAskUser')
  assert.ok(service)
  assert.equal(service.getSessionScopeFilter(), null)
  assert.equal(service.isAgentInScope(normalAgent), true)
  assert.equal(service.isAgentInScope(appCenterAgent), true)
  assert.equal(registeredByAgent.has('general-1'), true, 'default all scope shadows general agent')
  assert.equal(registeredByAgent.has('app-center-1'), true, 'default all scope shadows app-center agent')

  // Restrict to app-center presets only -> immediately removes shadow from general-1!
  service.setSessionScopeFilter(agent => {
    const preset = agent?.session?.header?.agentPreset
    return preset === 'app-center-ordinary' || preset === 'app-center-professional'
  })
  assert.equal(service.isAgentInScope(normalAgent), false)
  assert.equal(service.isAgentInScope(appCenterAgent), true)
  assert.equal(registeredByAgent.has('general-1'), false, 'general agent shadow must be disposed immediately')
  assert.equal(registeredByAgent.has('app-center-1'), true, 'app-center agent shadow must remain active')

  // Newly created general agent while scoped -> must NOT be shadowed
  const lateNormal = makeAgent('general-2', 'ptc')
  agentList.push(lateNormal)
  root.emit('agent/created', { agent: lateNormal })
  assert.equal(registeredByAgent.has('general-2'), false)

  // Newly created app-center agent while scoped -> IS shadowed
  const lateAppCenter = makeAgent('app-center-2', 'app-center-professional')
  agentList.push(lateAppCenter)
  root.emit('agent/created', { agent: lateAppCenter })
  assert.equal(registeredByAgent.has('app-center-2'), true)

  // Hot-switch back to global 'all' (null) -> previously excluded agents are immediately shadowed!
  service.setSessionScopeFilter(null)
  assert.equal(registeredByAgent.has('general-1'), true)
  assert.equal(registeredByAgent.has('general-2'), true)
  assert.equal(registeredByAgent.has('app-center-1'), true)
  assert.equal(registeredByAgent.has('app-center-2'), true)

  // Stateful filter + refreshAgents()
  const allowIds = new Set(['app-center-1'])
  service.setSessionScopeFilter(agent => allowIds.has(agent.id))
  assert.equal(registeredByAgent.has('app-center-1'), true)
  assert.equal(registeredByAgent.has('general-1'), false)
  allowIds.add('general-1')
  service.refreshAgents()
  assert.equal(registeredByAgent.has('general-1'), true)

  // Validation
  assert.throws(() => service.setSessionScopeFilter('bad'), TypeError)
  assert.throws(() => service.setPtcScopeFilter('bad'), TypeError)
})

test('apply wires betterAskUser PTC scope predicate into betterPtc.register', async (t) => {
  const root = new Context()
  t.after(() => root.fiber.dispose())

  let capturedOptions
  root.reflect.provide('agents', { list: () => [] })
  root.reflect.provide('tools', { get: () => undefined, register: () => () => {} })
  root.reflect.provide('userQuestions', {})
  root.reflect.provide('betterPtc', {
    register: (toolName, options) => {
      assert.equal(toolName, 'ask_user_question')
      capturedOptions = options
      return () => {}
    },
  })

  apply(root, {})
  await Promise.resolve()

  const service = root.get('betterAskUser')
  assert.ok(service)
  assert.equal(typeof capturedOptions?.shouldExempt, 'function')
  // Default: defers to betterPtc (returns true)
  assert.equal(capturedOptions.shouldExempt({ sessionId: 'any' }), true)

  // Narrow via setPtcScopeFilter -> predicate reflects live change immediately
  service.setPtcScopeFilter(ctx => ctx?.sessionId === 'app-center-sess')
  assert.equal(capturedOptions.shouldExempt({ sessionId: 'general-sess' }), false)
  assert.equal(capturedOptions.shouldExempt({ sessionId: 'app-center-sess' }), true)

  // Restore to null
  service.setPtcScopeFilter(null)
  assert.equal(capturedOptions.shouldExempt({ sessionId: 'general-sess' }), true)
})
