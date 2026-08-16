// Solidified-tool registry — the lifecycle first principles of the RPTC
// loop, isolated from the plugin: define (validate → conflict → existence →
// register), update (patch → re-register), undefine (dispose). All harness
// seams are injected (`compile` builds the ToolDefinition, `register`
// returns a disposer, `toolExists` answers visibility), so the whole
// lifecycle is unit-testable with fakes.
//
// Zero bare imports by design (see lib/chain.js header).

import { validateSpec } from './chain.js'

/** Human summary of a spec's step kinds, e.g. "2 tool + 1 program steps". */
export function stepKindSummary(steps) {
  const tools = steps.filter((s) => typeof s.tool === 'string').length
  const programs = steps.length - tools
  if (programs === 0) return `${steps.length} step${steps.length === 1 ? '' : 's'}`
  if (tools === 0) return `${programs} program step${programs === 1 ? '' : 's'}`
  return `${steps.length} steps (${tools} tool, ${programs} program)`
}

/**
 * @param compile - (spec) => ToolDefinition (the plugin binds ctx here).
 * @param register - (definition) => disposer; called exactly once per
 *   successful define/update, its disposer exactly once on update/undefine.
 * @param toolExists - (name) => boolean; visibility of OTHER tools (includes
 *   tools registered by persisted factory rows, which this registry does not
 *   own — defining a name that already exists must fail).
 */
export function createSolidifiedRegistry({ compile, register, toolExists }) {
  const entries = new Map()

  function validateAndCheck(spec) {
    const errors = validateSpec(spec)
    if (errors.length > 0) throw new Error(`invalid chain spec:\n- ${errors.join('\n- ')}`)
    for (let i = 0; i < spec.steps.length; i++) {
      const step = spec.steps[i]
      if (typeof step.tool === 'string' && !toolExists(step.tool)) {
        throw new Error(`step ${i + 1} references '${step.tool}', which is not a visible tool — define dependencies first`)
      }
    }
  }

  return {
    /** Register a new solidified tool. Returns its name. */
    define(spec) {
      if (entries.has(spec.name)) {
        throw new Error(`'${spec.name}' is already a solidified tool — use rptc_update to modify it`)
      }
      if (toolExists(spec.name)) {
        throw new Error(`'${spec.name}' conflicts with an existing tool — pick another name`)
      }
      validateAndCheck(spec)
      const dispose = register(compile(spec))
      entries.set(spec.name, { spec, dispose })
      return spec.name
    },

    /** Patch description/parameters/output/steps of a live tool; re-registers. */
    update(name, patch) {
      const current = entries.get(name)
      if (!current) throw new Error(`'${name}' is not a live solidified tool`)
      const next = { ...current.spec }
      for (const key of ['description', 'parameters', 'output', 'steps']) {
        if (patch[key] !== undefined) next[key] = patch[key]
      }
      validateAndCheck(next)
      current.dispose()
      const dispose = register(compile(next))
      entries.set(name, { spec: next, dispose })
      return name
    },

    /** Unregister a live solidified tool (its disposer runs exactly once). */
    undefine(name) {
      const current = entries.get(name)
      if (!current) throw new Error(`'${name}' is not a live solidified tool`)
      current.dispose()
      entries.delete(name)
      return name
    },

    get(name) {
      return entries.get(name)?.spec
    },
    has(name) {
      return entries.has(name)
    },
    names() {
      return [...entries.keys()].sort()
    },
    specs() {
      return [...entries.values()].map((entry) => entry.spec)
    },
  }
}
