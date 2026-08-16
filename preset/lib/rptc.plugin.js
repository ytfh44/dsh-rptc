// dsh-rptc core plugin: the RPTC (Reusable Program-Tool Composition) preset's
// solidification machinery — a THIN COMPOSITION over the extracted modules:
//
//   chain.js            spec validation + ToolDefinition compilation
//   refs.js             $params/$n reference semantics
//   program-*.js        full run_code program steps
//   registry.js         define/update/undefine lifecycle (injected seams)
//   persist-*.js        persisted-block rendering + version-guarded writes
//   doctrine.js         prompt sections (single text source)
//   management-tools.js five management tool definitions (pure factories)
//
// This file owns only the wiring: building the registry and persist service
// against ctx, the service facade (success messages, fs guard), section
// registration, tool registration, and the `rptc` service in the preset's
// isolate realm.
//
// Zero bare imports by design: this file may be loaded from a user directory
// where package resolution cannot reach the harness. Only node: builtins
// (via process.getBuiltinModule) and relative files are used.

import { compileChain } from './chain.js'
import { HEADLINE_SECTION, RULES_SECTION } from './doctrine.js'
import { createSolidifiedRegistry, stepKindSummary } from './registry.js'
import { createPersistService } from './persist-service.js'
import { managementToolDefinitions, buildListReport } from './management-tools.js'

export const name = 'dsh-rptc'
export const inject = ['tools', 'systemPrompt']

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

// ── plugin ────────────────────────────────────────────────────────────────

export function apply(ctx) {
  // The solidified-tool registry, wired to the host tools registry: compile
  // binds ctx for nested dispatch, register lands in this agent's layer,
  // toolExists sees everything visible (factory rows included).
  const registry = createSolidifiedRegistry({
    compile: (spec) => compileChain(ctx, spec),
    register: (definition) => ctx.tools.register(definition),
    toolExists: (name) => ctx.tools.get(name) !== undefined,
  })

  const persistService = createPersistService({
    fs: ctx.get('fs'),
    compositionPath: presetCompositionPath(ctx),
  })

  // The service facade the management tools and the `rptc` service share.
  const service = {
    async list() {
      const diskIds = await persistService.persistedIds()
      return buildListReport({
        names: registry.names(),
        specOf: (name) => registry.get(name),
        diskIds,
        toolExists: (name) => ctx.tools.get(name) !== undefined,
      })
    },
    define(spec) {
      registry.define(spec)
      return (
        `Solidified '${spec.name}' (${stepKindSummary(spec.steps)}).\n` +
        `It is now live: callable natively and as tools.${spec.name}(...) inside run_code from the next request.\n` +
        `Persist it (only on explicit user command) with rptc_persist.`
      )
    },
    update(name, patch) {
      registry.update(name, patch)
      return `Updated '${name}' (${stepKindSummary(registry.get(name).steps)}). Persisted copies update on the next rptc_persist.`
    },
    undefine(name) {
      registry.undefine(name)
      return (
        `Removed '${name}' from the live session.\n` +
        `If it was persisted, run rptc_persist (on explicit user command) to remove it from the preset file too.`
      )
    },
    async persist(args) {
      const fs = ctx.get('fs')
      if (!fs) throw new Error('fs service unavailable — cannot persist')
      const out = await persistService.persist({
        acknowledged: args.acknowledged,
        names: args.names,
        registryNames: registry.names(),
        specOf: (name) => registry.get(name),
      })
      return (
        `Persisted ${out.names.length} tool(s) into ${out.path}.\n` +
        (out.names.length === 0
          ? 'The persisted block is now empty — future RPTC sessions start clean.\n'
          : `Future RPTC sessions load: ${out.names.join(', ')}.\n`) +
        'This session is unaffected until it restarts.'
      )
    },
  }

  // The rptc service. Published inside the isolate realm, so a second session
  // mounting this preset gets its own instance and never collides.
  ctx.provide('rptc', {
    list() {
      return registry.names()
    },
    get(toolName) {
      return registry.get(toolName)
    },
    specs() {
      return registry.specs()
    },
    define(spec) {
      service.define(spec)
    },
    update(toolName, patch) {
      service.update(toolName, patch)
    },
    undefine(toolName) {
      service.undefine(toolName)
    },
  })

  // ── doctrine prompt sections ──────────────────────────────────────────────
  // rptc:headline renders at order -90 — immediately after the harness
  // identity, BEFORE the persona: the most visible slot in the prompt.
  ctx.systemPrompt.section(HEADLINE_SECTION)
  // rptc:rules carries the full doctrine at order 90, before tool guidance.
  ctx.systemPrompt.section(RULES_SECTION)

  // ── management tools ─────────────────────────────────────────────────────
  for (const definition of managementToolDefinitions(service)) {
    ctx.tools.register(definition)
  }
}

export default { name, inject, apply }
