// Deterministic guidance-render tests: the RPTC doctrine must actually reach
// an assembled system prompt — section present at the right order, tool
// schemas present with the gating language, persona carrying the mode
// identity. No model involved.
// Run: node test/guidance/render.test.mjs
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { bootHarness, renderPrompt } from './harness.mjs'
import { PERSONA_TEXT } from '../../preset/lib/doctrine.js'

const personaYaml = PERSONA_TEXT.split('\n').map((line) => `      ${line}`).join('\n')
const h = await bootHarness({
  compose: `# guidance-render test preset: the RPTC guidance rows
- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    text: |-
${personaYaml}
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

// ── the doctrine sections ──────────────────────────────────────────────────
const assembly = await root.systemPrompt.assemble({ scope: agent })
const headline = assembly.sections.find((s) => s.name === 'rptc:headline')
assert.ok(headline, 'rptc:headline section registered')
assert.ok(headline.text.includes('CAPABILITIES'), 'headline is a capability billboard')
assert.ok(headline.text.includes('SOLIDIFY'), 'headline carries the solidification directive')
assert.ok(headline.text.includes('{program:'), 'headline advertises full run_code program steps')
assert.ok(headline.text.includes('acknowledged: true'), 'headline states the persistence gate')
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

// the assembled prompt renders headline BEFORE persona BEFORE tool guidance
const rendered = renderPrompt(assembly)
assert.ok(rendered.includes('Reusable Program-Tool Composition'), 'assembled prompt contains the doctrine')
const idxHeadline = rendered.indexOf('CAPABILITIES (read first)')
const idxPersona = rendered.indexOf('You are an RPTC agent')
const idxGuidance = rendered.indexOf('TOOL-GUIDANCE-MARKER')
assert.ok(idxHeadline !== -1 && idxPersona !== -1 && idxGuidance !== -1, 'all anchors present')
assert.ok(idxHeadline < idxPersona, 'headline renders before the persona (most visible slot)')
assert.ok(idxPersona < idxGuidance, 'persona renders before tool guidance')
assert.ok(rendered.indexOf('TOOL-GUIDANCE-MARKER') > rendered.indexOf('SOLIDIFY'), 'doctrine renders before tool-guidance sections')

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
