#!/usr/bin/env node
// dsh-rptc installer: wires the package's `preset/` directory into the
// DeepSeek Harness preset roster ($DSH_HOME/.agent-presets/rptc), and can set
// the user's default agent preset to rptc.
//
// Usage:
//   node install.mjs [install] [--copy] [--default [id]]   wire the roster
//   node install.mjs uninstall [--reset-default]            remove the wiring
//   node install.mjs status                                 report current state
//
// Install mode (default): create `$DSH_HOME/.agent-presets/rptc` as a REAL
// directory containing synced copies of `preset.yml` and `agent.cordis.yml`
// (the persisted-tool block survives re-installs) plus junctions (Windows) /
// symlinks (POSIX) to `lib/` and `skills/`, so plugin code and skills stay
// live with the package. A whole-directory junction would NOT work: the
// roster's scanRoot filters on isDirectory() and skips link entries.
// `--copy` copies everything instead (re-runs preserve the persisted block).

import { existsSync, mkdirSync, symlinkSync, readFileSync, writeFileSync, rmSync, cpSync, lstatSync, readlinkSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { extractPersistedBlock, splicePersistedBlock } from './preset/lib/persist-block.js'

const SRC_DIR = fileURLToPath(new URL('./preset/', import.meta.url))
const SUBDIRS = ['lib', 'skills']

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function agentPresetsDir() {
  return join(dshHome(), '.agent-presets')
}

function targetDir() {
  return join(agentPresetsDir(), 'rptc')
}

function log(message) {
  console.log(`[dsh-rptc] ${message}`)
}

function isLink(path) {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

function linkSubdir(name) {
  const target = join(targetDir(), name)
  const source = join(SRC_DIR, name)
  if (!existsSync(source)) return
  if (isLink(target)) {
    // Refresh dangling links; keep links that still resolve.
    if (existsSync(target)) {
      log(`${name}/ already linked`)
      return
    }
    rmSync(target, { recursive: true, force: true })
  }
  try {
    symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
    log(`linked ${target} -> ${source}`)
  } catch (error) {
    log(`${name}/ link failed (${error.message}) — copying instead`)
    cpSync(source, target, { recursive: true })
  }
}

function syncCompositionFiles() {
  mkdirSync(targetDir(), { recursive: true })
  const installed = join(targetDir(), 'agent.cordis.yml')
  const kept = existsSync(installed) ? extractPersistedBlock(readFileSync(installed, 'utf8')) : ''
  const fresh = readFileSync(join(SRC_DIR, 'agent.cordis.yml'), 'utf8')
  writeFileSync(installed, kept ? splicePersistedBlock(fresh, kept) : fresh)
  if (kept) log('preserved persisted-tool block across re-install')
  writeFileSync(join(targetDir(), 'preset.yml'), readFileSync(join(SRC_DIR, 'preset.yml'), 'utf8'))
  log(`synced ${installed} and preset.yml`)
}

function installHybrid() {
  syncCompositionFiles()
  for (const name of SUBDIRS) linkSubdir(name)
  return 'hybrid'
}

function installCopy() {
  if (existsSync(targetDir())) {
    const installed = join(targetDir(), 'agent.cordis.yml')
    if (!existsSync(installed)) {
      throw new Error(`refusing to overwrite non-RPTC directory at ${targetDir()}`)
    }
  }
  rmSync(targetDir(), { recursive: true, force: true })
  mkdirSync(targetDir(), { recursive: true })
  syncCompositionFiles()
  for (const name of SUBDIRS) {
    if (existsSync(join(SRC_DIR, name))) cpSync(join(SRC_DIR, name), join(targetDir(), name), { recursive: true })
  }
  log(`copied preset to ${targetDir()}`)
  return 'copy'
}

function setDefaultPreset(id) {
  const settingsPath = join(dshHome(), 'settings.yaml')
  let text = ''
  if (existsSync(settingsPath)) text = readFileSync(settingsPath, 'utf8')
  const lines = text.split(/\r?\n/)
  let out = []
  let inNamespace = false
  let patched = false
  for (const line of lines) {
    const ns = line.match(/^agent-presets:\s*$/)
    const topLevel = /^[A-Za-z0-9_-]+:/.test(line)
    if (ns) {
      inNamespace = true
      out.push(line)
      continue
    }
    if (inNamespace) {
      if (topLevel) inNamespace = false
      else {
        const def = line.match(/^(\s*)default:\s*(.*)$/)
        if (def) {
          out.push(`${def[1]}default: ${id}`)
          patched = true
          continue
        }
      }
    }
    out.push(line)
  }
  if (!patched) {
    out.push('')
    out.push('agent-presets:')
    out.push(`  default: ${id}`)
  }
  writeFileSync(settingsPath, out.join('\n') + '\n')
  log(`settings.yaml: agent-presets.default = ${id}`)
}

function clearDefaultPreset() {
  const settingsPath = join(dshHome(), 'settings.yaml')
  if (!existsSync(settingsPath)) return
  const lines = readFileSync(settingsPath, 'utf8').split(/\r?\n/)
  const out = []
  let inNamespace = false
  let sawDefault = false
  for (const line of lines) {
    const topLevel = /^[A-Za-z0-9_-]+:/.test(line)
    if (inNamespace) {
      if (topLevel) inNamespace = false
      else if (/^\s*default:/.test(line)) {
        sawDefault = true
        continue
      }
    }
    if (/^agent-presets:\s*$/.test(line)) inNamespace = true
    out.push(line)
  }
  if (sawDefault) {
    writeFileSync(settingsPath, out.join('\n').replace(/\n{2,}$/, '\n'))
    log('settings.yaml: cleared agent-presets.default (re-inherits composition default)')
  }
}

function cmdStatus() {
  log(`DSH_HOME = ${dshHome()}`)
  log(`roster root = ${agentPresetsDir()}`)
  if (existsSync(targetDir())) {
    const st = lstatSync(targetDir())
    if (st.isSymbolicLink()) {
      log(`rptc preset: installed (whole-dir link -> ${readlinkSafe(targetDir())}) — NOTE: roster skips link dirs; re-run install to convert to hybrid`)
    } else {
      const linked = SUBDIRS.filter((name) => isLink(join(targetDir(), name))).join(', ')
      log(`rptc preset: installed (real dir; linked: ${linked || 'none'})`)
      log(`  composition: ${join(targetDir(), 'agent.cordis.yml')}`)
    }
  } else {
    log('rptc preset: NOT installed')
  }
  const settingsPath = join(dshHome(), 'settings.yaml')
  if (existsSync(settingsPath)) {
    const match = readFileSync(settingsPath, 'utf8').match(/^agent-presets:\s*\r?\n\s*default:\s*(\S+)/m)
    log(`agent-presets.default = ${match ? match[1] : '(composition default)'}`)
  }
}

function readlinkSafe(path) {
  try {
    return readlinkSync(path)
  } catch {
    return '(unreadable)'
  }
}

function main() {
  const args = process.argv.slice(2)
  const command = args.find((a) => !a.startsWith('--')) ?? 'install'
  const forceCopy = args.includes('--copy')
  const wantDefault = args.includes('--default')
  const resetDefault = args.includes('--reset-default')
  const defaultId = args[args.indexOf('--default') + 1] ?? 'rptc'

  if (command === 'install') {
    if (forceCopy) installCopy()
    else installHybrid()
    if (wantDefault) setDefaultPreset(defaultId)
    log('done. New sessions of the RPTC preset are composed from this install.')
  } else if (command === 'uninstall') {
    if (existsSync(targetDir())) {
      const installed = join(targetDir(), 'agent.cordis.yml')
      const isOurs = isLink(targetDir()) || (existsSync(installed) && readFileSync(installed, 'utf8').includes('# ── RPTC persisted'))
      if (isOurs) {
        rmSync(targetDir(), { recursive: true, force: true })
        log('removed rptc preset install')
      } else {
        log(`refusing to delete ${targetDir()} — it does not look like an RPTC install; remove it manually if desired`)
      }
    } else {
      log('rptc preset is not installed')
    }
    if (resetDefault) clearDefaultPreset()
  } else if (command === 'status') {
    cmdStatus()
  } else {
    console.error(`unknown command: ${command} (expected install | uninstall | status)`)
    process.exit(1)
  }
}

main()
