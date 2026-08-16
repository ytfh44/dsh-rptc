---
name: solidify-workflows
description: Author and manage RPTC solidified tools — declarative chain specs that freeze recurring multi-tool workflows into one reusable tool. Use when defining (rptc_define), modifying (rptc_update), removing (rptc_undefine), inspecting (rptc_list), or persisting (rptc_persist) a solidified tool, or when asked how to make a tool chain reusable.
---

# Solidify Workflows (RPTC chain specs)

RPTC solidification turns a recurring chain of tool calls into **one reusable tool**. A solidified tool is a declarative **chain spec** — plain JSON data — compiled at registration into a real `ToolDefinition` whose `execute()` re-dispatches every step through the host tools pipeline (nested dispatch with the outer call's token as parent). Because a spec is data, it can be persisted into the preset composition (`rptc_persist`, user-commanded only), diffed, reviewed, and hand-edited.

## When to solidify

- The same chain appears a **second time** in a session — define it immediately.
- You foresee reuse (a workflow the user runs repeatedly).
- The chain is mechanical: fixed order, fixed tools, inputs vary.

Do NOT solidify: single tool calls (just call the tool), or flows that need branching/looping/concurrency — write those as `run_code` programs (PTC) instead. Solidification harvests fixed-order pipelines; control flow stays in code.

## Spec format

```yaml
name: collect_commit_stats        # snake_case verb_noun, [a-z][a-z0-9_]{0,63}
description: 汇总某仓库近 N 天提交人的提交数与改动行数   # what + when to use
parameters:                       # JSON Schema for call args (model guidance)
  repo:  { type: string }
  days:  { type: integer, minimum: 1 }
output:                           # simple JSON Schema of the final value
  schema: { type: string }
steps:
  - tool: pwsh
    args:
      command: "git -C $params.repo log --since='$params.days days ago' --format='%an' | sort | uniq -c | sort -rn"
  - tool: read_file
    args:
      path: $1.stdout
  - tool: web_search
    args:
      query: "$params.repo $2.title 最新动态"
```

## Reference syntax

| Token | Meaning |
|---|---|
| `$params.<name>` | the tool's call argument (dotted path OK) |
| `$<n>` / `$<n>.<field>` | result of step n (1-based), or a field of it |
| anything else | literal JSON — nested objects/arrays resolve recursively |

- Whole-value reference: the arg IS exactly `$params.repo` or `$2.title`.
- Embedded reference: the string contains tokens, e.g. `"git -C $params.repo log"`; non-string referenced values are JSON-stringified inside the string.
- References may only point at **earlier** steps (no forward refs) — validated at define time.
- Missing refs fail with a clear step-scoped error at execution; optional data should be passed as parameters with defaults the chain handles.

## Program steps (full run_code inside a tool)

A step may be a **complete run_code program** instead of a declarative call —
use it whenever the chain needs control flow (branching, loops, concurrency,
error recovery) beyond fixed order:

```yaml
steps:
  - tool: glob
    args: { pattern: "*.md", path: $params.dir }
  - program: |
      const files = $1.paths
      const results = []
      for (const file of files.slice(0, 3)) {
        try {
          const text = await tools.read_file({ path: file })
          results.push({ file, head: text.slice(0, 80) })
        } catch (error) {
          results.push({ file, error: error.message })   # ToolCallError
        }
      }
      return results
```

Rules:

- The body is an async function body (erasable TypeScript; `await`/`return` legal at top level), exactly like `run_code`.
- **`$params.*` and `$<n>.*` are const declarations** injected before the body — the same vocabulary as declarative args, so `$1.paths` above is the glob step's result. Values are embedded as JSON literals (injection-safe).
- **`tools.<name>(...)` binds every visible tool** — including other solidified tools (chain-in-chain through programs is free). Each call re-enters the full pipeline as a nested dispatch: approval, guards, timeout, results and deferred context all apply, and the call carries the chain's execution token.
- A failed tool call rejects with `ToolCallError` — `catch (error)` and inspect `error.toolName` to recover.
- Return the canonical JSON value; returning nothing yields `null` for later steps.
- Programs run in the worker runtime with the usual budgets; logs from `console.log` are captured into the step error text on failure.
- Validation treats `$<n>`-shaped tokens anywhere in the program text as step references: avoid `$1.99`-style literals in program text unless you mean a reference.

## Reusability rules (the point of the exercise)

1. **Parameterize everything that varies** — paths, keys, targets, thresholds, texts. Never bake in values from this session; a solidified tool outlives the session.
2. **One tool = one workflow**. Prefer small chains over mega-tools; compose big workflows from small solidified tools.
3. **Chains may call other solidified tools** — composition is free. Define dependencies first (existence is checked at define time).
4. **Precise schemas**: `parameters` guides the caller; keep `output.schema` in the registry-supported subset (`type`, `properties`/`items`, `oneOf`, annotation keywords).
5. Name like a verb: `collect_commit_stats`, `download_and_unzip`, `summarize_diff`.

## Lifecycle

- `rptc_define {name, description, parameters, output, steps}` — register live; available natively and as `tools.<name>(...)` in `run_code` from the next request.
- `rptc_update {name, ...patch}` — replace description/parameters/output/steps; name is identity.
- `rptc_undefine {name}` — remove live. Persisted copies only disappear from disk on the next `rptc_persist`.
- `rptc_list` — live registrations + persisted state (reads the preset file).
- `rptc_persist {acknowledged: true}` — **only on explicit user command**. Rewrites the `# ── RPTC persisted ──` block of `agent.cordis.yml` (full idempotent snapshot; optional `names` filter). New sessions of the RPTC preset then load the tools; the current session keeps its live registrations.

## Persistence facts

- Persisted rows share one factory: `name: './lib/rptc-tool.js'`, `config.spec` = the spec. Hand-editing specs in `agent.cordis.yml` is supported (new sessions pick them up).
- The persisted block is the ONLY thing `rptc_persist` touches; it never edits other rows, so upgrading the preset is safe (re-install merges the block).
- Tools solidified live are shared by all RPTC sessions in the running process (same composition generation); persistence is what makes them survive restarts.

## Pitfalls

- `$2` references step **2**, not the second *result* — indices are 1-based step numbers.
- Don't reference a later step (rejected at define).
- Don't name tools `run_code` or anything already registered (conflict check at define).
- Don't `rptc_persist` without the user's explicit command — it changes the composition for every future session.
