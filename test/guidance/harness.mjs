// Shared in-process harness boot for guidance tests: a Cordis root with the
// real system-prompt registry, tools registry, fs provider, loader + group
// builtin, and an AgentPresets roster whose root is a THROWAWAY test root.
// Bare imports resolve via createRequire anchored at the web profile's
// package.json (Node >= 22.12 supports require(esm)).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'

const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
const profileDir = join(dshHome, 'profiles', 'web')
const require = createRequire(join(profileDir, 'package.json'))
const mod = (name) => {
  const m = require(name)
  return m.default ?? m
}

export const { Context } = require('@deepseek-ai/cordis')
export const Loader = mod('@deepseek-ai/cordis-plugin-loader')
export const Group = mod('@deepseek-ai/cordis-plugin-group')
export const { AgentPresets } = require('@deepseek-ai/dsh-agent-presets')
export const SystemPrompt = mod('@deepseek-ai/dsh-system-prompt')
export const { renderPrompt } = require('@deepseek-ai/dsh-system-prompt')
export const ToolRuntime = mod('@deepseek-ai/dsh-tools')
export const LocalFileSystem = mod('@deepseek-ai/dsh-fs-local')
export const { createScope, scopeOf, scopeParentOf } = require('@deepseek-ai/dsh-scope')

/**
 * Boot a harness whose roster root is a fresh temp dir containing the given
 * test preset (id defaults to 'rptc-test').
 * @param presetId - preset id (becomes the directory name).
 * @param compose - lines for agent.cordis.yml.
 * @param libJunction - absolute path of the preset lib to junction in.
 * @returns { root, roster, tempRoot, presetDir, mountView, agent, signal }
 *   mountView() creates a fresh agent-like scope (agent object = scope key),
 *   parents it to the standing mount via roster.mount, and assigns `agent`.
 */
export async function bootHarness({ presetId = 'rptc-test', compose, libJunction }) {
  const tempRoot = new URL('../.probe-rptc-guidance/', import.meta.url)
  const presetDir = new URL(`./${presetId}/`, tempRoot)
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(presetDir, { recursive: true })
  if (libJunction) {
    execSync(`cmd /c mklink /J "${presetDir.pathname.replace(/\//g, '\\').slice(1)}lib" "${libJunction}"`)
  }
  writeFileSync(new URL('./agent.cordis.yml', presetDir), compose)

  const root = new Context()
  root.baseUrl = pathToFileURL(join(profileDir, '/')).href // bare row names resolve from the harness install
  await root.plugin(Loader, { baseUrl: root.baseUrl })
  root.loader.builtins.group = Group // what dsh-app-boot registers at host boot
  await root.plugin(SystemPrompt)
  await root.plugin(ToolRuntime)
  await root.plugin(LocalFileSystem)
  await root.plugin(AgentPresets, {
    default: presetId,
    roots: [{ path: fileURLToPath(tempRoot), trust: 'user' }],
    includeUserRoot: false,
  })

  const signal = new AbortController().signal
  const roster = root.agentPresets
  let agent
  let generation = 0
  async function mountView() {
    generation += 1
    agent = { id: `probe-agent-${generation}`, ctx: root }
    const scope = createScope(root, agent)
    await roster.mount(scope.ctx, presetId)
  }
  return { root, roster, tempRoot, presetDir, mountView, get agent() { return agent }, signal }
}
