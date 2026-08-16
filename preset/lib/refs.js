// Reference resolution — the first principle of chain parameterization:
// `$params.<path>` reads the tool's call arguments, `$<n>[.<path>]` reads an
// earlier step's result (1-based), embedded inside strings they interpolate.
// Isolated from the chain engine so the semantics are testable on their own.
//
// Zero bare imports by design (see lib/chain.js header).

const IDENT = '[A-Za-z_][A-Za-z0-9_]*'
export const PARAMS_REF = new RegExp(`^\\$params(?:\\.[A-Za-z_][A-Za-z0-9_]*)+$`)
export const STEP_REF = new RegExp(`^\\$([1-9][0-9]*)((?:\\.[A-Za-z_][A-Za-z0-9_]*)*)$`)
export const EMBEDDED_REF = new RegExp(`(?:\\$params\\.[A-Za-z_][A-Za-z0-9_.]*|\\$[1-9][0-9]*(?:\\.[A-Za-z_][A-Za-z0-9_.]*)*)`, 'g')

/** Walk a dotted path on a plain object/array. Returns undefined when missing. */
export function getByPath(root, path) {
  let cur = root
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/**
 * Resolve one argument template against the call parameters and the results
 * of earlier steps. Values may be:
 *   - literal JSON (numbers, booleans, null, nested objects/arrays);
 *   - a whole-value reference: `$params.x.y` or `$2.field`;
 *   - a string containing embedded references, e.g. "git -C $params.repo log".
 * Non-string referenced values embedded in a string are JSON-stringified.
 * Missing parameters and out-of-range/missing step fields throw.
 */
export function resolveArgs(template, params, results) {
  if (typeof template === 'string') {
    if (PARAMS_REF.test(template) || STEP_REF.test(template)) {
      return resolveWholeRef(template, params, results).value
    }
    if (EMBEDDED_REF.test(template)) {
      return template.replace(EMBEDDED_REF, (token) => {
        const r = resolveWholeRef(token, params, results)
        return typeof r.value === 'string' ? r.value : JSON.stringify(r.value)
      })
    }
    return template
  }
  if (Array.isArray(template)) return template.map((item) => resolveArgs(item, params, results))
  if (isPlainObject(template)) {
    const out = {}
    for (const [key, value] of Object.entries(template)) out[key] = resolveArgs(value, params, results)
    return out
  }
  return template
}

function resolveWholeRef(token, params, results) {
  const pm = token.match(PARAMS_REF)
  if (pm) {
    const path = token.slice('$params.'.length)
    const value = getByPath(params, path)
    if (value === undefined) {
      throw new Error(`call parameter '${token}' is missing — provide it when calling the tool`)
    }
    return { found: true, value }
  }
  const sm = token.match(STEP_REF)
  if (sm) {
    const idx = Number(sm[1]) - 1
    const rest = sm[2] ? sm[2].slice(1) : ''
    if (idx >= results.length) {
      throw new Error(`step ${sm[1]} has not run yet — only earlier steps can be referenced`)
    }
    const value = rest ? getByPath(results[idx], rest) : results[idx]
    if (value === undefined) {
      throw new Error(`'${token}' does not exist in the result of step ${sm[1]}`)
    }
    return { found: true, value }
  }
  return { found: false }
}

/**
 * Visit every reference token inside a value (declarative args or program
 * text): whole-value references in strings, embedded references, and
 * references nested in objects/arrays. Used by spec validation to reject
 * forward step references.
 * @param value - args template or program text.
 * @param visit - (ref, where) called for each token.
 */
export function walkRefs(value, visit, where) {
  if (typeof value === 'string') {
    const whole = value.match(/^\$([A-Za-z0-9_.]+)$/)
    if (whole && /^\$/.test(value)) {
      visit(value, `argument ${JSON.stringify(where ?? value)}`)
      return
    }
    const re = new RegExp(`\\$params\\.[A-Za-z_][A-Za-z0-9_.]*|\\$[1-9][0-9]*(?:\\.[A-Za-z_][A-Za-z0-9_.]*)*`, 'g')
    let m
    while ((m = re.exec(value))) visit(m[0], where ?? 'embedded reference')
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => walkRefs(item, visit, `${where ?? 'args'}[${i}]`))
    return
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) walkRefs(v, visit, `${where ?? 'args'}.${k}`)
  }
}
