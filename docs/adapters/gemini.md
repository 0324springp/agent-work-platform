# Gemini CLI — 适配器笔记

## 结论

CLI，可 PTY 交互。历史是**会话检查点 JSONL**：`~/.gemini/tmp/<项目slug>/chats/session-<时间戳>-<id>.jsonl`，
结构比 Claude Code 干净，但有两个坑：会话文件**不带 cwd**，思考内容是**流式碎片**。

## 验证记录

- 启动命令：`gemini`（`%APPDATA%\npm\gemini.cmd`）
- 验证环境：Gemini CLI 0.72.0
- 目录：

```
%USERPROFILE%\.gemini\
 ├─ tmp\<项目slug>\
 │   ├─ chats\session-<ISO时间戳>-<id>.jsonl   # 会话检查点（要读的）
 │   ├─ logs.json                              # 只是输入历史，不是会话
 │   └─ .project_root                          # 项目根路径（小写）
 ├─ history\<项目slug>\                         # 旧版本的会话位置
 ├─ config\  antigravity\  settings.json  state.json  projects.json
 └─ .env  google_accounts.json
```

### 行类型（0.72.x 采样）

| 行 | 说明 | 归档处理 |
|---|---|---|
| `{"sessionId","projectHash","startTime","lastUpdated","kind":"main"}` | 会话元信息 | id + 起始时间 |
| `{"id","timestamp","type":"user","content":[{"text"}]}` | 用户发言 | 消息 |
| `{"id","timestamp","type":"gemini","content","thoughts","model","tokens"}` | 模型回答 | 思考 + 消息 + 模型 + token |
| `{"$set":{...}}` | 元数据补丁（`lastUpdated` / `memoryScratchpad`） | 忽略 |

关键点：

- **首条 user 消息是框架注入的 `<session_context>`**（环境、目录树、日期），不是用户发言，
  归档里要过滤——但它带着 `**Workspace Directories:**`，**cwd 只能从那里捞**
- `thoughts` 是流式碎片：`subject` 为空表示同一条思考的续写，碎片边界落在词与词之间，
  直接拼接会变成 `Theuserisasking`，解析器按「两侧都是 ASCII 字母数字则补一个空格」还原
- `tokens` 给 `input` / `output` / `cached` / `thoughts`

## 接入策略

| 能力 | 方案 |
|---|---|
| 交互 | PTY 跑 `gemini`（TUI） |
| 历史 | `~/.gemini/tmp/*/chats/*.jsonl`（兼容旧版 `history/*/chats`） |
| cwd | 从 `<session_context>` 的 Workspace Directories 解析 |
| 标题 | 首条真实用户消息 |
| 成本 | 无（Gemini CLI 本地不落成本） |

## 待验证

- `~/.gemini/projects.json` 与 `state.json` 里可能有更准的项目路径映射，暂未接入
- 工具调用在检查点里的记录方式（本次样本没有工具调用，只有消息与思考）
- 新版把会话挪到 `history/` 之后的目录结构差异

## 任务

- [x] 抽样检查点文件，定行类型
- [x] `packages/parsers/src/gemini.ts`
- [x] 注册表条目 + Doctor 探测
- [ ] 工具调用 / 工具结果归一化（等样本）
