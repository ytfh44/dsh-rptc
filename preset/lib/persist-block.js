// dsh-rptc persisted-block helpers: the `# ── RPTC persisted ──` block of
// agent.cordis.yml, the deterministic JSON→YAML emitter that renders it, and
// the row/block parsers. Shared by the core plugin (rptc_persist) and the
// installer (upgrade merge). Zero bare imports by design.

export const BEGIN_MARKER = '# ── RPTC persisted: begin ──'
export const END_MARKER = '# ── RPTC persisted: end ──'

function isScalar(v) {
  return v === null || typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string'
}

function scalarInline(v) {
  if (v === null) return 'null'
  if (typeof v === 'boolean' || typeof v === 'number') return String(v)
  return JSON.stringify(v)
}

/** Deterministic JSON→YAML emitter: block maps/lists, flow scalars. */
export function emitYaml(v, indent, isItem) {
  const pad = '  '.repeat(indent)
  if (v === null) return pad + (isItem ? '- ' : '') + 'null'
  if (isScalar(v)) return pad + (isItem ? '- ' : '') + scalarInline(v)
  if (Array.isArray(v)) {
    if (v.length === 0) return pad + (isItem ? '- ' : '') + '[]'
    if (v.every(isScalar)) return pad + (isItem ? '- ' : '') + JSON.stringify(v)
    return v.map((item) => emitYaml(item, indent, true)).join('\n')
  }
  const keys = Object.keys(v)
  if (keys.length === 0) return pad + (isItem ? '- ' : '') + '{}'
  const contentPad = isItem ? pad + '  ' : pad
  const lines = []
  keys.forEach((key, ki) => {
    const keyStr = /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) ? key : JSON.stringify(key)
    const value = v[key]
    const head = isItem && ki === 0 ? pad + '- ' : contentPad
    if (isScalar(value) || (Array.isArray(value) && value.every(isScalar))) {
      lines.push(head + `${keyStr}: ${scalarInline(value)}`)
    } else {
      lines.push(head + `${keyStr}:`)
      lines.push(emitYaml(value, indent + (isItem ? 2 : 1), false))
    }
  })
  return lines.join('\n')
}

/** The composition row for one persisted spec. */
export function persistedRow(spec) {
  return { id: `rptc-tool-${spec.name}`, name: './lib/rptc-tool.js', config: { spec } }
}

/**
 * Replace the persisted block of an agent.cordis.yml text with rows for the
 * given specs (empty array clears the block). If the block markers are absent
 * or damaged, the block is appended at the end of the file.
 */
export function replacePersistedBlock(content, specs) {
  const body = specs.length
    ? specs.map((spec) => emitYaml(persistedRow(spec), 0, true)).join('\n') + '\n'
    : ''
  const block = `${BEGIN_MARKER}\n${body}${END_MARKER}`
  return splicePersistedBlock(content, block)
}

/**
 * Splice a pre-rendered persisted block (markers included) into a composition
 * text, replacing the existing marker region, or appending when absent.
 * Used by the installer to carry a user's persisted tools across upgrades.
 */
export function splicePersistedBlock(content, block) {
  const b = content.indexOf(BEGIN_MARKER)
  const e = content.indexOf(END_MARKER)
  if (b !== -1 && e !== -1 && e > b) {
    return content.slice(0, b) + block + content.slice(e + END_MARKER.length)
  }
  return content.replace(/\s*$/, '') + '\n' + block + '\n'
}

/** Extract the persisted block (markers included), or '' when absent. */
export function extractPersistedBlock(text) {
  const b = text.indexOf(BEGIN_MARKER)
  const e = text.indexOf(END_MARKER)
  if (b === -1 || e === -1 || e <= b) return ''
  return text.slice(b, e + END_MARKER.length)
}

/** The tool ids present in a composition text's persisted block. */
export function parsePersistedIds(text) {
  const ids = []
  const b = text.indexOf(BEGIN_MARKER)
  const e = text.indexOf(END_MARKER)
  if (b === -1 || e === -1 || e <= b) return ids
  const re = /^- id: "?rptc-tool-([a-z0-9_-]+)"?$/gm
  let m
  while ((m = re.exec(text.slice(b, e)))) ids.push(m[1])
  return ids
}
