# OpenCode — 适配器笔记

## 结论

OpenCode 提供 SDK/server 能力，**优先走 SDK，不要抓 TUI**——它是目前唯一能拿到稳定结构化数据的
CLI Agent，应该作为"理想接入形态"的参考实现。

## 验证记录

- 可执行：`%APPDATA%\npm\opencode.cmd`，另有 `opencode2.cmd`
- 验证环境：opencode v2.2.7（M1 探测确认）
- 支持 server 模式（有 SDK），可本地 HTTP/SSE 吃事件流

## 接入策略

| 能力 | 方案 |
|---|---|
| 交互 | SDK 会话 + 内嵌终端双通道（SDK 做主，PTY 做兜底） |
| 结构化 | SDK 事件流（消息 / 工具调用 / token） |
| 历史 | SDK 查询会话列表与消息 |
| 状态 | server 端返回 running/busy |

好处：不需要嗅探文件格式，不依赖磁盘位置，版本漂移由 SDK 兜住。

## 待验证

- 所用 opencode 版本对应的 SDK 包名与稳定性
- 是否可指定数据目录（便于我们做"独立 profile"）
- 与 `opencode2.cmd` 的关系（两个版本？）

## 任务

- [ ] M1-1 注册表条目（`control: pty`，`capabilities: [sdk]`）
- [x] M2-1 历史走只读 SQLite：`~/.local/share/opencode/opencode.db`
      （`session_v2` + `session_message`）
- [x] M2-2 对齐统一 `ArchivedEvent` schema
- [ ] M2-3 SDK 实时事件流（按需，历史已覆盖）
