# dsh-rptc 设计决议记录

本文档沉淀 RPTC 模式的设计过程：源码勘察结论、约束、取舍与最终决议。2026 年与用户共同设计后实现。

## 0. 背景与目标

用户要求构建一个新模式 **RPTC**，功能包括：

1. 平时是普通模式与 PTC 模式的超集（如何做到？）
2. 把一次 PTC 串联的数个 Tool 固化为一个 Tool；可以 Cordis 式地注册/注销/修改；系统提示词强烈建议这么做；构建的 Tool 尽可能可复用（如何做到？）
3. 用户明确命令后，把新 Tool 持久化（到哪？）

## 1. 源码勘察结论（规矩与惯例）

- **「PTC 模式」就是内置 `code` preset**：`code = standard 完整拷贝 + tool-presentation(mode: code)`。普通模式 = `standard`。因此"超集"在 DSH 中有原生表达：`tool-presentation(mode: both)`。
- **preset = 目录**（`agent.cordis.yml` + `preset.yml` + 可选 `skills/`）。用户 preset 住 `$DSH_HOME/.agent-presets/<id>/`（`includeUserRoot` 自动发现，零配置）。创作即拷贝；随附 preset 不可改（升级覆盖）。
- **挂载不变量**：preset 行发布服务必须放进 `isolate` realm（否则第二个会话冲突，mount 审计拒绝）。验证手段：`agentPresets.standingKeyFor(id)`。
- **代际机制**：常驻组装以 `agent.cordis.yml` 的 stamp（mtime+size）为键——**持久化必须写到组装文件本身**才会被新会话加载；其他文件的编辑不会被送达。
- **工具注册**：`ctx.tools.register(ToolDefinition)` 在 agent 作用域分层；嵌套分发 `ctx.tools.execute({..., parent: exec.token})` 走完整流水线（pre-execute → guards → execute → post-execute → result）。
- **Code Mode SDK 每次组装重新生成**：新注册的工具下一轮请求即进入 SDK（`tools.<name>(...)`）与原生 schema。
- **提示词段**：`ctx.systemPrompt.section({name, order, text})`；100–199 为工具引导区间。
- **文件写入**：`ctx.fs` 原子写 + 版本防护（`replaceIfVersion`）。
- **skills 随 preset 打包**：`skill-filesystem.customSkillDirs` + `baseUrl`（cordis preset 现成范例）。
- **本地 preset 的裸 import 解析坑**：用户目录向上找不到 harness 的 node_modules，`@deepseek-ai/*` 裸导入会失败（行名由宿主基址解析，但插件文件内的 import 不会）。
- **patch 机制**：`~/.dsh/cordis.patch.yml` 支持按 id 覆盖行配置；`dsh plugin --profile web add <pkg>` 是官方装包通道（转发 pnpm，支持 git URL）。

## 2. 决议

| # | 问题 | 决议 | 理由 |
|---|---|---|---|
| D1 | 超集如何做到 | 从 `code` 拷贝，`tool-presentation(mode: both)` | 原生 schema 直接可调（标准模式）+ run_code/SDK（PTC）；无 code-only 规则。代价：每请求固定 token 成本更高、KV 前缀更大——超集的明码标价 |
| D2 | 固化工具的规约形态 | **声明式链规约**（纯数据：`steps: [{tool, args}]`，`$params.*` 参数引用、`$n.*` 步骤结果引用） | 可序列化→可持久化/审查/diff/手改；参数化一等公民→可复用；链可引链→组合免费；每步走原生流水线。控制流（分支/循环/并发）留在 run_code 现写。否决"捕获 run_code 源码模板化重跑"：文本替换脆弱、不可审查、worker 往返重、实现重（留作 v1 后扩展） |
| D2b | 完整 run_code（修订） | 步骤形态扩展为 `{tool, args} \| {program}`：**程序步**内嵌完整 run_code 程序体，`$params`/`$n` 以**前导 const 声明**注入（绑定全局名禁止 `$`——运行时语言可移植子集），`tools.*` 绑定逐调用嵌套分发（parent=链 token）；程序步结果与声明式步骤结果双向流动 | 实现分模块：校验（C1）→前导生成（C2）→执行器（C3，契约：运行时成功字段 `value`，集成实测修正）→链分发（C4）→插件表面（C5）→真实 worker 集成证明（C6）；"捕获源码模板化重跑"仍否决——程序步是原样程序+注入常量，无文本替换 |
| D3 | 固化机制 | 零依赖插件 `lib/rptc.plugin.js`：isolate realm 内 `rptc` 服务 + 5 个管理工具；`lib/chain.js` 引擎编译 spec → ToolDefinition → `ctx.tools.register`；execute 用 `ctx.tools.execute` 嵌套分发（`parent: exec.token`） | 完全走 DSH 原生接缝；零裸依赖绕开解析坑（只允许 node: 内建与包内相对文件） |
| D4 | 可复用性如何保证 | 系统提示词（persona + `rptc:rules` 段 order 90）强建议：链第二次出现即固化；一切变化量参数化；动词_名词命名；精确 schema；小链优于巨链；链可引链（先定义依赖）；固化后立刻改用。配套 `solidify-workflows` skill | 参数化 + 组合性 + 类型化接口 = 复用生态 |
| D5 | 持久化到哪 | `$DSH_HOME/.agent-presets/rptc/agent.cordis.yml` 的 `# ── RPTC persisted ──` 区块（每工具一行 `name: './lib/rptc-tool.js'` + `config.spec`），`rptc_persist` 全量幂等快照重写 | 文件是唯一组装编辑器（代际机制）；用户自有根；不碰宿主；升级可合并 |
| D6 | 持久化门禁 | 仅用户明确命令：工具描述明示 + `acknowledged: true` 必填（const: true） | 无审批弹窗会话中唯一诚实的执行层约束；会话内动态插件机制同理 |
| D7 | 交付形态 | npm 包 `dsh-rptc`（带 preset），README 建议 git 安装：`dsh plugin --profile web add git+...` + `npx dsh-rptc install --default` | 用户指定（不推 NPM，git 安装即可升级）；官方装包通道转发 pnpm 支持 git URL |
| D8 | 安装器 | `install.mjs`：在 `$DSH_HOME/.agent-presets/rptc` 建立**真目录**（`agent.cordis.yml`/`preset.yml` 同步拷贝，重装保留持久化区块；`lib/`/`skills/` junction 指向包内）。`--copy` 全拷贝；`--default` 写 settings.yaml | **整目录 junction 被否决**：集成探针发现 roster 的 `scanRoot` 用 `isDirectory()` 过滤，链接目录被跳过（Windows 上 junction 的 Dirent 是 symlink）。真目录 + 子目录链接兼得"实时代码"与"可发现性" |
| D9 | 默认模式 | `agent-presets.default` 改为 `rptc`（用户确认） | 只影响新会话；其他模式仍可手动选择 |
| D10 | 是否含 cordis 工具集 | 不含（用户确认） | RPTC 定位日常超集；固化机制本身即 Cordis 式；最小信任面 |

## 3. 持久化语义

- `rptc_persist` 重写区块 → `agent.cordis.yml` stamp 变化 → 新会话挂载新代际（自动加载固化工具）；当前会话保留运行中的注册。
- 运行中的固化工具对同进程所有 RPTC 会话可见（同代际共享层）；持久化使其跨重启。
- `rptc_undefine` 只注销运行时；磁盘副本在下次 `rptc_persist` 时移除（快照语义）。

## 4. 验证（已执行）

1. **单元**：`test/engine.test.mjs` —— 规约校验（命名/前向引用/空步骤）、引用解析（整值/内嵌/缺参报错）、嵌套分发执行（parent token、signal/agent 透传、错误定位、上下文延迟）、持久化区块往返（loader 方言重新解析、升级合并、清空）。全绿。
2. **挂载（探针迭代）**：独立 Cordis root + Loader + group builtin + `standingKeyFor`。发现的问题全部修复：
   - 用户目录裸导入失败 → `PresetTree.import` 用宿主 base（探针需给 root 设 file:// baseUrl）；
   - 整目录 junction 被 `scanRoot` 跳过 → 混合布局（D8）；
   - 插件内取组装路径必须用 `ctx.baseUrl`（Include 改写为 roster 视角的组装目录），不能用 `import.meta.url`（Node 对模块 URL 解析真实路径，链接安装下会写错文件——集成探针当场抓到并修复）。
3. **集成**：`test/integration.probe.mjs` —— 真实 `tools`/`systemPrompt`/`fs` 服务 + 真实常驻挂载 + 真实工具流水线：挂载 → 工具可见 → 空列表 → `rptc_define`（含重名/未知步骤拒绝）→ 执行链（嵌套分发返回值正确）→ `rptc_persist` 门禁（无 ack 拒绝）→ 写入区块 → 注销 → 代际重挂载 → **持久化工具从磁盘复活并可执行** → 快照清空 → 再挂载 → 工具消失。全绿。
4. **真实会话**：headless profile 验证了普通装配（该 profile 无 roster，仅全局层）；真实 RPTC 会话留给用户在 Web GUI 新建会话实测（`rptc_list` → `rptc_define` → 用户下令 `rptc_persist` → 再开会话仍在）。
5. **指引正确性（三层永久测试）**：见 `test/guidance/`。组装层（`composition.test.mjs`，结构不变量）、渲染层（`render.test.mjs`，rptc:rules 段与门禁文本确实进入组装提示词；实测抓到 `rptc_list` 的 `parameters` 缺 `type:'object'` 被 provider 拒绝并修复）、行为层（`run-eval.mjs`，10 个边界场景对真实 DeepSeek 会话日志做 `tool/call` 断言；评测用一次性假 DSH_HOME 隔离，永不触碰真实安装）。
6. **第一性可测性重构**：引擎与插件按第一性拆为独立模块，每个模块配独立不变量测试（`test/*.test.mjs`，全部可无 harness 运行）——`refs.js`（引用语义）、`program-preamble.js`（注入安全）、`program-step.js`（运行时桥接）、`registry.js`（生命周期，注入接缝）、`persist-service.js`（门禁+版本防护，假 fs）、`management-tools.js`（schema+委托）、`doctrine.js`（提示词文本单一来源）；`rptc.plugin.js` 降为薄组合层。
7. **提示词显眼度**：`rptc:headline` 段（order -90）紧跟身份行、先于 persona 渲染，是能力清单；`rptc:rules`（order 90）承载完整纪律；doctrine.js 单一文本源，`doctrine.test.mjs` 钉死源顺序与 `render.test.mjs` 钉死渲染位置。
