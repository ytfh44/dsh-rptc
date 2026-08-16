// Program-step preamble builder.
//
// A program step runs a full run_code program body in the code runtime. The
// body uses the SAME vocabulary declarative steps use — `$params.*` for call
// parameters and `$<n>.*` for earlier step results — delivered as const
// declarations injected BEFORE the body. The runtime's binding-global names
// are restricted to a language-portable identifier subset (no `$`), so these
// values cannot ride as bindings; code injection is the only channel, and
// JSON.stringify makes it safe: every value is embedded inside a double-
// quoted JSON literal, so crafted strings cannot break out of the literal.
//
// Pure and deterministic: same (params, results) -> byte-identical output.

/** Normalize a step result to a JSON value (undefined is not JSON). */
function jsonValue(value) {
  return value === undefined ? null : value
}

/**
 * Build the const preamble for a program body.
 * @param params - the solidified tool's call arguments (lossless JSON).
 * @param results - canonical values of earlier steps, index 0 -> `$1`.
 * @returns lines declaring `const $params = <json>;` and `const $<n> = <json>;`.
 */
export function buildProgramPreamble(params, results) {
  const lines = []
  lines.push(`const $params = ${JSON.stringify(params ?? {})};`)
  for (let i = 0; i < (results ?? []).length; i++) {
    lines.push(`const $${i + 1} = ${JSON.stringify(jsonValue(results[i]))};`)
  }
  return lines.join('\n')
}

/** The full program handed to the runtime: preamble, blank line, body. */
export function composeProgram(body, params, results) {
  return `${buildProgramPreamble(params, results)}\n\n${body}`
}
