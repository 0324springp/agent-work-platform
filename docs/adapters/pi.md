# pi — 适配器笔记

## 结论

**最容易接入的一个**：纯 CLI + JSONL 事件日志 + 首行带 `cwd`。建议作为 M1/M2 的基准实现。

## 验证记录

- 启动命令：`pi`（`%APPDATA%\npm\pi.cmd` / `pi.ps1`）
- 验证环境：pi 1.0.0（M1 探测确认）
- 会话目录：
  ```
  %USERPROFILE%\.pi\agent\sessions\<workspace-slug>\<ISO时间戳>_<uuid>.jsonl
  ```
  例如：
  ```
  ~\.pi\agent\sessions\--D--work-code-my-project-my-project--\<ISO时间戳>_<session-id>.jsonl
  ```
- **workspace-slug 编码规则**：盘符与路径分隔符折叠为单个 `-`，两端补 `--`
  `D:\work\code\x` → `--D--work-code-x--`
- 单文件体积可达 2 MB+，纯追加写

### JSONL 首三行（样本，路径与会话 ID 已脱敏）

```jsonc
{"type":"session","version":3,"id":"<session-id>","timestamp":"<iso-time>","cwd":"D:\\work\\code\\my-project\\my-project"}
{"type":"model_change","id":"<message-a>","parentId":null,"timestamp":"...","provider":"Sensenova","modelId":"deepseek-flash"}
{"type":"thinking_level_change","id":"<message-b>","parentId":"<message-a>","timestamp":"...","thinkingLevel":"off"}
```

关键点：

- `type: session` 提供 `cwd` → **可直接映射到 Workspace，无需用户手动绑定**
- 事件之间用 `parentId` 组成**树**（支持分支/编辑重放），不是线性数组
- `type` 为判别字段 → normalizer 按类型分派

### 其它目录

```
~/.pi/agent/skills/           # 技能（含 archify 等，含较大示例资源，扫描时排除）
~/.pi/agent/pi-plan/checkpoints/<uuid>/*.json
```

## 推测（需抽样验证）

`type` 的完整集合大概率包含：`message` / `reasoning` / `tool_call` / `tool_result` /
`usage` 之类。需要在 M2 开始时对全部 jsonl 做一次 type 频次统计后定稿映射表。

## Normalizer 设计

```
type=session              → Session 元数据（id / startedAt / workspace）
type=model_change         → Session.model / provider
type=thinking_level_change→ 忽略（存入 payload_raw）
parentId 链               → turn 边界推断
其余                      → 按 type 映射到统一 Event.type，未知的落 raw
```

## 任务

- [x] M2-1 统计全部 `type` 频次与字段集合
- [x] M2-2 实现 `packages/parsers/src/pi.ts`
- [x] M2-3 用 `cwd` 自动建 Workspace（origin=import，默认在左栏隐藏）
