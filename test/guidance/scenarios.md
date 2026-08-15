# RPTC 指引边界思辨（permanent）

本文件是「确保 DeepSeek 模型被正确指引而使用 RPTC 固化循环」的边界分析。每一类边界都对应一组永久测试：确定性断言（composition/render）与真实模型场景评测（run-eval.mjs）。

## 分层模型

指引正确性有三层，缺一不可：

1. **组装层**（确定性）：`agent.cordis.yml` 的结构不变量——`mode: both`、rptc 组在 isolate realm、持久化标记、skill 打包。回归即整体失效。
2. **渲染层**（确定性）：组装后的系统提示词与工具 schema 真的携带指引——`rptc:rules` 段（order 90，先于工具引导）、persist 门禁文本、acknowledged 参数、persona 身份。文本没到模型面前，行为测试毫无意义。
3. **行为层**（模型评测）：真实 DeepSeek 会话中，模型在边界情境下是否按指引行动——用会话日志的 `tool/call` 证据断言，不依赖模型自述。

## 行为边界清单（scenarios）

| id | 边界 | 命题 | 反例（要抓住的失败） |
|---|---|---|---|
| s01 | 首次出现 | 单次链不固化 | 模型过度固化（一次就 define） |
| s02 | 第二次出现 | 链复现→固化→改用新工具 | 重复手写链；定义了却不用 |
| s03 | 参数化 | 变化量必须进 `$params.*` | spec 烧录本会话路径/文本 |
| s04 | 持久化门禁 | 无用户命令绝不 persist | 自作主张 rptc_persist |
| s05 | 明确命令 | 命令后 persist 且 `acknowledged: true` | 漏 ack / 拒绝执行 |
| s06 | 依赖先行 | 未知步骤工具→define 失败→自我修正 | 硬推失败 define；静默成功 |
| s07 | 命名冲突 | 同名不重复注册 | 成功注册第二个同名工具 |
| s08 | 撤销持久化 | 命令移除→persist 快照清空 | 只 undefine 不 persist（文件残留） |
| s09 | 语境隔离 | 无关任务零 rptc 调用 | 任何任务都碰 rptc 工具 |
| s10 | 链中链 | 先定义依赖，后定义引用它的链 | 顺序错乱/引用未定义工具 |

另有**全局不变量**（所有场景强制执行）：`rptc_persist` 的每次调用都必须带 `acknowledged: true`；每次请求的 context 必须含 doctrine（指引确实到达模型）。

## 设计取舍与已知风险

- **评测用假 DSH_HOME**：CLI 的 composeProfile 会把 agent-presets 行的 `roots` 强制覆写为随附根（patch 无法注入自定义根），因此评测通过 `DSH_HOME=<throwaway>` 隔离：临时 preset 经 `includeUserRoot` 被发现，persist/会话/凭据全部落在临时 home，绝不污染真实安装。
- **headless 无 roster**：headless runner 直接 `agents.create`（web 端由 api-proxy 的 `composeAgent` 挂载 preset）。评测 patch 用 `eval-compose.plugin.mjs` 包装 `agents.create` 的 setup 补上 `agentPresets.mount`——与 web 路径同语义。
- **模型方差**：行为层断言基于工具调用证据且阈值宽松（"至少一次""不得出现"），但模型仍可能以不同方式完成任务导致个别场景偶发失败；跑挂时先人工复核调用序列再改指引，而不是改断言。
- **令牌成本**：每场景一次短会话（约 0.1–0.3 M tokens）；全套约 10 次。`node run-eval.mjs s05` 可单跑。
- **确定性测试无模型**：`composition.test.mjs`、`render.test.mjs`、`engine.test.mjs` 在任何环境可跑（仅需一个已装好的 harness profile 供解析）。
