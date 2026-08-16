// Reference-resolution invariants: the $params/$n semantics in isolation.
// Run: node test/refs.test.mjs
import assert from 'node:assert/strict'
import { resolveArgs, walkRefs, getByPath } from '../preset/lib/refs.js'

const results = [{ stdout: 'file-a\nfile-b\n' }, { title: 'Hi', count: 3 }]

// ── whole-value references ─────────────────────────────────────────────────
assert.equal(resolveArgs('$params.repo', { repo: '/r' }, results), '/r', 'whole $params ref')
assert.equal(resolveArgs('$params.a.b', { a: { b: 5 } }, results), 5, 'dotted $params path')
assert.equal(resolveArgs('$2.title', {}, results), 'Hi', 'whole step ref with field')
assert.deepEqual(resolveArgs('$1', {}, results), results[0], 'whole step ref')
assert.equal(resolveArgs('$1.stdout', {}, results), 'file-a\nfile-b\n', 'step field string')
assert.equal(resolveArgs('plain', {}, results), 'plain', 'literal passthrough')
assert.equal(resolveArgs(42, {}, results), 42, 'number literal')
assert.equal(resolveArgs(null, {}, results), null, 'null literal')

// ── embedded references ────────────────────────────────────────────────────
assert.equal(resolveArgs('git -C $params.repo log', { repo: '/r' }, results), 'git -C /r log', 'embedded ref')
assert.equal(resolveArgs('n=$2.count', {}, results), 'n=3', 'embedded non-string ref JSON-stringified')
assert.equal(resolveArgs('a $1.stdout b', {}, results), 'a file-a\nfile-b\n b', 'embedded step ref')
assert.deepEqual(
  resolveArgs({ a: 1, b: ['$params.x', '$1.stdout'], c: { d: 'lit' } }, { x: 'X' }, results),
  { a: 1, b: ['X', 'file-a\nfile-b\n'], c: { d: 'lit' } },
  'nested resolution',
)

// ── failure modes ──────────────────────────────────────────────────────────
assert.throws(() => resolveArgs('$params.missing', {}, results), /is missing/, 'missing param ref throws')
assert.throws(() => resolveArgs('$9.x', {}, results), /has not run yet/, 'out-of-range step ref throws')
assert.throws(() => resolveArgs('$1.nope', {}, results), /does not exist/, 'missing step field throws')
assert.throws(() => resolveArgs('x $params.nope y', {}, results), /is missing/, 'missing embedded param throws')
assert.throws(() => resolveArgs('$params.x', {}, results), /is missing/, 'missing even at zero results')

// ── walkRefs: token discovery ──────────────────────────────────────────────
const tokens = []
walkRefs({ a: '$params.x', b: ['$1', 'pre $2.title post'], c: 'plain' }, (ref) => tokens.push(ref))
assert.deepEqual(tokens, ['$params.x', '$1', '$2.title'], 'walkRefs finds whole + embedded tokens')
walkRefs('no refs here', (ref) => tokens.push(`unexpected:${ref}`))
assert.equal(tokens.length, 3, 'plain text yields no tokens')

// ── getByPath edges ────────────────────────────────────────────────────────
assert.equal(getByPath({ a: { b: 1 } }, 'a.b'), 1, 'nested lookup')
assert.equal(getByPath({ a: { b: 1 } }, 'a.c'), undefined, 'missing key')
assert.equal(getByPath(null, 'a'), undefined, 'null root')
assert.equal(getByPath([1, 2], '1'), 2, 'array index path')

console.log('all refs checks passed')
