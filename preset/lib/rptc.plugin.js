// dsh-rptc core plugin: the RPTC (Reusable Program-Tool Composition) preset's
// solidification machinery.
//
// Provides, inside the preset's `rptc` isolate realm:
//   - the `rptc` service: define / update / undefine / list solidified tools;
//   - five model-facing management tools: rptc_define, rptc_update,
//     rptc_undefine, rptc_list, rptc_persist;
//   - the `rptc:rules` system-prompt section (order 90) that strongly
//     recommends solidifying recurring chains into reusable tools.
//
// A solidified tool is a declarative chain spec (see lib/chain.js) compiled
// into a ToolDefinition and registered through the host tools registry in
// this agent's layer. `rptc_persist` — callable ONLY on explicit user command
// (enforced via an acknowledged flag) — rewrites the `# ── RPTC persisted ──`
// block of the preset's agent.cordis.yml, so later generations mount the
// tools permanently.
//
// Zero bare imports by design: this file may be loaded from a user directory
// where package resolution cannot reach the harness. Only node: builtins
// (via process.getBuiltinModule) and relative files are used.

import { validateSpec, compileChain } from './chain.js'
import { replacePersistedBlock, parsePersistedIds } from './persist-block.js'

export const name = 'dsh-rptc'
export const inject = ['tools', 'systemPrompt']

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/

const { fileURLToPath } = process.getBuiltinModule('node:url')

// The composition file as the ROSTER sees it. The loader sets `ctx.baseUrl`
// to the composition's own directory (the Include tree rewrites it), which
// under a linked install is the roster's junction path — writing there is
// what changes the generation stamp. import.meta.url is the module's REAL
// path (Node resolves symlinks), which would point into the package and
// leave the installed composition untouched.
function presetCompositionPath(ctx) {
  const base = ctx && ctx.baseUrl
  if (typeof base === 'string' && base.startsWith('file:')) {
    return fileURLToPath(new URL('agent.cordis.yml', base))
  }
  return fileURLToPath(new URL('../agent.cordis.yml', import.meta.url))
}

function textRenderer(_args, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return [{ type: 'text', text }]
}

/** Human summary of a spec's step kinds, e.g. "2 tool + 1 program steps". */
function stepKindSummary(steps) {
  const tools = steps.filter((s) => typeof s.tool === 'string').length
  const programs = steps.length - tools
  if (programs === 0) return `${steps.length} step${steps.length === 1 ? '' : 's'}`
  if (tools === 0) return `${programs} program step${programs === 1 ? '' : 's'}`
  return `${steps.length} steps (${tools} tool, ${programs} program)`
}

// ── plugin ────────────────────────────────────────────────────────────────

export function apply(ctx) {
  /** name -> { spec, dispose } — live solidified tools in this process. */
  const registry = new Map()

  // The rptc service. Published inside the isolate realm, so a second session
  // mounting this preset gets its own instance and never collides.
  ctx.provide('rptc', {
    list() {
      return [...registry.keys()]
    },
    get(toolName) {
      return registry.get(toolName)?.spec
    },
    specs() {
      return [...registry.values()].map((entry) => entry.spec)
    },
    define(spec) {
      return defineTool(spec)
    },
    update(toolName, patch) {
      return updateTool(toolName, patch)
    },
    undefine(toolName) {
      return undefineTool(toolName)
    },
  })

  // ── doctrine prompt section (order 90, before tool guidance 100–199) ──
  ctx.systemPrompt.section({
    name: 'rptc:rules',
    order: 90,
    text: `# RPTC solidification doctrine (must-read)

You are RPTC — Reusable Program-Tool Composition — the full superset of standard mode and PTC (Code Mode). Native tool schemas AND run_code are both live; there is no code-only restriction.

- Single-step work: call the native tool directly.
- Multi-step mechanical flows: chain the tools in one run_code program (PTC).
- SOLIDIFY (strongly recommended): the moment the same chain appears a second time, or you foresee reuse, freeze it into one reusable tool with rptc_define instead of re-writing the chain. Solidification is the core value of this mode: prefer defining a tool over repeating a chain.

Reusability rules for solidified tools:
1. Parameterize EVERYTHING that varies (paths, keys, targets, thresholds, texts) as call parameters — never bake in values from this session. Steps reference parameters with $params.<name> and earlier step results with $<step>.<field>.
2. Names: snake_case, verb_noun (e.g. collect_commit_stats), matching [a-z][a-z0-9_]*.
3. Declare precise parameters (JSON Schema) and a simple output.schema (type + properties/items/oneOf; annotations only).
4. Prefer small, single-purpose chains over one mega-tool; a chain may call other solidified tools — composition is free, so define dependencies first.
5. PROGRAM STEPS: when a step needs control flow (branching, loops, concurrency, error recovery) beyond fixed order, use a full run_code program step: {program: "<TypeScript body>"}. Inside the body, $params.* and $<n>.* are const declarations (same vocabulary as declarative args), and tools.<name>(...) binds every visible tool — each call re-enters the pipeline as a nested dispatch, exactly like a direct step; catch ToolCallError to handle failed calls. Return the canonical JSON value (undefined becomes null).
6. After solidifying, USE the new tool (it appears in the native list and the run_code SDK from the next request).
7. rptc_list to inspect, rptc_update to modify, rptc_undefine to remove live tools.

Persistence discipline: rptc_persist rewrites this preset's composition file and affects every future session. NEVER call it on your own initiative — only when the user explicitly commands persistence, and always with acknowledged: true.`,
  })

  // ── management tools ─────────────────────────────────────────────────────

  ctx.tools.register({
    name: 'rptc_list',
    description:
      'List the solidified RPTC tools: live registrations in this process (name, step count, description, persisted-on-disk state) and any tools found on disk but not live.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: { schema: { type: 'string' }, render: textRenderer },
    async execute() {
      const lines = []
      const names = [...registry.keys()].sort()
      const disk = await readPersistedState(ctx)
      lines.push(`Solidified tools (${names.length} managed live in this process):`)
      if (names.length === 0) lines.push('  (none — define one with rptc_define)')
      for (const toolName of names) {
        const { spec } = registry.get(toolName)
        lines.push(`- ${toolName} (${stepKindSummary(spec.steps)}) — ${spec.description}`)
        if (disk.available) {
          lines.push(`  persisted: ${disk.ids.includes(toolName) ? 'yes' : 'no'}`)
        }
      }
      const diskOnly = disk.ids.filter((id) => !registry.has(id))
      if (diskOnly.length > 0) {
        lines.push('')
        lines.push('From the persisted block (factory rows):')
        for (const id of diskOnly) {
          const live = ctx.tools.get(id) !== undefined
          lines.push(`- ${id} ${live ? '(live)' : '(not loaded — will load for new sessions)'}`)
        }
      }
      return lines.join('\n')
    },
  })

  ctx.tools.register({
    name: 'rptc_define',
    description:
      'Solidify a chain of tool calls into one reusable tool for this session. Provide a declarative spec: {name, description, parameters (JSON Schema), output: {schema}, steps: [{tool, args} | {program}]}. args values may be literals, $params.<name> references to call parameters, or $<n>.<field> references to earlier step results. A step may instead be a full run_code program: {program: "<TypeScript body>"} — inside it $params.* and $<n>.* are const declarations and tools.<name>(...) binds every visible tool (nested dispatch, same pipeline as direct steps; catch ToolCallError). Every referenced tool must already exist (other solidified tools count — define dependencies first). The tool is available from the next request, both natively and inside run_code.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: {
          type: 'string',
          description: 'snake_case verb_noun, matching [a-z][a-z0-9_]*',
        },
        description: { type: 'string', description: 'what the tool does and when to use it' },
        parameters: {
          type: 'object',
          description: 'JSON Schema describing call arguments (model guidance; the engine validates references, not schema constraints)',
        },
        output: {
          type: 'object',
          additionalProperties: false,
          properties: {
            schema: { type: 'object', description: 'simple JSON Schema of the final value (defaults to {type: string})' },
          },
          required: ['schema'],
        },
        steps: {
          type: 'array',
          description: 'ordered chain: [{tool, args}] and/or [{program}] — args may reference $params.<name> and $<n>.<field>; program is a run_code TypeScript body using the same references plus tools.<name>(...)',
          items: { type: 'object' },
        },
      },
      required: ['name', 'description', 'steps'],
    },
    output: { schema: { type: 'string' }, render: textRenderer },
    async execute(args) {
      const errors = validateSpec(args)
      if (errors.length > 0) throw new Error(`invalid chain spec:\n- ${errors.join('\n- ')}`)
      return defineTool(args)
    },
  })

  ctx.tools.register({
    name: 'rptc_update',
    description:
      'Modify a live solidified tool: replace any of description / parameters / output / steps. The name is the identity and cannot be changed (undefine + define to rename). The new spec is validated and re-registered immediately.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', description: 'existing solidified tool name' },
        description: { type: 'string' },
        parameters: { type: 'object' },
        output: { type: 'object', additionalProperties: false, properties: { schema: { type: 'object' } } },
        steps: { type: 'array', items: { type: 'object' } },
      },
      required: ['name'],
    },
    output: { schema: { type: 'string' }, render: textRenderer },
    async execute(args) {
      return updateTool(args.name, args)
    },
  })

  ctx.tools.register({
    name: 'rptc_undefine',
    description:
      'Unregister a solidified tool from the live session. Persisted copies (if any) are removed from the preset file on the next rptc_persist — until then, new sessions would still load it.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { name: { type: 'string', description: 'existing solidified tool name' } },
      required: ['name'],
    },
    output: { schema: { type: 'string' }, render: textRenderer },
    async execute(args) {
      return undefineTool(args.name)
    },
  })

  ctx.tools.register({
    name: 'rptc_persist',
    description:
      'PERSISTENCE IS PERMANENT: rewrite this preset\'s agent.cordis.yml so every FUTURE session of the RPTC preset loads the given solidified tools. This session keeps its live registrations; the file change is picked up by new sessions (new composition generation). NEVER call this tool on your own initiative — only when the user explicitly commands persistence — and always pass acknowledged: true. Writes an idempotent full snapshot of the current registry (or the names given).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        acknowledged: {
          type: 'boolean',
          const: true,
          description: 'MUST be true. Set it only because the user explicitly commanded persistence.',
        },
        names: {
          type: 'array',
          items: { type: 'string' },
          description: 'optional: persist only these tools; default: all live solidified tools',
        },
      },
      required: ['acknowledged'],
    },
    output: { schema: { type: 'string' }, render: textRenderer },
    async execute(args) {
      if (args.acknowledged !== true) {
        throw new Error('rptc_persist requires acknowledged: true — only persist when the user explicitly commands it')
      }
      const fs = ctx.get('fs')
      if (!fs) throw new Error('fs service unavailable — cannot persist')
      const path = presetCompositionPath(ctx)
      const target = await fs.resolve(path)
      const info = await fs.stat(target)
      if (!info) throw new Error(`preset composition not found at ${path}`)
      const current = await fs.readText(target)
      const wanted = args.names && args.names.length > 0 ? args.names : [...registry.keys()].sort()
      const specs = []
      for (const toolName of wanted) {
        const entry = registry.get(toolName)
        if (!entry) throw new Error(`'${toolName}' is not a live solidified tool`)
        specs.push(entry.spec)
      }
      const updated = replacePersistedBlock(current, specs)
      await fs.writeText(target, updated, { kind: 'replaceIfVersion', version: info.version })
      return (
        `Persisted ${specs.length} tool(s) into ${path}.\n` +
        (specs.length === 0
          ? 'The persisted block is now empty — future RPTC sessions start clean.\n'
          : `Future RPTC sessions load: ${specs.map((s) => s.name).join(', ')}.\n`) +
        'This session is unaffected until it restarts.'
      )
    },
  })

  // ── shared operations ────────────────────────────────────────────────────

  function defineTool(spec) {
    const errors = validateSpec(spec)
    if (errors.length > 0) throw new Error(`invalid chain spec:\n- ${errors.join('\n- ')}`)
    if (registry.has(spec.name)) {
      throw new Error(`'${spec.name}' is already a solidified tool — use rptc_update to modify it`)
    }
    if (ctx.tools.get(spec.name)) {
      throw new Error(`'${spec.name}' conflicts with an existing tool — pick another name`)
    }
    for (let i = 0; i < spec.steps.length; i++) {
      const step = spec.steps[i]
      if (typeof step.tool === 'string' && !ctx.tools.get(step.tool)) {
        throw new Error(`step ${i + 1} references '${step.tool}', which is not a visible tool — define dependencies first`)
      }
    }
    const tool = compileChain(ctx, spec)
    const dispose = ctx.tools.register(tool)
    registry.set(spec.name, { spec, dispose })
    return (
      `Solidified '${spec.name}' (${stepKindSummary(spec.steps)}).\n` +
      `It is now live: callable natively and as tools.${spec.name}(...) inside run_code from the next request.\n` +
      `Persist it (only on explicit user command) with rptc_persist.`
    )
  }

  function updateTool(toolName, patch) {
    const current = registry.get(toolName)
    if (!current) throw new Error(`'${toolName}' is not a live solidified tool`)
    const next = { ...current.spec }
    for (const key of ['description', 'parameters', 'output', 'steps']) {
      if (patch[key] !== undefined) next[key] = patch[key]
    }
    const errors = validateSpec(next)
    if (errors.length > 0) throw new Error(`invalid chain spec:\n- ${errors.join('\n- ')}`)
    for (let i = 0; i < next.steps.length; i++) {
      const step = next.steps[i]
      if (typeof step.tool === 'string' && !ctx.tools.get(step.tool)) {
        throw new Error(`step ${i + 1} references '${step.tool}', which is not a visible tool — define dependencies first`)
      }
    }
    current.dispose()
    const tool = compileChain(ctx, next)
    const dispose = ctx.tools.register(tool)
    registry.set(toolName, { spec: next, dispose })
    return `Updated '${toolName}' (${stepKindSummary(next.steps)}). Persisted copies update on the next rptc_persist.`
  }

  function undefineTool(toolName) {
    const current = registry.get(toolName)
    if (!current) throw new Error(`'${toolName}' is not a live solidified tool`)
    current.dispose()
    registry.delete(toolName)
    return (
      `Removed '${toolName}' from the live session.\n` +
      `If it was persisted, run rptc_persist (on explicit user command) to remove it from the preset file too.`
    )
  }

  async function readPersistedState(pluginCtx) {
    const fs = pluginCtx.get('fs')
    if (!fs) return { available: false, ids: [] }
    try {
      const target = await fs.resolve(presetCompositionPath(pluginCtx))
      const text = await fs.readText(target)
      return { available: true, ids: parsePersistedIds(text) }
    } catch {
      return { available: false, ids: [] }
    }
  }
}

export default { name, inject, apply }
