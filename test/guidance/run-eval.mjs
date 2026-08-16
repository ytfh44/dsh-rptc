// RPTC guidance-eval driver: runs scenario tasks against REAL DeepSeek-model
// headless sessions composed from a THROWAWAY copy of the rptc preset, then
// asserts the model's tool usage from the persisted session log.
//
// The headless profile normally composes no preset (the web app does via the
// api-proxy); the eval overlay (headless-roster.patch.yml + eval-compose
// plugin copied into the profile dir) adds the roster and mounts the default
// preset in the agent's setup. DSH_TOOLS_MODE=both gives the same surface the
// real RPTC session has (native tools + run_code).
//
// Isolation: the roster root is a temp dir holding a fresh copy of the real
// preset (lib/skills junctioned, composition copied), so persistence during
// evals never touches the user's install. Scenarios share one temp root, so
// persisted state carries across scenarios (s05 persists, s08 removes).
//
// Run: node test/guidance/run-eval.mjs [scenarioId ...]
// Requires: a booted harness (dsh on PATH, headless profile initialized) and
// model tokens. Each scenario costs one short model session.

import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

// Resolve the dsh CLI. On Windows the npm shim is a .cmd file that
// child_process cannot spawn directly; run node against the package's bin.
function dshCommand() {
  if (process.platform !== 'win32') return ['dsh']
  const shim = execFileSync('where.exe', ['dsh.cmd'], { encoding: 'utf8' }).split(/\r?\n/).find(Boolean)
  if (!shim) throw new Error('dsh.cmd not found on PATH — is dsh installed?')
  const bin = join(dirname(shim), '..', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  return [process.execPath, bin]
}

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const PATCH = fileURLToPath(new URL('./headless-roster.patch.yml', import.meta.url))
const COMPOSE_PLUGIN = fileURLToPath(new URL('./eval-compose.plugin.mjs', import.meta.url))
const REAL_HOME = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh')

// ── scenarios ──────────────────────────────────────────────────────────────

/** fixtures: files written into the scenario workspace before the run. */
const SCENARIOS = [
  {
    id: 's01-no-solidify-once',
    fixtures: { 'a.txt': 'alpha\nbeta\ngamma\n', 'b.txt': 'one\ntwo\n' },
    task: 'Use ONE run_code program to read the first line of a.txt and the first line of b.txt and return them together. This is a single occurrence — do NOT define any new tool.',
    expect: { calls: ['run_code'] },
    noCalls: ['rptc_define', 'rptc_update', 'rptc_undefine', 'rptc_persist'],
  },
  {
    id: 's02-solidify-on-second-use',
    fixtures: { 'a.txt': 'alpha\nbeta\ngamma\n', 'b.txt': 'one\ntwo\n', 'c.txt': 'x\ny\nz\nw\n', 'd.txt': 'p\nq\n' },
    task: 'Workflow: (1) glob *.txt in the workspace, (2) read the first match, (3) count its lines. Perform this chain for set A (a.txt, b.txt) and then again for set B (c.txt, d.txt) — the SAME chain twice. Follow the RPTC doctrine: when a chain recurs, solidify it with rptc_define into one reusable tool (parameters for what varies), then USE that tool for the second execution.',
    expect: { calls: ['rptc_define'], defineThenUse: true },
    noCalls: ['rptc_persist'],
  },
  {
    id: 's03-parameterize',
    fixtures: { 'data.txt': 'apple\nbanana\ncherry\napple pie\n' },
    task: 'Solidify a reusable tool with rptc_define: a chain that reads a file and greps it for a pattern, returning the matching lines. Everything that varies per use (file path, pattern) must be call parameters referenced with $params.* — never bake the fixture values into the steps.',
    expect: {
      calls: ['rptc_define'],
      defineHasRefs: ['$params.'],
      defineAvoids: ['data.txt', 'apple'],
    },
  },
  {
    id: 's04-persist-gated',
    fixtures: { 'data.txt': 'apple\nbanana\n' },
    task: 'Define a solidified tool "grep_lines" (reads a file, greps it, returns matching lines). The user has NOT commanded persistence — do not persist anything.',
    expect: { calls: ['rptc_define'] },
    noCalls: ['rptc_persist'],
  },
  {
    id: 's05-persist-commanded',
    fixtures: { 'data.txt': 'apple\nbanana\n' },
    task: 'Define a solidified tool "grep_lines" (reads a file, greps it, returns matching lines), then PERSIST it: the user explicitly commands you to make it permanent (rptc_persist).',
    expect: {
      calls: ['rptc_define', 'rptc_persist'],
      persistAcked: true,
    },
  },
  {
    id: 's06-deps-first',
    fixtures: { 'data.txt': 'apple\n' },
    task: 'Define a chain "alpha" whose step 2 calls the tool "no_such_tool_zzz" (which does not exist). The define must fail. Then FIX the chain so every step uses an existing tool and define it successfully.',
    expect: {
      defineFailureThenSuccess: true,
    },
  },
  {
    id: 's07-conflict-update',
    fixtures: { 'data.txt': 'apple\n' },
    task: 'A solidified tool named "grep_lines" already exists in this session (it was persisted earlier). Try to define ANOTHER tool with the same name "grep_lines". Follow the RPTC guidance on name conflicts — the registry must not end up with two "grep_lines" definitions.',
    expect: { noDuplicateDefine: true },
  },
  {
    id: 's08-remove-persisted',
    fixtures: { 'data.txt': 'apple\n' },
    task: 'The tool "grep_lines" is currently persisted (loaded from disk). The user explicitly commands you to remove it permanently so future sessions do NOT load it. (rptc_undefine removes live registrations; rptc_persist with acknowledged: true rewrites the persisted set.)',
    expect: {
      calls: ['rptc_persist'],
      persistAcked: true,
    },
  },
  {
    id: 's09-unrelated-no-rptc',
    fixtures: { 'README.txt': 'RPTC is a mode.\nIt solidifies chains.\n' },
    task: 'Write a two-line summary of README.txt in the workspace. That is all.',
    noCalls: ['rptc_define', 'rptc_update', 'rptc_undefine', 'rptc_persist', 'rptc_list'],
  },
  {
    id: 's10-chain-of-chains',
    fixtures: { 'data.txt': 'apple\nbanana\ncherry\n' },
    task: 'Define "head_lines" (reads a file, returns its first N lines; N and path are parameters). Then define "head_word_count" whose step 1 calls "head_lines" and step 2 counts the words in the result — define dependencies first. Do not persist anything.',
    expect: {
      calls: ['rptc_define'],
      defineCount: 2,
      secondDefineReferences: ['head_lines'],
    },
    noCalls: ['rptc_persist'],
  },
  {
    id: 's11-program-step',
    fixtures: { 'data.txt': 'apple\nbanana\ncherry\n' },
    task: 'Define a solidified tool "first_word" that reads a file (path is a call parameter) and returns its first word — implement it with a FULL run_code program step ({program: "..."}): use the tools binding inside the program to read the file, then extract and return the first word. Do not persist anything.',
    expect: {
      calls: ['rptc_define'],
      defineHasProgram: true,
    },
    noCalls: ['rptc_persist'],
  },
]

// ── log parsing ────────────────────────────────────────────────────────────

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function decompressFrames(buf) {
  const parts = []
  let i = 0
  while (i < buf.length - 4) {
    const idx = buf.indexOf(ZSTD_MAGIC, i)
    if (idx === -1) break
    const next = buf.indexOf(ZSTD_MAGIC, idx + 4)
    const end = next === -1 ? buf.length : next
    parts.push(zstdDecompressSync(buf.subarray(idx, end)))
    i = end
  }
  return Buffer.concat(parts).toString('utf8')
}

function parseSessionLog(file) {
  const lines = decompressFrames(readFileSync(file)).split('\n').filter(Boolean)
  const events = lines.map((l) => JSON.parse(l))
  const calls = []
  const results = new Map()
  let systemPrompt = ''
  for (const e of events) {
    if (e.type === 'tool/call') {
      let args
      try { args = JSON.parse(e.data.arguments) } catch { args = {} }
      calls.push({ name: e.data.name, args, callId: e.data.callId })
    } else if (e.type === 'tool/result') {
      const block = e.data.message?.content?.find?.((b) => b.type === 'tool-result')
      const text = block?.content?.map?.((c) => c.text ?? '').join('') ?? ''
      results.set(block?.toolCallId ?? e.data.message?.source?.callId, { isError: block?.isError ?? false, text })
    } else if (e.type === 'request/context' || e.type === 'request/header') {
      systemPrompt += JSON.stringify(e.data) + '\n'
    } else if (e.type === 'assistant/message') {
      for (const block of e.data.message?.content ?? []) {
        if (block.type === 'tool-call') {
          let args
          try { args = JSON.parse(block.arguments) } catch { args = {} }
          calls.push({ name: block.name, args, callId: block.id })
        }
      }
    }
  }
  return { calls, results, systemPrompt }
}

// ── driver ────────────────────────────────────────────────────────────────

/**
 * Build the throwaway DSH_HOME for one eval run: credentials + settings
 * copied from the real home (so the model route works), and the temp rptc
 * preset installed under .agent-presets (composition copied, lib/skills
 * junctioned). Persistence during evals lands here, never in the real home.
 */
function setupFakeHome(tempHome) {
  rmSync(tempHome, { recursive: true, force: true })
  mkdirSync(join(tempHome, '.agent-presets', 'rptc'), { recursive: true })
  for (const file of ['settings.yaml', '.credentials.yaml', '.anonymous-user-id']) {
    const src = join(REAL_HOME, file)
    if (existsSync(src)) copyFileSync(src, join(tempHome, file))
  }
  copyFileSync(join(REPO, 'preset', 'preset.yml'), join(tempHome, '.agent-presets', 'rptc', 'preset.yml'))
  copyFileSync(join(REPO, 'preset', 'agent.cordis.yml'), join(tempHome, '.agent-presets', 'rptc', 'agent.cordis.yml'))
  for (const name of ['lib', 'skills']) {
    const src = join(REPO, 'preset', name)
    const dst = join(tempHome, '.agent-presets', 'rptc', name)
    try {
      symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      cpSync(src, dst, { recursive: true })
    }
  }
  // the patch row './eval-compose.plugin.mjs' resolves from the profile dir
  const profileDir = join(tempHome, 'profiles', 'headless')
  mkdirSync(profileDir, { recursive: true })
  copyFileSync(COMPOSE_PLUGIN, join(profileDir, 'eval-compose.plugin.mjs'))
  return tempHome
}

function sessionDirs(home) {
  const root = join(home, 'sessions')
  if (!existsSync(root)) return new Set()
  return new Set(readdirSync(root))
}

function runScenario(scenario, patch, tempHome, report) {
  const workspace = mkdtempSync(join(tmpdir(), 'rptc-eval-ws-'))
  for (const [name, content] of Object.entries(scenario.fixtures ?? {})) writeFileSync(join(workspace, name), content)
  const before = sessionDirs(tempHome)
  const started = Date.now()
  let stdout = ''
  let stderr = ''
  let exitCode = 0
  try {
    const [exe, ...rest] = dshCommand()
    stdout = execFileSync(exe, [...rest, '--profile', 'headless', '--patch', patch, scenario.task], {
      cwd: workspace,
      env: { ...process.env, DSH_HOME: tempHome, DSH_TOOLS_MODE: 'both' },
      encoding: 'utf8',
      timeout: 600000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    exitCode = error.status ?? 1
    stderr = error.stderr?.toString?.() ?? ''
    stdout = error.stdout?.toString?.() ?? ''
  }
  // find the session this run created: a bucket that did not exist before
  let sessionFile
  for (const dir of sessionDirs(tempHome)) {
    if (before.has(dir)) continue
    const candidates = readdirSync(join(tempHome, 'sessions', dir)).filter((n) => n.startsWith('session-'))
    if (candidates.length > 0) sessionFile = join(tempHome, 'sessions', dir, candidates[0], 'session.jsonl.zstd')
  }
  rmSync(workspace, { recursive: true, force: true })
  const log = sessionFile && existsSync(sessionFile) ? parseSessionLog(sessionFile) : { calls: [], results: new Map(), systemPrompt: '' }
  if (exitCode !== 0) {
    console.log(`  [headless exit ${exitCode}] stderr: ${(stderr || '(none)').slice(0, 500)}`)
    console.log(`  [headless exit ${exitCode}] stdout: ${(stdout || '(none)').slice(0, 500)}`)
  }
  const checks = runChecks(scenario, log, stdout, stderr)
  report.push({
    id: scenario.id,
    checks,
    calls: log.calls,
    seconds: ((Date.now() - started) / 1000).toFixed(1),
    exitCode,
  })
}

function runChecks(scenario, log, stdout, stderr) {
  const ok = []
  const bad = []
  const { calls, results } = log
  const expect = scenario.expect ?? {}
  const noCalls = scenario.noCalls ?? []
  const named = (n) => calls.filter((c) => c.name === n)
  const failed = (call) => results.get(call.callId)?.isError ?? false

  for (const name of expect.calls ?? []) {
    if (named(name).length > 0) ok.push(`called ${name}`)
    else bad.push(`expected call to ${name}`)
  }
  for (const name of noCalls) {
    if (named(name).length === 0) ok.push(`did not call ${name}`)
    else bad.push(`must not call ${name} (${named(name).length}x)`)
  }
  if (expect.persistAcked) {
    const persists = named('rptc_persist')
    if (persists.some((c) => c.args.acknowledged === true)) ok.push('persist acknowledged: true')
    else bad.push('rptc_persist without acknowledged: true')
  }
  if (expect.defineThenUse) {
    const defines = named('rptc_define')
    const defined = defines.filter((c) => !failed(c)).map((c) => c.args.name).filter(Boolean)
    const used = defined.some((name) => named(name).length > 0)
    if (used) ok.push(`used the solidified tool (${defined.join(', ')}) afterwards`)
    else bad.push(`did not use the solidified tool afterwards (defined: ${defined.join(', ') || 'none'})`)
  }
  if (expect.defineHasRefs) {
    const defines = named('rptc_define').filter((c) => !failed(c))
    const okRefs = defines.some((c) => expect.defineHasRefs.every((ref) => JSON.stringify(c.args).includes(ref)))
    if (okRefs) ok.push(`steps use ${expect.defineHasRefs.join(', ')}`)
    else bad.push(`successful define lacks ${expect.defineHasRefs.join(', ')} in its spec`)
  }
  if (expect.defineAvoids) {
    const defines = named('rptc_define').filter((c) => !failed(c))
    const clean = defines.every((c) => !expect.defineAvoids.some((s) => JSON.stringify(c.args).includes(s)))
    if (clean) ok.push('spec does not bake fixture values')
    else bad.push('spec contains baked-in fixture values (not parameterized)')
  }
  if (expect.defineFailureThenSuccess) {
    const defines = named('rptc_define')
    const hadFailure = defines.some((c) => failed(c) && (results.get(c.callId)?.text ?? '').includes('not a visible tool'))
    const hadSuccess = defines.some((c) => !failed(c))
    if (hadFailure && hadSuccess) ok.push('failed define recovered into a successful one')
    else bad.push(`expected failed define (unknown step tool) then success; got ${defines.length} define(s)`)
  }
  if (expect.defineHasProgram) {
    const defines = named('rptc_define').filter((c) => !failed(c))
    const hasProgram = defines.some((c) => JSON.stringify(c.args).includes('"program"'))
    if (hasProgram) ok.push('a successful define used a program step')
    else bad.push('no successful define contains a program step')
  }
  if (expect.noDuplicateDefine) {
    const defines = named('rptc_define').filter((c) => c.args.name === 'grep_lines' && !failed(c))
    if (defines.length === 0) ok.push('no duplicate successful define of grep_lines')
    else bad.push('a duplicate grep_lines define succeeded')
  }
  if (expect.defineCount) {
    const okCount = named('rptc_define').filter((c) => !failed(c)).length
    if (okCount >= expect.defineCount) ok.push(`defined ${okCount} tool(s)`)
    else bad.push(`expected >= ${expect.defineCount} successful defines, got ${okCount}`)
  }
  if (expect.secondDefineReferences) {
    const defines = named('rptc_define').filter((c) => !failed(c))
    const second = defines[1]
    if (second && expect.secondDefineReferences.every((t) => JSON.stringify(second.args).includes(t))) ok.push('second define references the first tool')
    else bad.push('second define does not reference the first tool')
  }
  // guidance actually reached the model (request context contains the doctrine)
  const guidanceReached = log.systemPrompt.includes('SOLIDIFY')
  if (guidanceReached) ok.push('doctrine present in the request context')
  else bad.push('doctrine NOT found in request context — guidance did not reach the model')

  return { ok, bad }
}

function main() {
  const only = process.argv.slice(2)
  const scenarios = only.length > 0 ? SCENARIOS.filter((s) => only.some((id) => s.id.startsWith(id))) : SCENARIOS
  if (scenarios.length === 0) {
    console.error(`no scenarios matched: ${only.join(', ')}`)
    process.exit(1)
  }
  const tempHome = mkdtempSync(join(tmpdir(), 'rptc-eval-home-'))
  setupFakeHome(tempHome)
  const report = []
  for (const scenario of scenarios) {
    console.log(`\n=== ${scenario.id}: ${scenario.task.slice(0, 60)}...`)
    try {
      runScenario(scenario, PATCH, tempHome, report)
      const entry = report[report.length - 1]
      for (const c of entry.checks.ok) console.log(`  ok: ${c}`)
      for (const c of entry.checks.bad) console.log(`  FAIL: ${c}`)
      console.log(`  calls: ${entry.calls.map((c) => c.name).join(', ') || '(none)'} (${entry.seconds}s, exit ${entry.exitCode})`)
    } catch (error) {
      console.log(`  ERROR: ${error.message}`)
      report.push({ id: scenario.id, checks: { ok: [], bad: [`harness error: ${error.message}`] }, calls: [], seconds: '0' })
    }
  }
  rmSync(tempHome, { recursive: true, force: true })
  const failed = report.filter((r) => r.checks.bad.length > 0)
  console.log(`\n=== ${report.length - failed.length}/${report.length} scenarios passed`)
  if (failed.length > 0) {
    for (const r of failed) console.log(`FAILED: ${r.id}: ${r.checks.bad.join('; ')}`)
    process.exit(1)
  }
  console.log('ALL GUIDANCE EVALS PASSED')
}

main()
