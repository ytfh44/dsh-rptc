// dsh-rptc engine tests: chain spec validation, reference resolution, nested
// dispatch execution, and the persisted-block round trip (including a
// re-parse of the modified composition with the loader's YAML dialect).
// Run: node test/engine.test.mjs

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { validateSpec, resolveArgs, compileChain } from '../preset/lib/chain.js'
import { emitYaml, replacePersistedBlock, parsePersistedIds, extractPersistedBlock, splicePersistedBlock } from '../preset/lib/persist-block.js'

const require = createRequire(import.meta.url)

// ── validateSpec ───────────────────────────────────────────────────────────

const GOOD_SPEC = {
  name: 'collect_commit_stats',
  description: 'summarize commits',
  parameters: { repo: { type: 'string' }, days: { type: 'integer', minimum: 1 } },
  output: { schema: { type: 'string' } },
  steps: [
    { tool: 'pwsh', args: { command: 'git -C $params.repo log --since="$params.days days ago"' } },
    { tool: 'read_file', args: { path: '$1.stdout' } },
  ],
}

assert.deepEqual(validateSpec(GOOD_SPEC), [], 'good spec passes')

assert.ok(validateSpec({ ...GOOD_SPEC, name: 'Bad-Name' }).length > 0, 'bad name rejected')
assert.ok(validateSpec({ ...GOOD_SPEC, steps: [] }).length > 0, 'empty steps rejected')
assert.ok(validateSpec({ ...GOOD_SPEC, steps: [{ tool: 'a', args: { x: '$2.field' } }] }).length > 0, 'forward step ref rejected')
assert.ok(validateSpec({ ...GOOD_SPEC, steps: [GOOD_SPEC.steps[0], { tool: 'b', args: { x: '$1.y' } }] }).length === 0, 'backward ref ok')

// ── program steps (full run_code inside a solidified tool) ────────────────
const PROG_STEP = { program: 'const out = await tools.read_file({ path: $params.path }); return out.lines.length' }
assert.deepEqual(validateSpec({ ...GOOD_SPEC, steps: [PROG_STEP] }), [], 'program step passes')
assert.deepEqual(
  validateSpec({ ...GOOD_SPEC, steps: [{ tool: 'pwsh', args: {} }, PROG_STEP] }),
  [],
  'mixed tool+program chain passes',
)
assert.ok(validateSpec({ ...GOOD_SPEC, steps: [{ program: '   ' }] }).length > 0, 'blank program rejected')
assert.ok(validateSpec({ ...GOOD_SPEC, steps: [{ tool: 'a', program: 'x' }] }).length > 0, 'tool+program in one step rejected')
assert.ok(validateSpec({ ...GOOD_SPEC, steps: [{ args: {} }] }).length > 0, 'step with neither tool nor program rejected')
assert.ok(validateSpec({ ...GOOD_SPEC, steps: [{ program: 'return $2.x' }] }).length > 0, 'forward step ref inside program rejected')
assert.deepEqual(validateSpec({ ...GOOD_SPEC, steps: [{ tool: 'pwsh', args: {} }, { program: 'return $1.stdout' }] }), [], 'backward ref inside program ok')

// ── resolveArgs ────────────────────────────────────────────────────────────

const results = [{ stdout: 'file-a\nfile-b\n' }, { title: 'Hi', count: 3 }]
assert.equal(resolveArgs('$params.repo', { repo: '/r' }, results), '/r', 'whole $params ref')
assert.equal(resolveArgs('$2.title', {}, results), 'Hi', 'whole step ref with field')
assert.equal(resolveArgs('$1', {}, results), results[0], 'whole step ref')
assert.deepEqual(resolveArgs('$1.stdout', {}, results), 'file-a\nfile-b\n', 'step ref string')
assert.equal(resolveArgs('git -C $params.repo log', { repo: '/r' }, results), 'git -C /r log', 'embedded ref')
assert.equal(resolveArgs('n=$2.count', {}, results), 'n=3', 'embedded non-string ref JSON-stringified')
assert.deepEqual(
  resolveArgs({ a: 1, b: ['$params.x', '$1.stdout'], c: { d: 'lit' } }, { x: 'X' }, results),
  { a: 1, b: ['X', 'file-a\nfile-b\n'], c: { d: 'lit' } },
  'nested resolution',
)
assert.throws(() => resolveArgs('$params.missing', {}, results), /is missing/, 'missing param ref throws')
assert.throws(() => resolveArgs('$9.x', {}, results), /has not run yet/, 'out-of-range step ref throws')
assert.throws(() => resolveArgs('$1.nope', {}, results), /does not exist/, 'missing step field throws')

// ── compileChain + nested dispatch execution ───────────────────────────────

const calls = []
const fakeCtx = {
  tools: {
    async execute(input) {
      calls.push(input)
      if (input.name === 'boom') {
        return { isError: true, error: { message: 'kaboom' }, content: [] }
      }
      if (input.name === 'ctx_defer') {
        return { isError: false, value: 'v', content: [], additionalContexts: [{ kind: 'text', text: 'deferred' }] }
      }
      const value = {
        out: `${input.name}:${JSON.stringify(input.arguments)}`,
        stdout: input.name === 'pwsh' ? 'git-log-output' : undefined,
      }
      return { isError: false, value, content: [] }
    },
  },
}
const exec = {
  callId: 'call-1',
  token: Symbol('token'),
  signal: new AbortController().signal,
  agent: { id: 'agent-1' },
  deferContext(c) { this.deferred = [...(this.deferred ?? []), c] },
}

const chain = compileChain(fakeCtx, GOOD_SPEC)
assert.equal(chain.name, 'collect_commit_stats')
const value = await chain.execute({ repo: '/repo', days: 7 }, exec)
assert.equal(value.out, 'read_file:{"path":"git-log-output"}', 'chained value flows')
assert.equal(calls.length, 2, 'two nested dispatches')
assert.equal(calls[0].parent, exec.token, 'nested dispatch carries parent token')
assert.equal(calls[0].signal, exec.signal, 'signal forwarded')
assert.equal(calls[0].agent, exec.agent, 'agent forwarded')
assert.ok(calls[0].callId.startsWith('call-1:rptc:'), 'step call ids are namespaced')

// error propagation names the failing step
const badSpec = { ...GOOD_SPEC, steps: [{ tool: 'boom', args: {} }] }
await assert.rejects(compileChain(fakeCtx, badSpec).execute({}, exec), /step 1 \(boom\) failed: kaboom/, 'step failure surfaces')

// additionalContexts are deferred onto the outer execution
const deferSpec = { ...GOOD_SPEC, steps: [{ tool: 'ctx_defer', args: {} }] }
const exec2 = { ...exec, deferred: [] }
await compileChain(fakeCtx, deferSpec).execute({}, exec2)
assert.equal(exec2.deferred.length, 1, 'nested contexts deferred')

// ── persisted-block round trip ─────────────────────────────────────────────

const src = readFileSync(fileURLToPath(new URL('../preset/agent.cordis.yml', import.meta.url)), 'utf8')
const specA = GOOD_SPEC
const specB = {
  name: 'fetch_title',
  description: 'fetch a title',
  steps: [{ tool: 'web_fetch_exa', args: { urls: ['$params.url'] } }],
}
const updated = replacePersistedBlock(src, [specA, specB])
assert.ok(updated.includes('# ── RPTC persisted: begin ──'), 'marker kept')
assert.deepEqual(parsePersistedIds(updated), ['collect_commit_stats', 'fetch_title'], 'ids parsed back')
assert.equal(updated.slice(0, 400), src.slice(0, 400), 'file head untouched')
assert.ok(updated.includes('name: "./lib/rptc-tool.js"'), 'factory row present')

// the modified file must still parse with the loader dialect (JSON_SCHEMA + js tag)
const y = require('js-yaml')
const JsExpr = new y.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: (d) => ({ __jsExpr: d }) })
const dialect = y.JSON_SCHEMA.extend(JsExpr)
const parsed = y.load(updated, { schema: dialect })
assert.ok(Array.isArray(parsed), 'modified composition parses')
const persistedRows = parsed.filter((r) => r.id.startsWith('rptc-tool-'))
assert.equal(persistedRows.length, 2, 'persisted rows parsed')
assert.deepEqual(persistedRows[0].config.spec, specA, 'spec round-trips exactly')

// empty snapshot clears the block, still parses
const cleared = replacePersistedBlock(updated, [])
assert.deepEqual(parsePersistedIds(cleared), [], 'block cleared')
y.load(cleared, { schema: dialect })

// emitYaml sanity on nested structures
const em = emitYaml({ a: [1, 2, 3], b: { c: 'x', d: [ { e: 1 }, { e: 2 } ] } }, 0, false)
assert.ok(em.includes('a: [1,2,3]'), 'inline scalar array')
assert.ok(em.includes('- e: 1'), 'block array of objects')

// extractPersistedBlock round trip (upgrade merge)
const block = extractPersistedBlock(updated)
assert.ok(block.startsWith('# ── RPTC persisted: begin ──'), 'extract keeps markers')

// install-time merge path: fresh file with its own empty markers + kept block
const merged = splicePersistedBlock(src, block)
assert.deepEqual(parsePersistedIds(merged), ['collect_commit_stats', 'fetch_title'], 'merged file keeps ids')
assert.equal(merged.match(/# ── RPTC persisted: begin ──/g).length, 1, 'merge does not duplicate markers')
y.load(merged, { schema: dialect })

console.log('all engine tests passed')
