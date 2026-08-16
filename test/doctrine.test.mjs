// Doctrine invariants: the prompt sections' essential properties, tested
// directly on the exported constants — no harness, no mounting. These pin
// the single source the plugin registers and the render test assembles.
// Run: node test/doctrine.test.mjs
import assert from 'node:assert/strict'
import { HEADLINE_SECTION, RULES_SECTION, PERSONA_TEXT } from '../preset/lib/doctrine.js'

// ── ordering slots ─────────────────────────────────────────────────────────
assert.equal(HEADLINE_SECTION.order, -90, 'headline: after identity (-100), before persona (0)')
assert.equal(RULES_SECTION.order, 90, 'rules: before tool guidance (100-199)')
assert.ok(HEADLINE_SECTION.order < 0 && RULES_SECTION.order >= 90, 'headline strictly more visible than rules')

// ── headline: the capability billboard ─────────────────────────────────────
const h = HEADLINE_SECTION.text
assert.ok(h.startsWith('# RPTC'), 'headline leads with the mode identity')
assert.ok(h.includes('superset of standard mode and PTC'), 'superset claim')
assert.ok(h.includes('SOLIDIFY'), 'solidification directive')
assert.ok(h.includes('$params.*'), 'parameterization vocabulary')
assert.ok(h.includes('{program:'), 'full run_code program steps advertised')
assert.ok(h.includes('rptc_define') && h.includes('rptc_persist'), 'management tools named')
assert.ok(h.includes('explicit user command'), 'persistence gate on the user')
assert.ok(h.includes('acknowledged: true'), 'ack requirement stated')
assert.ok(h.length < 1000, `headline stays scannable (${h.length} chars)`)

// ── rules: the full doctrine ───────────────────────────────────────────────
const r = RULES_SECTION.text
assert.ok(r.includes('TL;DR'), 'rules open with a TL;DR')
assert.ok(r.includes('PROGRAM STEPS'), 'program-step guidance present')
assert.ok(r.includes('ToolCallError'), 'error-recovery vocabulary present')
assert.ok(r.includes('explicitly commands'), 'persistence gating language')
assert.ok(r.includes('acknowledged: true'), 'ack requirement restated')

// ── persona carries the mode identity and the loop ─────────────────────────
assert.ok(PERSONA_TEXT.includes('You are an RPTC agent'), 'persona identity')
assert.ok(PERSONA_TEXT.includes('SOLIDIFY'), 'persona carries the solidification directive')
assert.ok(PERSONA_TEXT.includes('rptc_persist'), 'persona names the gate')

// ── the composition's persona row stays in sync with the single source ─────
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const y = require('js-yaml')
const JsExpr = new y.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: (d) => ({ __jsExpr: d }) })
const rows = y.load(readFileSync(fileURLToPath(new URL('../preset/agent.cordis.yml', import.meta.url)), 'utf8'), { schema: y.JSON_SCHEMA.extend(JsExpr) })
const personaRow = rows.find((row) => row.id === 'persona')
assert.ok(personaRow, 'persona row exists')
const yamlText = personaRow.config.text.replace(/\s+/g, ' ').trim()
const sourceText = PERSONA_TEXT.replace(/\s+/g, ' ').trim()
assert.equal(yamlText, sourceText, 'agent.cordis.yml persona text equals the doctrine single source (whitespace-normalized)')

console.log('all doctrine checks passed')
