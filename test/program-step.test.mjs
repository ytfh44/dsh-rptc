// C3 invariants: the program-step executor mirrors the run_code bridge —
// preamble-composed program, one binding per visible tool (run_code
// excluded), nested dispatch under the chain token, signal forwarding,
// result/error mapping. Run: node test/program-step.test.mjs
import assert from 'node:assert/strict'
import { executeProgramStep } from '../preset/lib/program-step.js'

function makeCtx({ runtime, visible = ['probe_echo', 'run_code', 'other_tool'], failTool } = {}) {
  const calls = []
  const tools = {
    schemas(scope) {
      return visible.map((name) => ({ name }))
    },
    async execute(input) {
      calls.push(input)
      if (input.name === failTool) {
        return { isError: true, error: { message: `boom on ${input.name}` }, content: [] }
      }
      return { isError: false, value: { echoed: input.arguments }, content: [] }
    },
  }
  const ctx = {
    tools,
    get(key) {
      return key === 'codeRuntime' ? runtime : undefined
    },
  }
  return { ctx, calls }
}

const signal = new AbortController().signal
const exec = {
  callId: 'chain-call-9',
  token: Symbol('chain-token'),
  signal,
  agent: { id: 'agent-x' },
}

// ── bridge shape: program, bindings, signal ────────────────────────────────
const runs = []
const runtimeOk = {
  async run(request) {
    runs.push(request)
    return { logs: ['log1'], result: { ok: true } }
  },
}
const { ctx } = makeCtx({ runtime: runtimeOk })
const value = await executeProgramStep(ctx, 'return tools.probe_echo({ x: $params.v })', { v: 42 }, [{ n: 1 }], exec)
assert.deepEqual(value, { ok: true }, 'runtime result returned as the step value')
assert.equal(runs.length, 1, 'exactly one run')
const request = runs[0]
assert.ok(request.program.startsWith('const $params = {"v":42};'), 'preamble composed into the program')
assert.ok(request.program.includes('const $1 = {"n":1};'), 'earlier step results declared')
assert.ok(request.program.endsWith('\n\nreturn tools.probe_echo({ x: $params.v })'), 'body preserved after preamble')
assert.equal(request.signal, signal, 'chain signal forwarded to the runtime')
assert.equal(request.bindings.length, 1, 'one binding namespace')
assert.equal(request.bindings[0].global, 'tools', 'binding global is tools')
assert.deepEqual(request.bindings[0].errorClass, { name: 'ToolCallError', memberNameProperty: 'toolName' }, 'ToolCallError descriptor')
const bound = Object.keys(request.bindings[0].functions)
assert.deepEqual(bound.sort(), ['other_tool', 'probe_echo'], 'every visible tool bound, run_code excluded')

// ── binding dispatch: nested pipeline under the chain token ────────────────
{
  const calls2 = []
  const captureCtx = {
    tools: {
      schemas: () => [{ name: 'probe_echo' }],
      async execute(input) {
        calls2.push(input)
        return { isError: false, value: 'echoed', content: [] }
      },
    },
    get: (k) => (k === 'codeRuntime' ? { run: async (r) => { await r.bindings[0].functions.probe_echo({ x: 1 }) } } : undefined),
  }
  await executeProgramStep(captureCtx, 'return tools.probe_echo({ x: 1 })', {}, [], exec)
  const input = calls2[0]
  assert.equal(input.parent, exec.token, 'binding dispatch parent = chain token')
  assert.equal(input.agent, exec.agent, 'agent forwarded')
  assert.equal(input.signal, exec.signal, 'signal forwarded')
  assert.ok(input.callId.startsWith('chain-call-9:rptc:prog:1:probe_echo'), 'namespaced call id')
}

// ── binding failure: the binding itself throws with toolName ───────────────
{
  const failCtx = {
    tools: {
      schemas: () => [{ name: 'bad_tool' }],
      async execute() {
        return { isError: true, error: { message: 'kaboom' }, content: [] }
      },
    },
    get: (k) => (k === 'codeRuntime' ? runtimeOk : undefined),
  }
  const fakeRun = async (request) => {
    try {
      await request.bindings[0].functions.bad_tool({})
      return { logs: [], result: undefined }
    } catch (error) {
      assert.equal(error.message, 'kaboom', 'binding surfaces the tool error message')
      assert.equal(error.toolName, 'bad_tool', 'binding carries the tool name')
      return { logs: [], error: { kind: 'binding', message: error.message }, result: undefined }
    }
  }
  const c = { tools: failCtx.tools, get: (k) => (k === 'codeRuntime' ? { run: fakeRun } : undefined) }
  await assert.rejects(
    executeProgramStep(c, 'x', {}, [], exec),
    /program step failed \(binding\): kaboom/,
    'binding failure reaches the step as a program failure',
  )
}

// ── runtime error mapping ───────────────────────────────────────────────────
{
  const failing = {
    async run() {
      return { logs: ['oops-line'], error: { kind: 'TypeError', message: 'x is not a function' }, result: undefined }
    },
  }
  const c = makeCtx({ runtime: failing }).ctx
  await assert.rejects(
    executeProgramStep(c, 'x', {}, [], exec),
    /program step failed \(TypeError\): x is not a function\nCaptured output:\noops-line/,
    'kind+message+logs mapped into the error',
  )
}

// ── undefined result -> null; bare runtime result tolerated ────────────────
{
  const empty = { async run() { return { logs: [], result: undefined } } }
  const c = makeCtx({ runtime: empty }).ctx
  assert.equal(await executeProgramStep(c, 'return undefined', {}, [], exec), null, 'undefined result normalizes to null')
  const bare = { async run() { return undefined } }
  const c2 = makeCtx({ runtime: bare }).ctx
  assert.equal(await executeProgramStep(c2, 'x', {}, [], exec), null, 'runtime resolving without a result object is an empty success')
}

// ── missing runtime ─────────────────────────────────────────────────────────
{
  const c = makeCtx({ runtime: undefined }).ctx
  await assert.rejects(executeProgramStep(c, 'x', {}, [], exec), /requires a code runtime/, 'clear error without runtime')
}

console.log('all program-step checks passed')
