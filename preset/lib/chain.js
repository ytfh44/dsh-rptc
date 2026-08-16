// dsh-rptc chain engine.
//
// A chain spec is plain JSON data (so it can be persisted, diffed, reviewed,
// and hand-edited). compileChain() turns one into a ToolDefinition whose
// execute() re-dispatches every step through the host tools pipeline as a
// nested dispatch (full pre-execute → guards → execute → post-execute →
// result semantics, with the outer call's token as parent).
//
// This file is loaded by preset-local plugins, which live under a user
// directory where bare package imports cannot resolve. It therefore has ZERO
// bare imports by design — only node: builtins and relative files are safe.

import { executeProgramStep } from './program-step.js'
import { resolveArgs, walkRefs } from './refs.js'

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/**
 * Validate a chain spec structurally. Returns an array of human-readable
 * problems; an empty array means the spec is well-formed. This checks shape
 * and reference syntax only — tool existence and registry compatibility are
 * checked by the caller at registration time.
 *
 * Step shapes (exactly one kind per step):
 *   - `{ tool, args? }` — one nested tool dispatch (declarative);
 *   - `{ program }` — a full run_code program body (TypeScript, async
 *     function body semantics; `$params.*` and `$<n>.*` are available as
 *     const declarations the engine injects before the body).
 */
export function validateSpec(spec) {
  const errors = []
  if (!isPlainObject(spec)) return ['spec must be an object']
  const { name, description, parameters, output, steps } = spec
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    errors.push(`name must match ${NAME_RE.source} (got ${JSON.stringify(name)})`)
  }
  if (typeof description !== 'string' || !description.trim()) {
    errors.push('description must be a non-empty string')
  }
  if (parameters !== undefined && !isPlainObject(parameters)) {
    errors.push('parameters must be a JSON Schema object')
  }
  if (output !== undefined && !isPlainObject(output)) {
    errors.push('output must be an object with a schema')
  } else if (output && !isPlainObject(output.schema)) {
    errors.push('output.schema must be a JSON Schema object')
  }
  if (!Array.isArray(steps) || steps.length === 0) {
    errors.push('steps must be a non-empty array')
    return errors
  }
  steps.forEach((step, i) => {
    if (!isPlainObject(step)) {
      errors.push(`step ${i + 1}: must be an object`)
      return
    }
    const hasTool = typeof step.tool === 'string' && step.tool.trim() !== ''
    const hasProgram = typeof step.program === 'string'
    if (hasTool && hasProgram) {
      errors.push(`step ${i + 1}: cannot declare both tool and program in one step`)
    }
    if (!hasTool && !hasProgram) {
      errors.push(`step ${i + 1}: must declare a tool or a program`)
    }
    if (hasTool && step.args !== undefined && !isPlainObject(step.args)) {
      errors.push(`step ${i + 1}: args must be an object`)
    }
    if (hasProgram && step.program.trim() === '') {
      errors.push(`step ${i + 1}: program must be a non-empty string`)
    }
    // Reference scan: declarative args AND program text may reference
    // $params.* and earlier steps; forward step references are rejected.
    const scan = hasProgram ? step.program : (step.args ?? {})
    walkRefs(scan, (ref) => {
      const sm = ref.match(/^\$([1-9][0-9]*)/)
      if (sm) {
        const target = Number(sm[1])
        if (target >= i + 1) {
          errors.push(`step ${i + 1}: references step ${target}, which runs later — chains can only reference earlier steps`)
        }
      }
    })
  })
  return errors
}

/**
 * Build a ToolDefinition from a validated chain spec. `ctx` must be the
 * plugin context (it provides `tools` for nested dispatch at execution time).
 */
export function compileChain(ctx, spec) {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters ?? {},
    output: {
      schema: (spec.output && spec.output.schema) ?? { type: 'string' },
      render(_args, value) {
        const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
        return [{ type: 'text', text }]
      },
    },
    async execute(args, exec) {
      const results = []
      for (let i = 0; i < spec.steps.length; i++) {
        const step = spec.steps[i]
        if (typeof step.program === 'string') {
          // Full run_code step: the program body runs in the code runtime
          // with $params/$n consts and the `tools` SDK bindings.
          try {
            results.push(await executeProgramStep(ctx, step.program, args, results, exec))
          } catch (error) {
            throw new Error(`RPTC step ${i + 1} (program): ${error.message}`)
          }
          continue
        }
        let stepArgs
        try {
          stepArgs = resolveArgs(step.args ?? {}, args, results)
        } catch (error) {
          throw new Error(`RPTC step ${i + 1} (${step.tool}): ${error.message}`)
        }
        const out = await ctx.tools.execute({
          callId: `${exec.callId}:rptc:${i + 1}`,
          name: step.tool,
          arguments: stepArgs,
          signal: exec.signal,
          agent: exec.agent,
          parent: exec.token,
        })
        if (out.isError) {
          const message = out.error && out.error.message ? out.error.message : 'unknown error'
          throw new Error(`RPTC step ${i + 1} (${step.tool}) failed: ${message}`)
        }
        for (const context of out.additionalContexts ?? []) exec.deferContext(context)
        results.push(out.value)
      }
      return results[results.length - 1]
    },
  }
}
