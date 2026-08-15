// dsh-rptc integration probe: exercises the plugin against REAL host services
// (tools registry, system-prompt registry, fs provider) and the REAL
// AgentPresets standing mount. Location-independent: bare imports resolve via
// createRequire anchored at the web profile's package.json (Node >= 22.12
// supports require(esm); on older Node, copy this file into the profile dir
// and swap the imports back to bare specifiers).
//
// Lifecycle covered: mount → rptc_list → rptc_define (validations) → execute
// chain (nested dispatch) → rptc_persist (gated) → undefine → remount (new
// generation loads the persisted tool) → execute persisted tool → persist
// snapshot clears → remount → tool gone.
//
// Run: node test/integration.probe.mjs   (must be able to reach a profile
// whose node_modules holds the @deepseek-ai packages; defaults to the web
// profile of the current DSH_HOME)
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { execSync } from 'node:child_process'
import { createRequire } from 'node:module'

const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
const profileDir = join(dshHome, 'profiles', 'web')
const require = createRequire(join(profileDir, 'package.json'))
const mod = (name) => {
  const m = require(name)
  return m.default ?? m // require(esm) hands back the namespace; plugins ship defaults
}
const { Context } = require('@deepseek-ai/cordis')
const Loader = mod('@deepseek-ai/cordis-plugin-loader')
const Group = mod('@deepseek-ai/cordis-plugin-group')
const { AgentPresets } = require('@deepseek-ai/dsh-agent-presets')
const SystemPrompt = mod('@deepseek-ai/dsh-system-prompt')
const ToolRuntime = mod('@deepseek-ai/dsh-tools')
const LocalFileSystem = mod('@deepseek-ai/dsh-fs-local')
const { createScope } = require('@deepseek-ai/dsh-scope')

const probeRoot = new URL('../.probe-rptc-root/', import.meta.url)
const presetDir = new URL('./rptc-test/', probeRoot)
rmSync(probeRoot, { recursive: true, force: true })
mkdirSync(presetDir, { recursive: true })
// junction lib -> this repo's preset lib (Windows); mklink creates the link itself
execSync(`cmd /c mklink /J "${presetDir.pathname.replace(/\//g, '\\').slice(1)}lib" "${fileURLToPath(new URL('../preset/lib/', import.meta.url)).replace(/\\/g, '\\')}"`)
writeFileSync(
  new URL('./agent.cordis.yml', presetDir),
  `# integration-test preset
- id: rptc
  name: cordis:group
  group: true
  isolate:
    rptc: true
  config:
    - id: rptc-core
      name: './lib/rptc.plugin.js'
`,
)

const root = new Context()
root.baseUrl = new URL('.', import.meta.url).href
await root.plugin(Loader, { baseUrl: root.baseUrl })
root.loader.builtins.group = Group // what dsh-app-boot registers at host boot
await root.plugin(SystemPrompt)
await root.plugin(ToolRuntime)
await root.plugin(LocalFileSystem)
await root.plugin(AgentPresets, { default: 'rptc-test', roots: [{ path: fileURLToPath(probeRoot), trust: 'user' }], includeUserRoot: false })

const signal = new AbortController().signal
// an agent-like view: the AGENT OBJECT ITSELF is the scope key (the harness
// convention — assembleContextFor sets scope: agent), parented to the
// preset's standing mount exactly like a real agent via roster.mount.
// A fresh agent per generation: the standing key object is re-created on
// stamp change, and scope-parent binding is one-shot.
let agent
let generation = 0
const roster = root.agentPresets
async function mountView() {
  generation += 1
  agent = { id: `probe-agent-${generation}`, ctx: root }
  const scope = createScope(root, agent)
  await roster.mount(scope.ctx, 'rptc-test')
}
async function runTool(name, args) {
  const result = await root.tools.execute({ callId: `probe:${name}`, name, arguments: args, signal, agent })
  assert.equal(result.isError, false, `${name} should succeed: ${JSON.stringify(result)}`)
  return result.value
}

// probe leaf tool the chains can reference (global layer, like host MCP tools)
root.tools.register({
  name: 'probe_echo',
  description: 'echo its input',
  parameters: { x: { type: 'string' } },
  output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
  execute: async (args) => `echo:${args.x}`,
})

// ── mount ──────────────────────────────────────────────────────────────────
await mountView()
console.log('gen1 mounted')
{
  const names = root.tools.schemas(agent).map((s) => s.name)
  assert.ok(names.includes('rptc_list') && names.includes('rptc_persist'), `management tools visible: ${names.join(', ')}`)
  console.log('management tools visible')
}

// ── rptc_list (empty) ──────────────────────────────────────────────────────
const emptyList = await runTool('rptc_list', {})
assert.ok(emptyList.includes('0 managed live'), `empty list: ${emptyList}`)

// ── rptc_define ────────────────────────────────────────────────────────────
await runTool('rptc_define', {
  name: 'probe_chain',
  description: 'test chain',
  parameters: { v: { type: 'string' } },
  output: { schema: { type: 'string' } },
  steps: [{ tool: 'probe_echo', args: { x: '$params.v' } }],
})
console.log('defined probe_chain')

// duplicate name rejected
const dup = await root.tools.execute({ callId: 'probe:dup', name: 'rptc_define', arguments: { name: 'probe_chain', description: 'x', steps: [{ tool: 'probe_echo', args: {} }] }, signal, agent })
assert.equal(dup.isError, true, 'duplicate define rejected')
assert.ok(dup.error.message.includes('already a solidified tool'), dup.error.message)

// unknown step tool rejected
const bad = await root.tools.execute({ callId: 'probe:bad', name: 'rptc_define', arguments: { name: 'bad_chain', description: 'x', steps: [{ tool: 'nope_missing', args: {} }] }, signal, agent })
assert.equal(bad.isError, true, 'unknown step tool rejected')
assert.ok(bad.error.message.includes('nope_missing'), bad.error.message)

// ── execute the solidified chain through the real pipeline ─────────────────
const out = await runTool('probe_chain', { v: 'hi' })
assert.equal(out, 'echo:hi', `chain value: ${out}`)

const list1 = await runTool('rptc_list', {})
assert.ok(list1.includes('probe_chain'), `list shows chain: ${list1}`)

// ── persist (gated) ────────────────────────────────────────────────────────
const ungated = await root.tools.execute({ callId: 'probe:persist-noack', name: 'rptc_persist', arguments: {}, signal, agent })
assert.equal(ungated.isError, true, 'persist without ack rejected')
assert.ok(ungated.error.message.includes('acknowledged'), ungated.error.message)

await runTool('rptc_persist', { acknowledged: true })
const composed = readFileSync(new URL('./agent.cordis.yml', presetDir), 'utf8')
assert.ok(composed.includes('rptc-tool-probe_chain'), 'persisted row written')
console.log('persisted block written')

// ── undefine live, remount: the persisted row must resurrect the tool ──────
await runTool('rptc_undefine', { name: 'probe_chain' })
const gone = await root.tools.execute({ callId: 'probe:gone', name: 'probe_chain', arguments: { v: 'x' }, signal, agent })
assert.equal(gone.isError, true, 'live tool unregistered')

await mountView() // stamp changed -> new standing generation; re-parent the view
console.log('gen2 mounted')
const resurrected = await runTool('probe_chain', { v: 'back' })
assert.equal(resurrected, 'echo:back', 'persisted tool works after remount')
console.log('persisted tool resurrected from disk')
const list2 = await runTool('rptc_list', {})
assert.ok(list2.includes('From the persisted block'), `factory rows reported: ${list2}`)

// ── clear the block, remount: tool gone again ──────────────────────────────
// gen2's rptc-core registry is empty (probe_chain lives in a factory row),
// so a full snapshot persist clears the block.
await runTool('rptc_persist', { acknowledged: true })
const cleared = readFileSync(new URL('./agent.cordis.yml', presetDir), 'utf8')
assert.ok(!cleared.includes('rptc-tool-probe_chain'), 'block cleared')
await mountView() // block cleared -> yet another generation
console.log('gen3 mounted')
const gone2 = await root.tools.execute({ callId: 'probe:gone2', name: 'probe_chain', arguments: { v: 'x' }, signal, agent })
assert.equal(gone2.isError, true, 'tool gone after block cleared')
console.log('block cleared, tool gone after remount')

console.log('ALL INTEGRATION CHECKS PASSED')
process.exit(0)
