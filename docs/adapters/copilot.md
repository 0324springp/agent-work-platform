# Copilot CLI — 适配器笔记

## 结论

CLI（GitHub 官方 `@github/copilot`），可 PTY 交互。历史是**事件流 JSONL**：
`~/.copilot/session-state/<sessionId>/events.jsonl`，一行一个带类型的事件。
另有 `session-store.db`（SQLite）存会话摘要与轮次，但事件流已经够用，先不接 SQLite。

## 验证记录

- 启动命令：`copilot`（`%APPDATA%\npm\copilot.cmd`）
- 验证环境：GitHub Copilot CLI 1.0.118
- 目录：

```
%USERPROFILE%\.copilot\
 ├─ session-state\<sessionId>\
 │   ├─ events.jsonl                 # 事件流（要读的）
 │   ├─ workspace.yaml               # 工作区 / 仓库信息
 │   └─ checkpoints\ rewind-file-snapshots\
 ├─ session-store.db                 # SQLite：sessions / turns / checkpoints（暂未接）
 ├─ sidebar-sessions-state\<hash>.json   # 工作区 → 会话 id 列表
 ├─ logs\  servers\  installed-plugins\  ide\
 └─ settings.json  config.json  permissions-config.json
```

### 事件类型（1.0.x 采样）

| type | data 关键字段 | 归档处理 |
|---|---|---|
| `session.start` | `sessionId` / `context.cwd` / `startTime` | 会话 id + cwd + 起始时间 |
| `session.model_change` | `newModel` | 模型（`auto` 是路由模式，跳过） |
| `session.auto_mode_resolved` | `chosenModel` | Auto 模式解出的真实模型 |
| `user.message` | `content` | 用户消息（`transformedContent` 是注入后的版本，不取） |
| `assistant.message` | `content` / `toolRequests` / `model` | 回答 + 工具调用 |
| `session.usage_record` | `usage.inputTokens` / `outputTokens` / `model` | token 用量 |
| `assistant.turn_start` / `assistant.turn_end` | `turnId` | 轮次边界 |
| `session.shutdown` / `abort` | — | 会话结束 / 中断 |
| `instruction.update` / `session.info` / `system.message` / `session.tool_baseline` | — | 忽略（系统提示与目录） |

关键点：

- **模型名在 `session.model_change` 里常是 `auto`**，真实模型看 `session.auto_mode_resolved.chosenModel`
- 工具调用挂在 `assistant.message.data.toolRequests` 里，字段名在不同版本间不统一
  （`toolName`/`name`、`arguments`/`input`），解析器做了兼容
- 计费不是美元，是 premium request / AI credit（`usage.copilotUsage.totalNanoAiu`），
  成本列统一留空，不硬折算

## 接入策略

| 能力 | 方案 |
|---|---|
| 交互 | PTY 跑 `copilot`（TUI） |
| 历史 | `~/.copilot/session-state/*/events.jsonl` |
| 标题 | 首条用户消息（`session-store.db` 里有 summary，可后续接） |
| 成本 | 不折算 |

## 待验证

- `session-store.db` 的 `sessions.summary` 是更准的会话标题，接 SQLite 后可替换首条消息标题
- `forge_trajectory_events` 表存工具调用轨迹，目前是空的
- 未知事件类型的兜底映射（按 `tool.*` 命名猜工具事件）需要更多样本验证

## 任务

- [x] 抽样 events.jsonl，定事件类型
- [x] `packages/parsers/src/copilot.ts`
- [x] 注册表条目 + Doctor 探测
- [ ] 接 `session-store.db` 取会话摘要标题
