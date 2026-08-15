// dsh-rptc persisted-tool factory.
//
// One composition row per persisted solidified tool, all sharing this file:
//
//   - id: rptc-tool-<name>
//     name: './lib/rptc-tool.js'
//     config:
//       spec: { name, description, parameters, output, steps }
//
// apply() compiles config.spec into a ToolDefinition and registers it in the
// agent's layer of the host tools registry — the exact same path the live
// rptc_define tool uses. Rows are written by rptc_persist; hand-editing the
// spec in agent.cordis.yml is supported and takes effect for new sessions.
//
// Zero bare imports by design (see lib/chain.js header).

import { validateSpec, compileChain } from './chain.js'

export const name = 'dsh-rptc-tool'
export const inject = ['tools']

export function apply(ctx, config) {
  const spec = config && config.spec
  if (!spec || typeof spec !== 'object') {
    throw new Error('dsh-rptc-tool requires config.spec')
  }
  const errors = validateSpec(spec)
  if (errors.length > 0) {
    throw new Error(`persisted tool has invalid chain spec:\n- ${errors.join('\n- ')}`)
  }
  const tool = compileChain(ctx, spec)
  ctx.tools.register(tool)
}

export default { name, inject, apply }
