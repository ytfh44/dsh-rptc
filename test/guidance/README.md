# 指引测试（guidance tests）

三层永久测试，确保 DeepSeek 模型被正确指引而使用 RPTC 固化循环：

| 层 | 文件 | 成本 | 断言什么 |
|---|---|---|---|
| 组装层 | `test/composition.test.mjs` | 无模型 | `agent.cordis.yml` 结构不变量（mode:both、isolate realm、标记、skill 打包、标准行齐全） |
| 渲染层 | `test/guidance/render.test.mjs` | 无模型 | 组装后的系统提示词含 `rptc:rules`（order 90 先于工具引导）、工具 schema 与门禁文本、ack 参数、执行门禁 |
| 行为层 | `test/guidance/run-eval.mjs` | 每场景一次短模型会话 | 10 个边界场景（见 [scenarios.md](scenarios.md)），从会话日志断言 `tool/call` 证据 |

## 运行

```powershell
node test/composition.test.mjs            # 组装层（快）
node test/guidance/render.test.mjs        # 渲染层（快）
node test/guidance/run-eval.mjs           # 行为层（全套，约 10 次模型会话）
node test/guidance/run-eval.mjs s02 s05   # 只跑指定场景（id 前缀）
```

行为层前置条件：`dsh` 在 PATH（Windows 用 `where dsh.cmd` 解析）、headless profile 可用（首次 `dsh --profile headless "hi"` 会自动初始化）、真实 home 有凭据（settings.yaml + .credentials.yaml 会被复制进临时 home）。

## 隔离保证

- 评测使用**一次性假 DSH_HOME**（`os.tmpdir()` 下）：临时 preset 副本（lib/skills 为 junction）、复制的凭据/settings、独立 sessions。
- 评测中的 `rptc_persist` 只写临时 preset 的 `agent.cordis.yml`，**永远不会触碰真实安装**（`~/.dsh/.agent-presets/rptc`）。
- 唯一跨进程副作用：每次运行在假 home 的 sessions 里留痕（随假 home 一并删除）。

## 为什么 CLI 的 roots 覆写不影响评测

`dsh` 的 `composeProfile` 会把 agent-presets 行的 `roots` 强制替换为随附 preset 根（patch 无法注入自定义根），所以评测不试图加根，而是让临时 preset 走默认的 `includeUserRoot`（假 home 的 `.agent-presets`）。这与真实部署的发现路径完全一致。
