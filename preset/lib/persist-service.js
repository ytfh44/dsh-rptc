// Persistence service — the first principle of rptc_persist: rewrite the
// preset composition's persisted block as an idempotent snapshot, gated on
// acknowledged: true, written atomically with a version guard. All I/O seams
// are injected (`fs` + `compositionPath`), so the whole flow is testable with
// a fake file system.
//
// Zero bare imports by design (see lib/chain.js header).

import { replacePersistedBlock, parsePersistedIds } from './persist-block.js'

/**
 * @param fs - ctx.fs-like: resolve(path), stat(target), readText(target),
 *   writeText(target, content, expected?).
 * @param compositionPath - the preset's agent.cordis.yml as the roster sees it.
 */
export function createPersistService({ fs, compositionPath }) {
  async function readTarget() {
    const target = await fs.resolve(compositionPath)
    const info = await fs.stat(target)
    if (!info) throw new Error(`preset composition not found at ${compositionPath}`)
    return { target, info }
  }

  return {
    /**
     * Persist a snapshot of solidified tools.
     * @param acknowledged - MUST be true (the persistence gate).
     * @param names - explicit subset, or undefined for all registry names.
     * @param registryNames - the live registry's sorted names.
     * @param specOf - (name) => spec | undefined.
     * @returns { path, names } for the caller's success message.
     */
    async persist({ acknowledged, names, registryNames, specOf }) {
      if (acknowledged !== true) {
        throw new Error('rptc_persist requires acknowledged: true — only persist when the user explicitly commands it')
      }
      const { target, info } = await readTarget()
      const current = await fs.readText(target)
      const wanted = names && names.length > 0 ? names : registryNames
      const specs = []
      for (const toolName of wanted) {
        const spec = specOf(toolName)
        if (!spec) throw new Error(`'${toolName}' is not a live solidified tool`)
        specs.push(spec)
      }
      const updated = replacePersistedBlock(current, specs)
      await fs.writeText(target, updated, { kind: 'replaceIfVersion', version: info.version })
      return { path: compositionPath, names: specs.map((spec) => spec.name) }
    },

    /** Tool ids currently in the composition's persisted block ([] on any I/O failure). */
    async persistedIds() {
      try {
        const { target } = await readTarget()
        return parsePersistedIds(await fs.readText(target))
      } catch {
        return []
      }
    },
  }
}
