// Management tool definitions — pure factories: schema invariants and
// delegation live here, testable with a fake service; the plugin wires the
// real service (registry + persistence) and registers the definitions.
//
// Zero bare imports by design (see lib/chain.js header).

import { stepKindSummary } from './registry.js'

export function textRenderer(_args, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return [{ type: 'text', text }]
}

/**
 * Build the rptc_list report.
 * @param names - live registry names (sorted).
 * @param specOf - (name) => spec | undefined.
 * @param diskIds - ids in the persisted block.
 * @param toolExists - (name) => boolean (factory rows register outside the registry).
 */
export function buildListReport({ names, specOf, diskIds, toolExists }) {
  const lines = []
  lines.push(`Solidified tools (${names.length} managed live in this process):`)
  if (names.length === 0) lines.push('  (none — define one with rptc_define)')
  for (const toolName of names) {
    const spec = specOf(toolName)
    lines.push(`- ${toolName} (${stepKindSummary(spec.steps)}) — ${spec.description}`)
    lines.push(`  persisted: ${diskIds.includes(toolName) ? 'yes' : 'no'}`)
  }
  const diskOnly = diskIds.filter((id) => !names.includes(id))
  if (diskOnly.length > 0) {
    lines.push('')
    lines.push('From the persisted block (factory rows):')
    for (const id of diskOnly) {
      lines.push(`- ${id} ${toolExists(id) ? '(live)' : '(not loaded — will load for new sessions)'}`)
    }
  }
  return lines.join('\n')
}

/**
 * The five management tool definitions. `execute` delegates entirely to the
 * injected service: { list, define, update, undefine, persist }.
 */
export function managementToolDefinitions(service) {
  return [
    {
      name: 'rptc_list',
      description:
        'List the solidified RPTC tools: live registrations in this process (name, step count, description, persisted-on-disk state) and any tools found on disk but not live.',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: { schema: { type: 'string' }, render: textRenderer },
      async execute() {
        return service.list()
      },
    },
    {
      name: 'rptc_define',
      description:
        'Solidify a chain of tool calls into one reusable tool for this session. Provide a declarative spec: {name, description, parameters (JSON Schema), output: {schema}, steps: [{tool, args} | {program}]}. args values may be literals, $params.<name> references to call parameters, or $<n>.<field> references to earlier step results. A step may instead be a full run_code program: {program: "<TypeScript body>"} — inside it $params.* and $<n>.* are const declarations and tools.<name>(...) binds every visible tool (nested dispatch, same pipeline as direct steps; catch ToolCallError). Every referenced tool must already exist (other solidified tools count — define dependencies first). The tool is available from the next request, both natively and inside run_code.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: {
            type: 'string',
            description: 'snake_case verb_noun, matching [a-z][a-z0-9_]*',
          },
          description: { type: 'string', description: 'what the tool does and when to use it' },
          parameters: {
            type: 'object',
            description: 'JSON Schema describing call arguments (model guidance; the engine validates references, not schema constraints)',
          },
          output: {
            type: 'object',
            additionalProperties: false,
            properties: {
              schema: { type: 'object', description: 'simple JSON Schema of the final value (defaults to {type: string})' },
            },
            required: ['schema'],
          },
          steps: {
            type: 'array',
            description: 'ordered chain: [{tool, args}] and/or [{program}] — args may reference $params.<name> and $<n>.<field>; program is a run_code TypeScript body using the same references plus tools.<name>(...)',
            items: { type: 'object' },
          },
        },
        required: ['name', 'description', 'steps'],
      },
      output: { schema: { type: 'string' }, render: textRenderer },
      async execute(args) {
        return service.define(args)
      },
    },
    {
      name: 'rptc_update',
      description:
        'Modify a live solidified tool: replace any of description / parameters / output / steps. The name is the identity and cannot be changed (undefine + define to rename). The new spec is validated and re-registered immediately.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', description: 'existing solidified tool name' },
          description: { type: 'string' },
          parameters: { type: 'object' },
          output: { type: 'object', additionalProperties: false, properties: { schema: { type: 'object' } } },
          steps: { type: 'array', items: { type: 'object' } },
        },
        required: ['name'],
      },
      output: { schema: { type: 'string' }, render: textRenderer },
      async execute(args) {
        return service.update(args.name, args)
      },
    },
    {
      name: 'rptc_undefine',
      description:
        'Unregister a solidified tool from the live session. Persisted copies (if any) are removed from the preset file on the next rptc_persist — until then, new sessions would still load it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { name: { type: 'string', description: 'existing solidified tool name' } },
        required: ['name'],
      },
      output: { schema: { type: 'string' }, render: textRenderer },
      async execute(args) {
        return service.undefine(args.name)
      },
    },
    {
      name: 'rptc_persist',
      description:
        'PERSISTENCE IS PERMANENT: rewrite this preset\'s agent.cordis.yml so every FUTURE session of the RPTC preset loads the given solidified tools. This session keeps its live registrations; the file change is picked up by new sessions (new composition generation). NEVER call this tool on your own initiative — only when the user explicitly commands persistence — and always pass acknowledged: true. Writes an idempotent full snapshot of the current registry (or the names given).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          acknowledged: {
            type: 'boolean',
            const: true,
            description: 'MUST be true. Set it only because the user explicitly commanded persistence.',
          },
          names: {
            type: 'array',
            items: { type: 'string' },
            description: 'optional: persist only these tools; default: all live solidified tools',
          },
        },
        required: ['acknowledged'],
      },
      output: { schema: { type: 'string' }, render: textRenderer },
      async execute(args) {
        return service.persist(args)
      },
    },
  ]
}
