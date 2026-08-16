// Persistence-service invariants: the gate, the snapshot, the version
// guard — all against a fake fs. Run: node test/persist-service.test.mjs
import assert from 'node:assert/strict'
import { createPersistService } from '../preset/lib/persist-service.js'
import { BEGIN_MARKER, END_MARKER } from '../preset/lib/persist-block.js'

const COMPOSITION = '# head\n\n# ── RPTC persisted: begin ──\n# ── RPTC persisted: end ──\n'

function fakeFs({ text = COMPOSITION, version = 7, missing = false } = {}) {
  const writes = []
  return {
    writes,
    fs: {
      async resolve(path) {
        return { targetKey: `k:${path}` }
      },
      async stat() {
        return missing ? undefined : { version }
      },
      async readText() {
        return text
      },
      async writeText(target, content, expected) {
        writes.push({ target, content, expected })
      },
    },
  }
}

const SPEC = { name: 'grep_lines', description: 'd', steps: [{ tool: 'read_file', args: {} }] }

// ── the gate ───────────────────────────────────────────────────────────────
{
  const { fs } = fakeFs()
  const svc = createPersistService({ fs, compositionPath: '/p/agent.cordis.yml' })
  await assert.rejects(
    svc.persist({ acknowledged: false, registryNames: [], specOf: () => undefined }),
    /acknowledged: true/,
    'persist without ack rejected',
  )
  await assert.rejects(
    svc.persist({ acknowledged: undefined, registryNames: [], specOf: () => undefined }),
    /acknowledged: true/,
    'missing ack rejected',
  )
}

// ── snapshot + version guard + atomic write ────────────────────────────────
{
  const { fs, writes } = fakeFs()
  const svc = createPersistService({ fs, compositionPath: '/p/agent.cordis.yml' })
  const out = await svc.persist({ acknowledged: true, registryNames: ['grep_lines'], specOf: (n) => (n === 'grep_lines' ? SPEC : undefined) })
  assert.deepEqual(out, { path: '/p/agent.cordis.yml', names: ['grep_lines'] })
  assert.equal(writes.length, 1, 'exactly one write')
  assert.equal(writes[0].target.targetKey, 'k:/p/agent.cordis.yml', 'writes the resolved target')
  assert.deepEqual(writes[0].expected, { kind: 'replaceIfVersion', version: 7 }, 'version-guarded atomic write')
  assert.ok(writes[0].content.includes(BEGIN_MARKER) && writes[0].content.includes(END_MARKER), 'block markers kept')
  assert.ok(writes[0].content.includes('rptc-tool-grep_lines'), 'row written')
  assert.ok(writes[0].content.startsWith('# head'), 'file head untouched')
}

// ── names filter; unknown name errors before any write ─────────────────────
{
  const { fs, writes } = fakeFs()
  const svc = createPersistService({ fs, compositionPath: '/p/agent.cordis.yml' })
  await assert.rejects(
    svc.persist({ acknowledged: true, names: ['ghost'], registryNames: [], specOf: () => undefined }),
    /'ghost' is not a live solidified tool/,
    'unknown name rejected',
  )
  assert.equal(writes.length, 0, 'no write on failure')
}

// ── empty registry clears the block ────────────────────────────────────────
{
  const { fs, writes } = fakeFs()
  const svc = createPersistService({ fs, compositionPath: '/p/agent.cordis.yml' })
  const out = await svc.persist({ acknowledged: true, registryNames: [], specOf: () => undefined })
  assert.deepEqual(out.names, [], 'cleared')
  assert.ok(!writes[0].content.includes('rptc-tool-'), 'no rows remain')
}

// ── missing composition ─────────────────────────────────────────────────────
{
  const { fs } = fakeFs({ missing: true })
  const svc = createPersistService({ fs, compositionPath: '/p/agent.cordis.yml' })
  await assert.rejects(svc.persist({ acknowledged: true, registryNames: [], specOf: () => undefined }), /not found/, 'missing file reported')
}

// ── persistedIds: parse, and tolerate I/O failure ──────────────────────────
{
  const { fs } = fakeFs({ text: `# x\n${BEGIN_MARKER}\n- id: "rptc-tool-a"\n- id: "rptc-tool-b"\n${END_MARKER}\n` })
  const svc = createPersistService({ fs, compositionPath: '/p/agent.cordis.yml' })
  assert.deepEqual(await svc.persistedIds(), ['a', 'b'], 'ids parsed')
  const broken = createPersistService({ fs: fakeFs({ missing: true }).fs, compositionPath: '/p' })
  assert.deepEqual(await broken.persistedIds(), [], 'I/O failure yields empty ids')
}

console.log('all persist-service checks passed')
