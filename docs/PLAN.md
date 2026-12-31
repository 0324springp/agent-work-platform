# AgentWorkPlatform 设计方案

> 版本 v1 · Windows 单平台 · 本地优先，无后端服务

## 1. 定位

**所有本地编程 Agent 的统一控制台 + 统一历史 + 统一审阅。**

不是"统一终端"——因为待接入的 Agent 里有相当比例是桌面 GUI 应用，无法用 PTY 覆盖。
产品价值落在三个统一上：

1. **统一会话管理**：一个界面看到所有 Agent 的会话、状态、token/成本、改动
2. **统一历史归档**：跨 Agent 的全文检索，会话可回放，不依赖各家的客户端
3. **统一 Diff 审阅**：所有 Agent 的改动汇入一个审阅队列，hunk 级接受/回滚

## 2. 关键决策

| # | 决策 | 理由 |
|---|---|---|
| 1 | Electron + React + TS | node-pty / xterm.js 在 Windows 最成熟 |
| 2 | 仅 Windows | ConPTY、Win32 窗口控制、Job Object 都是一次性投入，先做深 |
| 3 | 原始优先（raw-first） | 事件先原文落盘，视图派生 → 改解析器不迁数据 |
| 4 | 分层适配器，能力位驱动 | 上层只认 `kind` / `control`，不认具体 Agent |
| 5 | GUI 默认 L1 监护 + L2 只读缩略图 | L3 `SetParent` 破坏 DPI/焦点/模态的风险高，仅作为实验开关，失败回退缩略图 |
| 6 | 独立原生进程 `agent-bridge.exe` | 不走 N-API，Electron 升级不需重编，崩溃不带走主进程 |
| 7 | 并行必须 worktree 隔离 | 多个 Agent 写同一目录必然互相破坏 |
| 8 | 主流 CLI Agent 全接入 | Claude Code / Gemini CLI / Copilot CLI 的会话文件格式各不相同，但都能落到同一套统一事件模型；每个 Agent 一个 normalizer 的成本可控 |

### GUI 整合三档

- **L1 监护**：探测安装 → 启动/关闭进程树 → 找主窗口 → 前置聚焦 → 上报状态
- **L2 缩略图**：`DwmRegisterThumbnail` 把目标窗口画面投到工作台卡片（只读预览）
- **L3 嵌入**：`SetParent` 原生嵌入 —— **实验开关**，默认关闭；不可用时自动回退 L2
  （以上为设计 v1 决策；实现现状：按窗口 `exstyle` 自动选择子窗口 / 浮层嵌入，
  Qoder 打开即嵌入，键盘输入已可作用于嵌入窗口）

## 3. 架构

```
┌───────────────────── Electron 主进程 ─────────────────────┐
│ AgentRegistry │ ProcessSupervisor │ PtySession │ Store      │
│ Discovery(watch) │ Sniffer │ Normalizers │ ChangeSet        │
└──────────┬──────────────────────────────────┬─────────────┘
           │ 类型化 IPC (zod 校验)              │ JSON-RPC / named pipe
┌──────────┴──────────┐            ┌──────────┴─────────────┐
│ Renderer (React)    │            │ agent-bridge.exe        │
│ Sessions / Terminal │            │ EnumWindows / Focus     │
│ Transcript / Diff   │            │ DwmRegisterThumbnail    │
│ Activity Panel      │            │ Job Object / killTree   │
└─────────────────────┘            │ WS_CHILD 子窗口承载缩略图 │
                                   └────────────────────────┘
```

### 缩略图实现要点

Electron 通过 `win.getNativeWindowHandle()` 把 HWND 交给 bridge；bridge 在该窗口内创建
`WS_CHILD` 子窗口、注册 DWM 缩略图、按 IPC 传入的矩形定位。画面只读，点击穿透回工作台
执行"聚焦原窗口"。

### 分层

```
apps/desktop
 ├─ main/       进程监管、PTY、fs watch、SQLite、会话发现、native-agent（内置 pi 会话托管与模型合并）
 ├─ preload/    contextIsolation + 类型化 IPC
 └─ renderer/   React + Vite + xterm.js
packages/core       领域模型、IPC 契约与纯逻辑（等待检测 / 改动信号 / live↔archive 配对）
packages/registry   Agent 注册表 + 声明式清单
packages/parsers    各家 output / 会话文件 → 统一事件（15 个 parser，覆盖 15 类 Agent 的历史归档）
packages/adapters   空壳：15 行，只有 AgentAdapter 接口与版本常量，无实现、无引用方
packages/ui         空壳：6 行，只有一个 clsx 包装函数 cn（渲染层 11 处引用）
native/agent-bridge 原生助手（Rust + windows crate，**已实现**：进程监护 / 窗口操作 / DWM 缩略图 / 窗口嵌入；方法清单见 native/agent-bridge/README.md）
```

> 实现现状订正（2026-12-14）：Event Store / Session Store 目前落在 `apps/desktop/src/main/db`，不在 `packages/core`；`packages/adapters`（15 行）与 `packages/ui`（6 行）都只是占位空壳，分别被 `tsconfig.node.json` / `tsconfig.web.json` 纳入编译，但没有任何分层实现。删除这两个包是下一步任务。

## 4. Agent 接入矩阵

| Agent | kind | control | 交互形态 | 历史来源 | 阶段 |
|---|---|---|---|---|---|
| **pi** | cli | pty | xterm + Transcript | `~/.pi/agent/sessions/**/*.jsonl` | M1 / M2 |
| **Codex** | cli | pty | xterm + Transcript | `~/.codex/sessions/**/rollout-*.jsonl` | M1 / M2 |
| **OpenCode** | cli | pty + sdk | xterm / 结构化 | SDK server | M1 / M2 |
| **Claude Code** | cli | pty | xterm + Transcript | `~/.claude/projects/**/*.jsonl` | M1 / M2 |
| **Gemini CLI** | cli | pty | xterm + Transcript | `~/.gemini/tmp/*/chats/*.jsonl` | M1 / M2 |
| **Copilot CLI** | cli | pty | xterm + Transcript | `~/.copilot/session-state/*/events.jsonl` | M1 / M2 |
| **deepseekHarness (dsh)** | gui | window | 缩略图卡片 | `~/.dsh/sessions/**`（疑与 pi 同源） | M3 / M2 |
| **WorkBuddy** | gui | window | 缩略图卡片 | `~/.workbuddy/workspace/sessions/**` + `changes-index` | M3 / M2 |
| **Qoder** | gui | window | 缩略图卡片 | `%APPDATA%\Qoder`（格式待嗅探） | M3 / M2 |
| **ZCode** | gui | window | 缩略图 / 实验嵌入 | `~/.zcode/cli/db/db.sqlite`（SQLite） | M3 / M2 |
| **Antigravity CLI** | cli | pty | xterm + Transcript | `~/.gemini/antigravity-cli/brain/**/.system_generated/logs/transcript_full.jsonl` | M1 / M2 |
| **Antigravity** | gui | window | 缩略图 / 实验嵌入 | `~/.gemini/antigravity/conversations/*.db`（SQLite） | M3 / M2 |
| **MiniMax Code** | gui | window | 缩略图 / 实验嵌入 | `~/.minimax/v2/sqlite/runtime-state.sqlite` + `~/.minimax/v2/sessions/**/messages.jsonl` | M3 / M2 |
| **ChatGPT** | gui | window | 缩略图 / 实验嵌入 | `~/.codex/state_5.sqlite` + `~/.codex/sessions/**/*.jsonl.zst` | M3 / M2 |
| **Kimi Code CLI** | cli | pty | xterm + Transcript | `~/.kimi-code/sessions/**/agents/main/wire.jsonl`（与桌面端共用，按 `state.json` 的 `clientKind` 判归属） | M1 / M2 |
| **Kimi Code** | gui | window | 缩略图 / 实验嵌入 | 历史归档待接入（与 CLI 共用 wire.jsonl，归属判据已就绪） | M3 |
| Aider / Cline | cli / ext | pty / readonly | — | 仓库内文件 / 插件存储 | M6 |
| 任意未知 | — | 降级 | 通用 PTY | 嗅探向导 | M6 |

细节见 `docs/adapters/`。

## 5. agent-bridge 协议

JSON-RPC over named pipe（NDJSON，一行一条消息）。**已实现**，方法清单以
`native/agent-bridge/README.md` 为准，这里只列能力分组：

```
ping                                     → {ok, version, pid}
proc.launch / proc.killTree / proc.state → 进程树监护（Job Object 兜底，防残留）
job.attach / job.release                 → Job Object 挂载与释放
window.find / window.list / window.findByExe / window.dump
window.focus / window.clientSize          → 前台聚焦（含锁降级策略）
window.embed / window.embedSetBounds / window.embedSetVisible
window.detach / window.restoreEmbed       → 窗口嵌入与还原
window.exists
thumb.bind / thumb.update / thumb.unbind  → DWM 缩略图
```

## 6. 数据模型

```
Agent       id, name, kind(cli|gui|extension), control(pty|window|readonly),
            executablePath, version, capabilities[], health
Workspace   id, path, isGit, defaultAgentId, lastOpenedAt
Session     id, agentId, workspaceId, mode(pty|structured|imported),
            status(idle|running|waiting|done|error|killed),
            model, startedAt, endedAt, tokensIn/out, costUsd, gitBaseRef
Event       id, sessionId, seq, ts, type, payload_raw(JSON), source
            type: message | reasoning | tool_call | tool_result | file_edit |
                  command | approval | token_usage | error | raw
ChangeSet   id, sessionId, turnId, baseRef,
            files[{path, status, add, del, patch}]
Artifact    id, sessionId, kind, path
```

规则：

- `Event.payload_raw` 永久保留，`type` 由 normalizer 推导 → 解析器可重跑
- UI 只围绕 `Session`，不分支到具体 Agent
- 会话状态由"进程状态 + 文件活动"合并推导，不靠抓屏

## 7. 安全与工程红线

1. **GUI 应用的 SQLite 只读**：`immutable=1` 或复制快照后读，绝不写。
   它们在运行时 WAL 锁会互相干扰。
2. **进程树必须强杀**：Windows 无信号传播，统一 `taskkill /T /F` + Job Object。
3. **同一 workspace 禁止两个 running 的写型会话**，除非各自 worktree。
4. **contextIsolation 开启、renderer 无 Node 能力**，所有能力经 preload 白名单。
5. 会话原文含路径与代码片段，全部本地存储，不上传。
6. **写命令必须幂等**：`start` / `stop` / `remove` / bridge 调用重复执行不得产生副作用，
   必要时带 `requestId`；重试是常态，不是例外。
7. **原生能力只进子进程**：所有 Win32 / 原生调用经 `agent-bridge.exe`，每次调用必须有超时与
   崩溃降级，绝不 `import` 进主进程启动路径。

### 红线的落实现状

| # | 现状 |
|---|---|
| 1 | 部分落实：GUI 的 SQLite 用 `readonly` 打开、不碰凭据表；`immutable=1` 在 better-sqlite3 13.x 不可用，快照复制尚未实现 |
| 2 | 已落实：Job Object + `TerminateJobObject` + `taskkill /T /F` 双保险，bridge 崩溃即回收进程树 |
| 3 | 已落实：同一 workspace 的写型会话互斥在启动前做代码级检查（`apps/desktop/src/main/sessions/guard.ts`），同 workspace 下已有 running / waiting 的写型会话时拒绝再启动一个；readonly 类 Agent 不计入 |
| 4 | 已落实：invoke 通道共 75 个（另有 12 个事件通道），其中已接线的 74 个全部经 zod 校验（`archive:import-for-session` 仅在常量表声明、尚未注册），contextIsolation 开启，渲染层无 Node 能力、无 XSS sink |
| 5 | 已落实：全部落在 `%APPDATA%AgentWorkPlatform/data` |
| 6 | 部分落实：start / stop 幂等；`requestId` 尚未引入，remove 仍非幂等 |
| 7 | 已落实：原生调用只走子进程，管道加了仅当前用户可访问的 ACL，单个方法 panic 被捕获、不再带走整个 bridge |

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| TUI 抓屏脆弱 | 结构化数据只读磁盘会话文件，抓屏仅兜底 |
| GUI 的 SQLite WAL 锁 | 只读挂载 / 快照复制 |
| 前台锁导致 focus 失败 | `AttachThreadInput` + `AllowSetForegroundWindow`，失败降级为任务栏闪烁 |
| 原生模块 rebuild 成本 | 锁 Electron 版本，CI 验证一次 |
| 各家 CLI 参数漂移 | 声明式注册表 + Agent Doctor 自检页，不发版修 |
| 会话格式未知 | 嗅探器 + UI 字段映射向导 |
