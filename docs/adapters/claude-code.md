# Claude Code CLI — 适配器笔记

## 结论

CLI，可 PTY 交互。历史是**每会话一个 JSONL**，落在 `~/.claude/projects/<项目slug>/<sessionId>.jsonl`，
一行一条事件，字段比 Codex 的 rollout 还杂：正文、思考、工具调用混在 `message.content` 数组里，
另外还有一堆系统提示行（attachment）不能进时间线。

## 验证记录

- 启动命令：`claude`（原生安装器在 `%USERPROFILE%\.local\bin\claude.exe`，npm 安装为 `%APPDATA%\npm\claude.cmd`）
- 验证环境：Claude Code 2.1.334（会话文件里的 `version` 字段一致）
- 会话目录：

```
%USERPROFILE%\.claude\
 ├─ projects\<项目slug>\<sessionId>.jsonl   # 会话正文（唯一要读的）
 ├─ history.jsonl                            # 只是输入历史，不是会话
 ├─ backups\ cache\ downloads\ ide\        # 与会话无关
 ├─ plugins\ skills\ shell-snapshots\ session-env\ telemetry\
 ├─ settings.json  CLAUDE.md
 └─ .last-update-result.json
```

- **项目 slug 编码**：盘符与路径分隔符折叠为单个 `-`，两端补 `--`
  （与 pi 的规则一致）：`D:\work\code\x` → `D--work-code-x`

### 行类型（2.1.x 采样）

| type | 说明 | 归档处理 |
|---|---|---|
| `user` | 用户发言 / 工具结果（`message.content` 为数组时含 `tool_result` 块） | 消息 + 工具结果 |
| `assistant` | `message.content` 混排 `thinking` / `text` / `tool_use`，带 `usage` | 思考 / 消息 / 工具调用 |
| `system` | `subtype=init` 带 cwd / version / model，其余是横幅与本地命令 | 只取 init 的元信息 |
| `attachment` | 系统提示（环境、技能、指令、日期） | 忽略 |
| `ai-title` | 会话标题 | 当标题（优先于首条用户消息） |
| `cost-state` | `totalCostUSD` + `modelUsage` 汇总 | 当成本与 token 兜底 |
| `last-prompt` | 最近一次输入 | 标题兜底 |
| `file-history-snapshot` / `mode` / `permission-mode` / `queue-operation` / `tools-used` / `api-request*` | 快照与状态 | 忽略 |

关键点：

- `isMeta: true` 是框架合成的提示，`isSidechain: true` 是子代理旁支，**都不进主时间线**
- 工具结果只带 `tool_use_id`，靠前面 `tool_use.id` 反查工具名，解析器里维护了一张映射表
- `message.model` 尾部可能带上下文标记（`claude-sonnet-4[1m]`），归档里去掉

## 接入策略

| 能力 | 方案 |
|---|---|
| 交互 | PTY 跑 `claude`（TUI） |
| 历史 | `~/.claude/projects/**/*.jsonl` |
| 标题 | `ai-title` → 首条用户消息 → `last-prompt` |
| 成本 | `cost-state.totalCostUSD`（唯一给美元成本的 CLI） |
| token | 逐条 `usage`：输入含缓存命中与缓存写入，输出另计 |

## 待验证

- `compact_boundary` / `summary` 行在长会话压缩后的结构（当前版本未采样到）
- 子代理（Task）会话是否单独落文件——目前只看到旁支写在主文件里
- `usage` 的 `server_tool_use`（web search 计费）没有折算进成本

## 任务

- [x] 抽样 JSONL，定行类型与字段
- [x] `packages/parsers/src/claude-code.ts`
- [x] 注册表条目 + Doctor 探测
- [ ] 长会话压缩后的 `summary` 行归一化
