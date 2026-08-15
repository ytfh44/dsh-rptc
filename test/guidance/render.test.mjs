// Deterministic guidance-render tests: the RPTC doctrine must actually reach
// an assembled system prompt — section present at the right order, tool
// schemas present with the gating language, persona carrying the mode
// identity. No model involved.
// Run: node test/guidance/render.test.mjs
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { bootHarness, renderPrompt } from './harness.mjs'

const h = await bootHarness({
  compose: `# guidance-render test preset: the RPTC guidance rows
- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    text: >-
      You are an RPTC agent powered by the {{model}} model. Your working directory is {{cwd}}.

      RPTC — Reusable Program-Tool Composition — is the superset mode: everything standard mode (native tool calls) and PTC mode (run_code programs) can do, you can do, plus tool solidification. Single-step work: call the native tool directly. Multi-step mechanical flows: chain tools in one run_code program. SOLIDIFY: the moment a chain recurs or you foresee reuse, freeze it into one reusable tool with rptc_define instead of re-writing the chain — this is the core value of this mode. Persistence is gated on explicit user command: only rptc_persist (which requires acknowledged: true) writes tools into the preset composition, affecting every future session.
- id: rptc
  name: cordis:group
  group: true
  isolate:
    rptc: true
  config:
    - id: rptc-core
      name: './lib/rptc.plugin.js'
`,
  libJunction: fileURLToPath(new URL('../../preset/lib/', import.meta.url)),
})

await h.mountView()
const { root, agent, signal } = h

// a marker section in the tool-guidance zone (order 100): the doctrine
// (order 90) must render BEFORE it, pinning the relative ordering
root.systemPrompt.section({
  name: 'probe:tool-guidance',
  order: 100,
  text: 'TOOL-GUIDANCE-MARKER',
})
// the agent loop registers these; the harness must too for renderPrompt
root.systemPrompt.variable('model', () => 'test-model')
root.systemPrompt.variable('cwd', () => 'C:\\probe')

// ── the doctrine section ───────────────────────────────────────────────────
const assembly = await root.systemPrompt.assemble({ scope: agent })
const rules = assembly.sections.find((s) => s.name === 'rptc:rules')
assert.ok(rules, 'rptc:rules section registered')
assert.ok(rules.text.includes('SOLIDIFY'), 'doctrine carries the solidification directive')
assert.ok(rules.text.includes('$params.'), 'doctrine teaches parameter references')
assert.ok(rules.text.includes('rptc_persist'), 'doctrine names the persist tool')
assert.ok(rules.text.includes('explicitly commands'), 'doctrine gates persistence on the user')
assert.ok(rules.text.includes('acknowledged: true'), 'doctrine names the ack requirement')

const persona = assembly.sections.find((s) => s.name.includes('persona'))
assert.ok(persona, 'persona section present')
assert.ok(persona.text.includes('RPTC'), 'persona carries the mode identity')

// the assembled prompt actually contains both, doctrine before tool guidance
const rendered = renderPrompt(assembly)
assert.ok(rendered.includes('Reusable Program-Tool Composition'), 'assembled prompt contains the doctrine')
assert.ok(rendered.indexOf('TOOL-GUIDANCE-MARKER') > rendered.indexOf('Reusable Program-Tool Composition'), 'doctrine renders before tool-guidance sections')

// ── tool schemas reach the model ───────────────────────────────────────────
const schemas = root.tools.schemas(agent)
const byName = new Map(schemas.map((s) => [s.name, s]))
for (const name of ['rptc_list', 'rptc_define', 'rptc_update', 'rptc_undefine', 'rptc_persist']) {
  assert.ok(byName.has(name), `schema for ${name} visible`)
}
const persist = byName.get('rptc_persist')
assert.ok(persist.description.includes('explicitly commands'), 'persist description gates on explicit user command')
assert.ok(persist.description.includes('acknowledged'), 'persist description names the ack parameter')
const ack = persist.parameters.properties.acknowledged
assert.equal(ack.const, true, 'acknowledged is a const:true parameter')
assert.ok(persist.parameters.required.includes('acknowledged'), 'acknowledged is required')

const define = byName.get('rptc_define')
assert.ok(define.parameters.required.includes('steps'), 'define requires steps')
assert.ok(define.description.includes('$params.'), 'define description teaches references')

// execution gate: persist without ack must be rejected by the tool itself
const ungated = await root.tools.execute({
  callId: 'render:noack', name: 'rptc_persist', arguments: {}, signal, agent,
})
assert.equal(ungated.isError, true, 'persist without ack is rejected')
assert.ok(ungated.error.message.includes('acknowledged'), 'rejection names the requirement')

console.log('all guidance-render checks passed')
rmSync(h.tempRoot, { recursive: true, force: true })
process.exit(0)
