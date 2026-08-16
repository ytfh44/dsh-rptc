// Program-step executor: runs one `{ program }` chain step through the host
// code runtime, mirroring the run_code transport's bridge.
//
// The program body executes in the runtime's worker with a `tools` global
// whose functions mirror what run_code's generated SDK exposes: one binding
// per tool visible to the calling agent (run_code itself excluded). Each
// binding call re-enters the full tools pipeline as a nested dispatch under
// the chain's execution token, so solidified tools called from inside a
// program step behave exactly like direct chain steps (approval, guards,
// timeout, results, context deferral all apply). The program additionally
// sees `$params` and `$<n>` consts injected by the preamble.
//
// Zero bare imports by design (see lib/chain.js header).

import { composeProgram } from './program-preamble.js'

/**
 * Execute one program step.
 * @param ctx - plugin context (tools registry + optional codeRuntime).
 * @param program - the program body (async function body semantics).
 * @param args - the solidified tool's call arguments.
 * @param results - canonical values of earlier steps.
 * @param exec - the chain step's ToolRunContext (signal/agent/token).
 * @returns the program's canonical value (`null` when it returned nothing).
 */
export async function executeProgramStep(ctx, program, args, results, exec) {
  const runtime = ctx.get('codeRuntime')
  if (!runtime) {
    throw new Error('program step requires a code runtime (ctx.codeRuntime) — RPTC mode composes one; declarative tool steps do not need it')
  }

  let bindingSeq = 0
  const functions = Object.create(null)
  for (const schema of ctx.tools.schemas(exec.agent)) {
    if (schema.name === 'run_code') continue
    functions[schema.name] = async (callArgs) => {
      bindingSeq += 1
      const outcome = await ctx.tools.execute({
        callId: `${exec.callId}:rptc:prog:${bindingSeq}:${schema.name}`,
        name: schema.name,
        arguments: callArgs,
        signal: exec.signal,
        agent: exec.agent,
        parent: exec.token,
      })
      if (outcome.isError) {
        const error = new Error(outcome.error?.message ?? 'unknown tool error')
        error.toolName = schema.name
        throw error
      }
      return outcome.value
    }
  }

  const outcome = (await runtime.run({
    program: composeProgram(program, args, results),
    bindings: [{
      global: 'tools',
      functions,
      errorClass: { name: 'ToolCallError', memberNameProperty: 'toolName' },
    }],
    signal: exec.signal,
  })) ?? {}
  if (outcome.error) {
    const logs = outcome.logs.length > 0 ? `\nCaptured output:\n${outcome.logs.join('\n')}` : ''
    throw new Error(`program step failed (${outcome.error.kind}): ${outcome.error.message}${logs}`)
  }
  return outcome.result === undefined ? null : outcome.result
}
