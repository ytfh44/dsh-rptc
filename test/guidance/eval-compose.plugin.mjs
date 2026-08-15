// Eval-only augmentation for the headless profile: the headless runner creates
// its agent directly through the agents registry without composing a preset
// (the web app composes via the api-proxy's composeAgent). This plugin wraps
// agents.create to add the same setup step the web path uses:
// `agentPresets.mount(agentCtx, <default>)`, mounted before the agent is
// published. Only used by the guidance-eval driver; never ships in the preset.
export const name = 'rptc-eval-compose'
export const inject = ['agents']

export function apply(ctx) {
  const agents = ctx.agents
  const original = agents.create.bind(agents)
  agents.create = (options) => {
    const previousSetup = options.setup
    return original({
      ...options,
      setup: async (agentCtx) => {
        const presets = ctx.get('agentPresets')
        if (presets !== undefined) await presets.mount(agentCtx, undefined)
        if (previousSetup) await previousSetup(agentCtx)
      },
    })
  }
}

export default { name, inject, apply }
