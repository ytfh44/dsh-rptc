// C2 invariants: the program preamble is deterministic, index-correct, and
// injection-proof — crafted parameter values can never escape the JSON
// literals into executable code. Run: node test/program-preamble.test.mjs
import assert from 'node:assert/strict'
import { buildProgramPreamble, composeProgram } from '../preset/lib/program-preamble.js'

// ── determinism & exact shape ──────────────────────────────────────────────
const p1 = buildProgramPreamble({ repo: '/r', days: 7 }, [{ stdout: 'a\nb\n' }, { n: 3 }])
assert.equal(
  p1,
  'const $params = {"repo":"/r","days":7};\nconst $1 = {"stdout":"a\\nb\\n"};\nconst $2 = {"n":3};',
  'exact deterministic output',
)
assert.equal(buildProgramPreamble({ repo: '/r', days: 7 }, [{ stdout: 'a\nb\n' }, { n: 3 }]), p1, 'byte-identical on repeat')

// ── index mapping & empties ────────────────────────────────────────────────
assert.equal(buildProgramPreamble({}, []), 'const $params = {};', 'no results -> no $n lines')
assert.equal(buildProgramPreamble(undefined, []), 'const $params = {};', 'undefined params -> {}')
assert.ok(buildProgramPreamble({}, [1]).includes('const $1 = 1;'), 'results[0] is $1')
assert.ok(buildProgramPreamble({}, [1, 2, 3]).includes('const $3 = 3;'), 'results[2] is $3')
assert.ok(buildProgramPreamble({}, [undefined]).includes('const $1 = null;'), 'undefined result normalizes to null')

// ── injection safety: the preamble evaluates with NO side effects ──────────
const evil = {
  quote: '"; process.exit(1); //',
  backtick: '`; globalThis.PWNED = 1; //',
  dollar: '${globalThis.PWNED = 1}',
  newline: 'line1\nprocess.exit(2);\nline2',
  close: ']}); process.exit(3); /*',
}
const p2 = buildProgramPreamble({ x: evil }, [{ y: evil }])
// evaluating the preamble inside a sandboxed function must yield the exact
// values and must NOT have run any injected code
const fn = new Function(`${p2}\nreturn (v) => [v, $params, $1]`)
const captured = fn()({ probe: true })
assert.deepEqual(captured[1], { x: evil }, 'params reach the body verbatim')
assert.deepEqual(captured[2], { y: evil }, 'step result reaches the body verbatim')
assert.equal(typeof globalThis.PWNED, 'undefined', 'no injected code executed')

// unicode line separators must not break the literal
const tricky = { s: 'a\u2028b\u2029c' }
const p3 = buildProgramPreamble(tricky, [])
const fn3 = new Function(`${p3}\nreturn $params`)
assert.deepEqual(fn3(), tricky, 'line separators survive embedding')

// ── composeProgram ─────────────────────────────────────────────────────────
const full = composeProgram('return $params.v', { v: 1 }, [])
assert.ok(full.startsWith('const $params = {"v":1};'), 'preamble first')
assert.ok(full.endsWith('\n\nreturn $params.v'), 'body last, blank line between')

console.log('all program-preamble checks passed')
