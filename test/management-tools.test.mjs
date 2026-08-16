// Management-tool invariants: schema shapes, gating language, and delegation
// to the injected service — no registry, no harness. Run:
// node test/management-tools.test.mjs
import assert from 'node:assert/strict'
import { managementToolDefinitions, buildListReport } from '../preset/lib/management-tools.js'

// ── schema invariants ──────────────────────────────────────────────────────
const defs = managementToolDefinitions({
  list: async () => '',
  define: async () => '',
  update: async () => '',
  undefine: async () => '',
  persist: async () => '',
})
const byName = new Map(defs.map((d) => [d.name, d]))
for (const name of ['rptc_list', 'rptc_define', 'rptc_update', 'rptc_undefine', 'rptc_persist']) {
  assert.ok(byName.has(name), `${name} defined`)
  assert.equal(byName.get(name).output.schema.type, 'string', `${name} renders text`)
  assert.equal(byName.get(name).parameters.type, 'object', `${name} parameters are an object schema`)
}

const persist = byName.get('rptc_persist')
assert.ok(persist.description.includes('explicitly commands'), 'persist gating language in description')
assert.ok(persist.description.includes('acknowledged: true'), 'ack named in description')
assert.ok(persist.parameters.required.includes('acknowledged'), 'ack required')
assert.equal(persist.parameters.properties.acknowledged.const, true, 'ack is const: true')

const define = byName.get('rptc_define')
assert.deepEqual(define.parameters.required, ['name', 'description', 'steps'], 'define required fields')
assert.ok(define.description.includes('{program:'), 'define advertises program steps')

// ── delegation ─────────────────────────────────────────────────────────────
const calls = []
const svc = {
  list: async () => 'LIST',
  define: async (spec) => (calls.push(['define', spec]), 'DEFINED'),
  update: async (name, patch) => (calls.push(['update', name, patch]), 'UPDATED'),
  undefine: async (name) => (calls.push(['undefine', name]), 'UNDEFINED'),
  persist: async (args) => (calls.push(['persist', args]), 'PERSISTED'),
}
const live = managementToolDefinitions(svc)
assert.equal(await live[0].execute({}), 'LIST', 'list delegates')
assert.equal(await live[1].execute({ name: 't', description: 'd', steps: [] }), 'DEFINED')
assert.equal(await live[2].execute({ name: 't', description: 'x' }), 'UPDATED')
assert.equal(await live[3].execute({ name: 't' }), 'UNDEFINED')
assert.equal(await live[4].execute({ acknowledged: true }), 'PERSISTED')
assert.deepEqual(calls[0], ['define', { name: 't', description: 'd', steps: [] }], 'define passes the spec')
assert.deepEqual(calls[1], ['update', 't', { name: 't', description: 'x' }], 'update passes name + patch')
assert.deepEqual(calls[2], ['undefine', 't'], 'undefine passes the name')
assert.deepEqual(calls[3], ['persist', { acknowledged: true }], 'persist passes its args')

// ── list report ────────────────────────────────────────────────────────────
{
  const spec = { steps: [{ tool: 'a', args: {} }, { program: 'x' }], description: 'mixed' }
  const empty = buildListReport({ names: [], specOf: () => undefined, diskIds: [], toolExists: () => false })
  assert.ok(empty.includes('0 managed live'), 'empty report')
  const full = buildListReport({
    names: ['a_tool'],
    specOf: (n) => (n === 'a_tool' ? spec : undefined),
    diskIds: ['a_tool', 'old_tool'],
    toolExists: (n) => n === 'old_tool',
  })
  assert.ok(full.includes('a_tool (2 steps (1 tool, 1 program)) — mixed'), 'step kinds reported')
  assert.ok(full.includes('persisted: yes'), 'persisted flag')
  assert.ok(full.includes('From the persisted block (factory rows):'), 'factory section present')
  assert.ok(full.includes('old_tool (live)'), 'factory row live classification')
  const notLive = buildListReport({ names: [], specOf: () => undefined, diskIds: ['old_tool'], toolExists: () => false })
  assert.ok(notLive.includes('(not loaded — will load for new sessions)'), 'factory row not-live classification')
}

console.log('all management-tools checks passed')
