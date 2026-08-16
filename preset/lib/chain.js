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

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/
const IDENT = '[A-Za-z_][A-Za-z0-9_]*'
const PARAMS_REF = new RegExp(`^\\$params(?:\\.[A-Za-z_][A-Za-z0-9_]*)+$`)
const STEP_REF = new RegExp(`^\\$([1-9][0-9]*)((?:\\.[A-Za-z_][A-Za-z0-9_]*)*)$`)
const EMBEDDED_REF = new RegExp(`(?:\\$params\\.[A-Za-z_][A-Za-z0-9_.]*|\\$[1-9][0-9]*(?:\\.[A-Za-z_][A-Za-z0-9_.]*)*)`, 'g')

/** Walk a dotted path on a plain object/array. Returns undefined when missing. */
function getByPath(root, path) {
  let cur = root
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/**
 * Resolve one argument template against the call parameters and the results
 * of earlier steps. Values may be:
 *   - literal JSON (numbers, booleans, null, nested objects/arrays);
 *   - a whole-value reference: `$params.x.y` or `$2.field`;
 *   - a string containing embedded references, e.g. "git -C $params.repo log".
 * Non-string referenced values embedded in a string are JSON-stringified.
 */
export function resolveArgs(template, params, results) {
  if (typeof template === 'string') {
    if (PARAMS_REF.test(template) || STEP_REF.test(template)) {
      return resolveWholeRef(template, params, results).value
    }
    if (EMBEDDED_REF.test(template)) {
      return template.replace(EMBEDDED_REF, (token) => {
        const r = resolveWholeRef(token, params, results)
        return typeof r.value === 'string' ? r.value : JSON.stringify(r.value)
      })
    }
    return template
  }
  if (Array.isArray(template)) return template.map((item) => resolveArgs(item, params, results))
  if (isPlainObject(template)) {
    const out = {}
    for (const [key, value] of Object.entries(template)) out[key] = resolveArgs(value, params, results)
    return out
  }
  return template
}

function resolveWholeRef(token, params, results) {
  const pm = token.match(PARAMS_REF)
  if (pm) {
    const path = token.slice('$params.'.length)
    const value = getByPath(params, path)
    if (value === undefined) {
      throw new Error(`call parameter '${token}' is missing — provide it when calling the tool`)
    }
    return { found: true, value }
  }
  const sm = token.match(STEP_REF)
  if (sm) {
    const idx = Number(sm[1]) - 1
    const rest = sm[2] ? sm[2].slice(1) : ''
    if (idx >= results.length) {
      throw new Error(`step ${sm[1]} has not run yet — only earlier steps can be referenced`)
    }
    const value = rest ? getByPath(results[idx], rest) : results[idx]
    if (value === undefined) {
      throw new Error(`'${token}' does not exist in the result of step ${sm[1]}`)
    }
    return { found: true, value }
  }
  return { found: false }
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

function walkRefs(value, visit, where) {
  if (typeof value === 'string') {
    const whole = value.match(/^\$([A-Za-z0-9_.]+)$/)
    if (whole && /^\$/.test(value)) {
      visit(value, `argument ${JSON.stringify(where ?? value)}`)
      return
    }
    const re = new RegExp(`\\$params\\.[A-Za-z_][A-Za-z0-9_.]*|\\$[1-9][0-9]*(?:\\.[A-Za-z_][A-Za-z0-9_.]*)*`, 'g')
    let m
    while ((m = re.exec(value))) visit(m[0], where ?? 'embedded reference')
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => walkRefs(item, visit, `${where ?? 'args'}[${i}]`))
    return
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) walkRefs(v, visit, `${where ?? 'args'}.${k}`)
  }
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
