// Static composition-shape tests for the shipped RPTC preset: the permanent
// structural invariants that keep the mode a superset with working
// solidification. Parses the real agent.cordis.yml with the loader's YAML
// dialect (JSON_SCHEMA + the !!js tag).
// Run: node test/composition.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const y = require('js-yaml')
const JsExpr = new y.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: (d) => ({ __jsExpr: d }) })
const dialect = y.JSON_SCHEMA.extend(JsExpr)

const composePath = fileURLToPath(new URL('../preset/agent.cordis.yml', import.meta.url))
const rows = y.load(readFileSync(composePath, 'utf8'), { schema: dialect })
assert.ok(Array.isArray(rows), 'agent.cordis.yml parses to a row list')
const byId = new Map(rows.map((r) => [r.id, r]))

// ── superset presentation ──────────────────────────────────────────────────
const presentation = byId.get('tool-presentation')
assert.ok(presentation, 'presentation row exists')
assert.equal(presentation.config.mode, 'both', 'mode is both (native + run_code) — the superset')

// ── solidification machinery ───────────────────────────────────────────────
const group = byId.get('rptc')
assert.ok(group, 'rptc group exists')
assert.equal(group.name, 'cordis:group')
assert.equal(group.group, true)
assert.equal(group.isolate.rptc, true, 'rptc service sits behind an isolate realm')
assert.ok(Array.isArray(group.config), 'group carries rows')
const core = group.config.find((r) => r.id === 'rptc-core')
assert.ok(core, 'rptc-core row exists')
assert.equal(core.name, './lib/rptc.plugin.js', 'core plugin is preset-local (zero bare imports)')

// ── persisted block markers ────────────────────────────────────────────────
const text = readFileSync(composePath, 'utf8')
assert.ok(text.includes('# ── RPTC persisted: begin ──'), 'persisted begin marker')
assert.ok(text.includes('# ── RPTC persisted: end ──'), 'persisted end marker')

// ── the traveling skill ────────────────────────────────────────────────────
const skillFs = byId.get('skill-filesystem')
assert.ok(skillFs, 'skill-filesystem row exists')
assert.ok(Array.isArray(skillFs.config.customSkillDirs) && skillFs.config.customSkillDirs.length === 1, 'customSkillDirs configured')
assert.ok(skillFs.config.customSkillDirs[0].__jsExpr.includes("new URL('skills/', baseUrl)"), 'skill dir resolves from the preset baseUrl')

// ── standard-mode rows are all still there (superset must not lose them) ───
for (const id of ['persona', 'agent-instructions', 'tool-bash', 'tool-pwsh', 'tool-fs', 'tool-fs-search', 'tool-jobs', 'tool-skill', 'tool-goal', 'planning', 'compaction', 'delegation', 'tool-ask-user', 'tool-todo', 'tool-web']) {
  assert.ok(byId.has(id), `standard/code row ${id} still present`)
}

// ── metadata ───────────────────────────────────────────────────────────────
const meta = y.load(readFileSync(fileURLToPath(new URL('../preset/preset.yml', import.meta.url)), 'utf8'))
assert.equal(meta.name, 'RPTC 模式')
assert.ok(meta.description.includes('全集'), 'description claims the superset')

console.log('all composition-shape checks passed')
