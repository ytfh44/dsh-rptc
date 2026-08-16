// Registry lifecycle invariants — the whole RPTC loop with injected seams,
// no harness. Run: node test/registry.test.mjs
import assert from 'node:assert/strict'
import { createSolidifiedRegistry, stepKindSummary } from '../preset/lib/registry.js'

const VALID = {
  name: 'my_tool',
  description: 'd',
  steps: [{ tool: 'read_file', args: { path: '$params.path' } }],
}

function setup({ visible = ['read_file', 'other_tool'], existing = [] } = {}) {
  const compiled = []
  const disposals = []
  const registers = []
  const toolExists = (name) => visible.includes(name) || existing.includes(name)
  const registry = createSolidifiedRegistry({
    compile: (spec) => {
      compiled.push(spec)
      return { name: spec.name }
    },
    register: (def) => {
      registers.push(def)
      let disposed = false
      return () => {
        assert.equal(disposed, false, 'disposer runs exactly once')
        disposed = true
        disposals.push(def.name)
      }
    },
    toolExists,
  })
  return { registry, compiled, registers, disposals }
}

// ── define ─────────────────────────────────────────────────────────────────
{
  const { registry, compiled, registers } = setup()
  assert.equal(registry.define(VALID), 'my_tool')
  assert.equal(compiled.length, 1, 'compile called once')
  assert.equal(registers.length, 1, 'register called once')
  assert.deepEqual(registry.names(), ['my_tool'])
  assert.deepEqual(registry.get('my_tool'), VALID, 'spec retrievable')
  assert.equal(registry.has('my_tool'), true)
}

// ── define rejections ──────────────────────────────────────────────────────
{
  const { registry } = setup()
  registry.define(VALID)
  assert.throws(() => registry.define({ ...VALID, description: 'dup' }), /already a solidified tool/, 'duplicate rejected')
}
{
  const { registry } = setup({ existing: ['my_tool'] })
  assert.throws(() => registry.define(VALID), /conflicts with an existing tool/, 'name occupied by another tool rejected')
}
{
  const { registry } = setup({ visible: ['read_file'] })
  assert.throws(
    () => registry.define({ ...VALID, steps: [{ tool: 'ghost', args: {} }, { tool: 'read_file', args: {} }] }),
    /step 1 references 'ghost', which is not a visible tool/,
    'unknown step tool rejected with step attribution',
  )
}
{
  const { registry } = setup()
  assert.throws(() => registry.define({ ...VALID, steps: [] }), /invalid chain spec/, 'invalid spec rejected')
  assert.equal(registry.names().length, 0, 'nothing registered on rejection')
}

// ── update ─────────────────────────────────────────────────────────────────
{
  const { registry, registers, disposals, compiled } = setup()
  registry.define(VALID)
  registry.update('my_tool', { description: 'updated', steps: [{ tool: 'other_tool', args: {} }] })
  assert.equal(registers.length, 2, 're-registered once')
  assert.deepEqual(disposals, ['my_tool'], 'old disposer ran')
  assert.equal(registry.get('my_tool').description, 'updated', 'patch applied')
  assert.equal(registry.get('my_tool').steps.length, 1, 'steps replaced')
  assert.equal(compiled[1].steps[0].tool, 'other_tool', 'new spec compiled')
  assert.throws(() => registry.update('nope', {}), /not a live solidified tool/, 'unknown name rejected')
  assert.throws(
    () => registry.update('my_tool', { steps: [] }),
    /invalid chain spec/,
    'invalid merged spec rejected without touching the live tool',
  )
  assert.equal(registry.get('my_tool').description, 'updated', 'failed update left the tool intact')
}

// ── undefine ───────────────────────────────────────────────────────────────
{
  const { registry, disposals } = setup()
  registry.define(VALID)
  registry.undefine('my_tool')
  assert.deepEqual(disposals, ['my_tool'], 'disposer ran')
  assert.equal(registry.has('my_tool'), false)
  assert.throws(() => registry.undefine('my_tool'), /not a live solidified tool/, 'double undefine rejected')
  assert.throws(() => registry.undefine('ghost'), /not a live solidified tool/, 'unknown undefine rejected')
}

// ── presentation ───────────────────────────────────────────────────────────
{
  const { registry } = setup()
  registry.define(VALID)
  registry.define({ name: 'b_tool', description: 'd', steps: [{ program: 'return 1' }] })
  assert.deepEqual(registry.names(), ['b_tool', 'my_tool'], 'names sorted')
  assert.equal(registry.specs().length, 2, 'specs listed')
}

// ── stepKindSummary ────────────────────────────────────────────────────────
assert.equal(stepKindSummary([{ tool: 'a', args: {} }]), '1 step')
assert.equal(stepKindSummary([{ tool: 'a', args: {} }, { tool: 'b', args: {} }]), '2 steps')
assert.equal(stepKindSummary([{ program: 'x' }]), '1 program step')
assert.equal(stepKindSummary([{ program: 'x' }, { program: 'y' }]), '2 program steps')
assert.equal(stepKindSummary([{ tool: 'a', args: {} }, { program: 'x' }]), '2 steps (1 tool, 1 program)')

console.log('all registry checks passed')
