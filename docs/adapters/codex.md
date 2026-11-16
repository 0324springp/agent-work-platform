# Codex CLI — 适配器笔记

## 结论

CLI，可 PTY 交互，也可 `codex exec --json` 拿结构化流。历史优先读 rollout JSONL，
**不要碰 `logs_2.sqlite`**（124 MB 且是运行日志，不是会话）。

## 验证记录

```
%USERPROFILE%\.codex\
 ├─ sessions\            # 会话 rollout（JSONL，单文件数百 KB）
 ├─ archived_sessions\
 ├─ sqlite\
 │   ├─ codex.db / codex-dev.db      # 很小，像索引
 │   ├─ state_5.sqlite
 │   ├─ memories_1.sqlite
 │   ├─ goals_1.sqlite
 │   └─ logs_2.sqlite                # ≈124 MB，运行日志，排除
 ├─ thread-writer-locks\  # 说明存在多进程并发写，读取要容忍锁
 ├─ process_manager\      # 进程管理
 ├─ computer-use\         # 计算机操作
 ├─ node_repl\
 ├─ plugins\ skills\ rules\
 └─ .codex-global-state.json
```

CLI 在 `%APPDATA%\npm\codex.cmd`（另有 `%APPDATA%\Codex++`）。
验证环境：codex-cli 0.147.0（M1 探测确认）。

## 接入策略

| 能力 | 方案 |
|---|---|
| 交互 | PTY 跑 `codex`（TUI） |
| 结构化 | `codex exec --json`（headless），或读 sessions rollout |
| 历史 | `~/.codex/sessions/**` + `archived_sessions/**` |
| 状态 | `thread-writer-locks` 可辅助判断"是否正在写" |

## 待验证

- rollout 文件命名与内部事件 schema（`type` 取值、是否有 `cwd`、usage 字段）
- `thread-writer-locks` 的语义，能否作为 running 信号
- `archived_sessions` 与 `sessions` 是否会重复

## 任务

- [x] M2-1 抽样 rollout，定 schema
- [x] M2-2 `parsers/codex.ts`
- [ ] M1-1 注册表条目 + Doctor 探测（版本号、登录态）
- [ ] 排除 `logs_2.sqlite`、`computer-use` 等噪声目录
