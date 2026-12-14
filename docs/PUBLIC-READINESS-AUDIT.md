# AgentWorkPlatform 现状盘点（面向公众发布视角）

> 盘点日期：2026-12-13
> 盘点对象：`D:\work\code\agentworkplatform`（公开仓库 `0324springp/agent-work-platform`，MIT）
> 盘点基线：工作区 HEAD `cd90213`（2026-12-05）+ **大量未提交改动**（见 §4.6）
> 方法：读代码与文档 + 实际执行 `pnpm test` / `pnpm typecheck` / `pnpm build` + 查询 GitHub 公开状态
> 说明：本文只做现状陈述与判断，未修改任何产品代码。文中每条判断都附 `文件:行号` 或具体代码位置。

---

## 0. 一句话结论

**AgentWorkPlatform 不是一个 AI Agent 产品，而是一个「第三方编程 Agent 的本地聚合控制台」**——它自己不含任何模型、不含任何后端，把 Claude Code / Codex / Gemini CLI / Copilot CLI / OpenCode / pi（6 个 CLI）与 WorkBuddy / Qoder / deepseekHarness / ZCode（4 个 GUI）统一到同一个界面里管会话、管历史、管 Diff。

工程底子**比 README 暗示的扎实得多**（51 个测试全绿、构建通过、IPC/路径/进程隔离做得有章法），但**产品化程度还停留在"我自己用的 0.1.0"**：没有安装引导、没有可复现发布构建、安装包未签名、CI 不跑测试、文档与实现多处脱节。

下面五部分逐条给证据。

---

## 1. 产品定位：这是什么、给谁用

### 1.1 它到底是什么

| 维度 | 事实 | 证据 |
|---|---|---|
| 形态 | Windows 单平台 Electron 桌面应用，**纯本地**、无服务端、无账号、无遥测 | `README.md:10`；代码侧佐证：`packages/` 与 `apps/desktop/src/` 全量搜索 `fetch(` / `http://` / `axios` / `WebSocket` / `XMLHttpRequest` **零命中** |
| 核心价值 | 三个"统一"：统一会话管理 / 统一历史归档 / 统一 Diff 审阅 | `docs/PLAN.md:5-13` |
| 接入对象 | 10 个**别人做的**编程 Agent（6 CLI + 4 GUI），通过声明式 manifest 注册 | `packages/registry/agents/*.json`（10 个文件）；`packages/registry/src/index.ts:16-27` |
| AI 能力来源 | **完全来自被托管的第三方进程本身**。工作台不代理模型请求、不做提示词编排、不接管 token 计费 | `apps/desktop/src/main/pty/manager.ts`（拉起 CLI）、`apps/desktop/src/main/window/manager.ts`（拉起 GUI）；全仓无模型 API 调用代码 |
| 界面结构 | 只有 4 个视图，**没有路由库**：`workspace` / `history` / `activity` / `review` | `apps/desktop/src/renderer/src/store.ts:16`；`App.tsx:246-268` |

**关键判断**：这个产品**不创造新的 AI 能力**，只做「聚合、留痕、审阅」。它的价值假设是——一个人同时在用 2~3 个编程 Agent 时，各家客户端各存各的历史、各自的 diff 视图互不相通，没人替你做统一留痕与统一审阅。这个假设是成立的，但它定义了一个**很窄**的用户群。

### 1.2 目标用户是谁（从界面文案反推，不看 README 结论）

界面上的引导语是产品定位的第一手证据：

- 空状态主标题：`把本机所有编程 Agent 收进一个工作台`（`App.tsx:31`）
- 空状态第二行：`当前可用的 CLI Agent {n} 个：{名字列表}`（`App.tsx:34`）——**这个界面的第一句话就在统计"你装了几个 Agent"**
- 空状态三步引导：`添加一个代码工作区（本地目录）` → `在工作区上点 "+"，选择一个 Agent 新建会话` → `终端即刻启动`（`App.tsx:40-42`）
- 快速派发无 Agent 时：`没有可用的 CLI Agent，请先在「Agent 体检」里确认安装状态。`（`QuickDispatch.tsx:145`）

**结论**：真实目标用户是**已经在用编程 Agent 的 Windows 开发者**，且是其中「同时用多个」的那一小撮。「广大网友」不是这个产品当前服务的对象——它服务的是「广大网友」里约等于 0% 的那部分。这个错配是后面 §6-P0-③ 的根源。

### 1.3 数据与隐私立场（这条是加分项，公开发布时可以打）

- 全部数据落在 `%APPDATA%\AgentWorkPlatform\data`：`app.db` / `scrollback/` / `logs/`（`PRIVACY.md`「数据存在哪儿」表）
- 不发起任何网络请求、不带遥测、不做崩溃上报（`PRIVACY.md:3`、`README.md:10`；代码零网络调用佐证）
- Diff 审阅只在本机写 Git 隐藏 ref `refs/awp/sessions/*`，不推远端（`PRIVACY.md`「会读哪些本机文件」）
- 已有 `PRIVACY.md` / `SECURITY.md` / `CONTRIBUTING.md` / MIT LICENSE / Issue & PR 模板（`docs/TODO.md`「开源前准备」标记已完成）

对一个要装到陌生用户机器上、还会读别人 Agent 私有会话文件的程序来说，隐私姿态是清晰且可辩护的。

---

## 2. 功能盘点：已实现 / 半成品 / 空壳

### 2.1 已实现且可用（核心资产）

| # | 功能 | 实现位置 | 完成度 |
|---|---|---|---|
| F1 | **CLI 会话托管**：ConPTY 内嵌终端、输出自动落盘可回放、Ctrl+K 派发 | `apps/desktop/src/main/pty/manager.ts`（15.6KB）、`renderer/components/TerminalPane.tsx` | ✅ 完整 |
| F2 | **GUI 会话托管**：进程树启动/强杀、主窗口查找、前置聚焦、DWM 缩略图（L2）、实验性窗口嵌入（L3） | `apps/desktop/src/main/window/manager.ts`、`thumbnail.ts`、`embed.ts`（22.9KB）；`native/agent-bridge/`（Rust，7 个源文件） | ✅ L1/L2 完整；L3 实验 |
| F3 | **统一历史归档**：10 类 Agent 的会话文件 → 统一事件模型 → SQLite FTS5 trigram 全文检索 | `packages/parsers/src/`（8 个 parser）、`apps/desktop/src/main/archive/`（`importer.ts` / `opencode.ts` / `zcode.ts` / `zstd.ts`） | ✅ 完整 |
| F4 | **统一 Diff 审阅**：Git 隐藏 ref 基线 → ChangeSet → 文件级 / hunk 级接受与回滚 + 审阅队列 | `apps/desktop/src/main/changes/`（`git.ts` / `service.ts` / `snapshot.ts` / `archive.ts` / `retention.ts`） | ✅ 核心完整 |
| F5 | **非 Git 工作区也能审阅**：内容快照 + `git diff --no-index` 生成真实 patch + `git apply -R` 回滚 | `changes/snapshot.ts`（10KB）、`db/change_snapshot_files`（`migrations.ts:228`） | ✅ 完整（未提交） |
| F6 | **等待信号**：识别授权确认提示 → `waiting` 状态 → Windows 通知 + 托盘角标 + 侧栏徽标 | `packages/core/src/waiting.ts`（9.9KB）、`main/waiting.ts`、`main/notifications.ts` | ✅ 完整（未提交） |
| F7 | **live ↔ archive 身份打通**：同 Agent + 同目录 + 时间窗重叠自动配对，统一历史列表与统一 transcript | `main/history/service.ts`、`main/db/live-repo.ts`、`main/sessions/` | ✅ 完整（未提交） |
| F8 | **写型会话互斥**：同一 workspace 禁止两个 running/waiting 的写型会话，冲突时点名是谁在跑 | `main/sessions/guard.ts:27,42` | ✅ 完整（未提交） |
| F9 | **Git 工作区面板**：状态 / 目录树 / diff / 撤销 / 提交 | `changes/worktree.ts`、`changes/repos.ts`、`renderer/components/FileTree.tsx` | ✅ 完整 |
| F10 | **活动面板**：会话活动时间线 + 工作区文件监听 | `main/activity.ts`、`main/file-activity.ts`、`renderer/components/ActivityView.tsx` | ✅ 完整（内存态，重启清空） |
| F11 | **设置**：终端字号 / 明暗主题 / 开机自启 / 通知偏好 | `main/preferences.ts`、`renderer/components/SettingsPanel.tsx` | ✅ 完整 |
| F12 | **Agent 体检**：探测本机已安装的 10 个 Agent 与可用能力 | `main/agents/detect.ts`、`install-paths.ts`、`renderer/components/AgentDoctor.tsx` | ✅ 完整 |

### 2.2 半成品 / 只有一半

| # | 项 | 证据 | 影响 |
|---|---|---|---|
| H1 | **L3 窗口嵌入**仍是实验开关（默认关闭），输入法 / 快捷键 / 拖拽 / 模态框 / 下拉菜单**未实机验收** | `docs/PROGRESS.md` §5「L3 窗口嵌入仍是实验模式」 | GUI Agent 的体验比 CLI Agent 差一档，无法对称宣传 |
| H2 | **成本 / token 只在归档历史里可见，实时会话看不到** | `renderer/components/HistoryView.tsx:441-445` 显示 `in/out tokens` 与 `$cost`；`renderer/components/Inspector.tsx` 全篇无 token/cost 字段 | `docs/PLAN.md:9` 承诺的「看到 token/成本」在实时侧落空；M5 的「结果对比（耗时/token/成本）」没有数据通路 |
| H3 | **逐轮基线切分**未做（只在会话开始/停止时捕获基线） | `docs/TODO.md`「M4 Diff 审阅」→`[ ] 真正的逐轮切分` | 「审阅」是按会话而非按轮次，用户仍要自己在 diff 里分辨哪一轮改的 |
| H4 | **基线/审阅数据只做孤儿回收，没有按时间/数量的主动回收** | `docs/TODO.md`「`[~]` 基线 / 审阅数据的保留与清理策略」 | 长期使用后 `refs/awp/sessions/*` 与 DB 会单调增长 |
| H5 | **CLI 会话重启后无法恢复**（node-pty 句柄不能跨进程继承） | `docs/PROGRESS.md` §5「应用重启后，CLI 会话无法恢复」 | 「输出自动落盘，重启后可回放」只覆盖回放，不覆盖继续 |
| H6 | **活动时间线只在内存（最多 500 条），重启清空** | `docs/PROGRESS.md` §5 | 「活动」视图不是长期资产 |
| H7 | **自动配对是启发式**（同 Agent + 同目录 + 时间窗重叠），配错要手动解绑 | `docs/PROGRESS.md` §5、`main/history/service.ts` | 历史合并可能出现错配，用户需要理解并修复 |

### 2.3 空壳 / 占位 / 文档与实现不符

这几条是「不能只照抄 README」的核心证据——**文档描述的分层与实际代码不一致**：

| # | 文档怎么说 | 实际是什么 | 证据 |
|---|---|---|---|
| S1 | `docs/PLAN.md:107` 声称 `packages/adapters` 是「每个 Agent 一个目录」 | **零实现**。整个包只有 1 个接口 `AgentAdapter` + 1 个版本常量，共 15 行 | `packages/adapters/src/index.ts:1-15` |
| S2 | `docs/PLAN.md:107` 声称 `packages/ui` 是「共享组件（Transcript / Diff / TerminalTab）」 | **零组件**。整个包只有一个 `cn()`（clsx 封装），共 6 行 | `packages/ui/src/index.ts:1-6` |
| S3 | 隐含「有统一适配器层 + 共享 UI 层」 | 真实结构：**8 个 parser 在 `packages/parsers`；13 个 UI 组件全在 `apps/desktop/src/renderer/src/components/` 里**，没有跨应用复用层 | 目录清点：`packages/ui` 只被 `renderer` 用了一个 `cn()` |
| S4 | 「支持 10 类 Agent」（`README.md:16`） | 10 个 manifest 齐全，但 **`packages/parsers` 只注册了 8 个 parser**（`pi`/`codex`/`dsh`/`workbuddy`/`qoder`/`claude-code`/`gemini`/`copilot`）；`opencode` 与 `zcode` 走主进程特例 | `packages/parsers/src/index.ts:47-58` vs `apps/desktop/src/main/archive/sources.ts:16` `SQLITE_PARSERS = new Set(['opencode','zcode'])` |
| S5 | 界面应反映当前实现 | **Agent 体检页脚仍写「GUI 应用将在 M3 通过窗口托管接入；当前仅 CLI Agent 可内嵌终端」——但 M3 的 L1/L2 已完成、L3 实验也可用** | `renderer/components/AgentDoctor.tsx:97` |
| S6 | 侧栏 Agent 选择器有三态 | `'即将支持'` 分支**当前没有任何 Agent 会命中**（10 个 manifest 的 control 全是 `pty`/`window`，无 `readonly`） | `renderer/components/Sidebar.tsx:23` vs `packages/registry/agents/*.json` |
| S7 | `docs/PLAN.md:100-113` 列 bridge 协议 8 个方法 | 协议已扩展且无版本协商字段，重启后不自动重连 | `docs/TODO.md`「M3 收尾」→`[ ] bridge 协议版本协商、重启后自动重连` |

---

## 3. 技术与架构现状

### 3.1 技术栈（实测自 package.json，非文档转述）

| 层 | 技术 |
|---|---|
| 桌面壳 | Electron **45.3.1** + electron-vite 6 + Vite 8.3.8 |
| UI | React **19.3.1** + Tailwind CSS 4.3.5 + Zustand 5.1.0（单一 store）+ xterm 6.0.0 |
| 语言 | TypeScript 5.9.3（`strict: true` + `noUnusedLocals` + `verbatimModuleSyntax`，`tsconfig.base.json`） |
| 主进程 | Node 22+ / better-sqlite3 13.1.1 / node-pty 1.1.0（ConPTY）/ Zod 4.6.7 |
| 原生 | Rust `agent-bridge.exe`（`native/agent-bridge/`，7 个 `.rs`），JSON-RPC over named pipe，`\\.\pipe\awp-agent-bridge`（`main/bridge/client.ts:10`） |
| 打包 | electron-builder 26.18.0 → NSIS 安装包（`apps/desktop/electron-builder.yml`） |
| 仓库形态 | pnpm workspace，7 个包：`apps/desktop` + `packages/{core,registry,parsers,adapters,ui}` |

### 3.2 目录分层：文档 vs 实际

```
apps/desktop/src/
  main/       进程监管、PTY、窗口托管/缩略图/嵌入、SQLite、归档导入、Diff 审阅   ← 业务逻辑几乎全在这
  preload/    contextBridge 白名单，一一映射 core 的 IPC 常量
  renderer/   React 渲染层，13 个组件 + 1 个 zustand store
packages/core/       类型 + Zod schema + 纯逻辑（waiting.ts / changes.ts 可单测）
packages/registry/   10 个声明式 Agent manifest（JSON）
packages/parsers/    8 个会话文件 → 统一事件的 normalizer
packages/adapters/   空壳（见 S1）
packages/ui/         空壳（见 S2）
native/agent-bridge/ Rust 原生助手
```

**判断**：这是一个**「主进程厚、渲染层薄、共享层空」**的结构。真正的复杂度集中在 `apps/desktop/src/main/`（约 45 个文件、约 30 万字符），`packages/` 里除了类型和 parser 没有可复用逻辑。文档画出的「core / adapters / ui」三层抽象基本没落地。

### 3.3 核心抽象

| 抽象 | 定义 | 证据 |
|---|---|---|
| `AwpApi` | preload 暴露给渲染层的完整契约（63 个方法 + 12 个事件订阅） | `packages/core/src/api.ts:64` |
| `IPC` 常量表 | 75 个通道名集中定义（`app:` / `agents:` / `workspaces:` / `sessions:` / `pty:` / `settings:` / `archive:` / `history:` / `activity:` / `changes:` / `git:` + `evt:*`） | `packages/core/src/ipc.ts:3-88` |
| `AgentManifest` | Agent 的声明式描述（kind / control / executables / discover globs / installHints / window 特征） | `packages/registry/agents/*.json` |
| `SessionRecord` | 会话是**唯一的核心实体**，UI 只围绕 Session，不分支到具体 Agent | `docs/PLAN.md` §6；`packages/core/src/types.ts` |
| `ChangeSet` / `ChangeFile` | 审阅单元，来源分 `git` / `snapshot` / `archive` / `workbuddy` | `packages/core/src/changes.ts` |
| 统一事件模型 | `message / reasoning / tool_call / tool_result / file_edit / command / approval / token_usage / error / raw` | `docs/PLAN.md` §6 |

### 3.4 前后端与 AI 能力的耦合方式

**这里没有"后端"**，需要特别澄清，否则产品判断会跑偏：

```
第三方 Agent 进程（Claude Code / Codex / ...）
   │  ⓘ 交互：node-pty 读写 stdin/stdout（CLI）
   │            Win32 窗口托管（GUI）
   ▼
Electron 主进程 ──IPC──▶ React 渲染层
   │
   └── agent-bridge.exe（Rust，JSON-RPC over named pipe）
          ├─ proc.launch / proc.killTree（Job Object + taskkill /T /F 双保险）
          ├─ window.find / window.focus（EnumWindows + AttachThreadInput）
          └─ thumb.bind / thumb.update / thumb.unbind（DwmRegisterThumbnail）
```

- **AI 能力完全外置**：工作台不调模型 API、不管提示词、不管 provider、不管配额。模型侧的一切（联网、计费、数据出境）由第三方 Agent 自己决定，产品明确声明不代理不拦截（`PRIVACY.md`「第三方行为不在本说明范围内」）
- **耦合点是「本地进程 + 本地文件」**：一份会话 = 一个第三方进程 + 若干本机会话文件（JSONL / SQLite / zstd）
- **副作用面积极大**：能启动/强杀任意进程、能读写用户任意目录、能把第三方窗口 `SetParent` 嵌进自己的窗口、会解析并写库其他 App 的私有数据

### 3.5 状态与数据持久化

| 层 | 机制 | 证据 |
|---|---|---|
| 渲染层状态 | Zustand 单一 store，纯内存；仅布局宽度落 `localStorage`（key `awp.layout`） | `renderer/src/store.ts:72`、`App.tsx:96-103` |
| 业务真值 | SQLite `app.db`（better-sqlite3），11 张表 + 1 个 FTS5 虚拟表 | `main/db/migrations.ts:3,12,31,45,70,86,125,134,154,208,228` |
| 终端原始流 | 落盘到 `%APPDATA%\AgentWorkPlatform\data/scrollback/`（原始字节 + 回放文本） | `PRIVACY.md` 数据表；`main/pty/manager.ts` |
| 用户设置 | DB `settings` 表 + 系统级（开机自启写登录项） | `main/preferences.ts` |
| 会话状态 | 「进程状态 + 文件活动」合并推导，不靠抓屏 | `docs/PLAN.md` §6 |

### 3.6 部署形态

- **本地桌面应用**，NSIS 安装包，asar 打包，`agent-bridge.exe` 以 `extraResources` 随包分发（`apps/desktop/electron-builder.yml`）
- **无 Docker / 无服务端 / 无容器镜像 / 无 Web 端 / 无 headless 模式**
- CI 只有一个 job：`windows-latest` 上 `pnpm install --frozen-lockfile` → `pnpm typecheck` → `pnpm build`（`.github/workflows/ci.yml:36,39,45`）
- `pnpm dist` 走 `build:bridge`（`cargo build --release --locked --offline`，`scripts/build-bridge.mjs:22`）→ electron-builder → NSIS

### 3.7 鉴权 / 多用户 / 计费 / 配置体系

| 项 | 状态 | 证据 |
|---|---|---|
| **鉴权** | **不存在**。全仓源码搜索 `login / logout / signup / auth / oauth / password / license / billing / subscription / quota / paywall / telemetry / analytics / userId / tenant`：**源码零命中**（唯一命中是 `scripts/sign-release.mjs` 的 PFX 证书密码，与用户身份无关） | 全仓 grep 结果 |
| **多用户** | **不存在，且明确不支持**。`SECURITY.md`「不在在范围内」写明「需要已能物理登录本机…才能实施的问题（本项目不提供本机多用户隔离）」；单实例锁 `app.requestSingleInstanceLock()`（`main/index.ts:73`）；数据全落登录用户的 `%APPDATA%` | `SECURITY.md`；`main/index.ts:73` |
| **计费** | **不存在**，也没有任何可计费的实体（不代理模型请求 → 无法计量 token 成本 → 无从计费） | 同上 |
| **配置体系** | 三层：① 声明式 Agent manifest（`packages/registry/agents/*.json`，改 JSON 不用发版）② 渲染层设置面板（终端字号 / 外观 / 通知 / 开机自启）③ DB `settings` 表 | `packages/registry/src/index.ts`；`renderer/components/SettingsPanel.tsx`；`migrations.ts:31` |

### 3.8 值得保留的安全设计（这是这个仓库真正的资产）

| 设计 | 证据 |
|---|---|
| `contextIsolation: true` + `nodeIntegration: false`，渲染层无 Node 能力 | `main/index.ts:47-48` |
| preload 白名单：`contextBridge.exposeInMainWorld('awp', api)`，契约与 `AwpApi` 一一对应 | `preload/index.ts:129`；`packages/core/src/api.ts:64` |
| IPC 入参全部走 Zod `safeParse` | `main/ipc.ts:118-122` |
| Git 写操作只接受 repo id，主进程反查白名单路径，渲染层无法凭空构造路径 | `main/changes/repos.ts:21,71` |
| 路径越界防护（不允许逃出仓库根） | `main/changes/worktree.ts:109-111,156-158` |
| 原生能力只进子进程；bridge 崩溃降级为 `taskkill` 且有冷却重试 | `main/bridge/client.ts:426,52-72` |
| 进程树强杀：Job Object + `taskkill /T /F` 双保险 | `docs/PLAN.md` 红线 #2 |
| 第三方 GUI 的 SQLite 只读打开，不碰凭据表 | `docs/PLAN.md` 红线 #1 |

---

## 4. 工程健康度

### 4.1 能跑起来吗

| 检查项 | 命令 | 结果 |
|---|---|---|
| 依赖安装 | `pnpm install` | 已安装（`node_modules/` 存在），`pnpm-lock.yaml` 锁定 `pnpm@11.24.0` |
| 自动化测试 | `pnpm test` | ✅ **51 pass / 0 fail / 0 skipped**，耗时 604ms |
| 类型检查 | `pnpm typecheck` | ✅ 通过（`apps/desktop typecheck: Done`） |
| 渲染层构建 | `pnpm build` | ✅ 通过（vite 142 modules，renderer bundle 1.48 MB / CSS 58 KB） |
| 原生助手 | `pnpm build:bridge` | ⚠️ 本机可编（`target/release/agent-bridge.exe` 存在，2026-12-05），但依赖 `--offline` + 本机 crate 缓存，**干净 runner 编不出来** |
| 打包 | `pnpm dist` | 本地存在 `release/AgentWorkPlatform Setup 0.1.0.exe`（135.8 MB，2026-11-17） |
| 实机 GUI 验收 | — | **本次未做**（GUI 嵌入 / Diff / DPI 行为按 `CONTRIBUTING.md` 要求需实机验证） |

> README 里的启动方式（`README.md:47-70`）与实际脚本**一致**，没有文档与命令不符的问题。

### 4.2 测试覆盖情况

**有测试，而且是这个仓库最被低估的部分**（零新增依赖，用 `node:test` + `node:sqlite`）：

```
tests/parsers.test.ts          parser 归一化、token 与成本累加
tests/cli-parsers.test.ts      各家 CLI 会话文件解析（11.3KB，最大）
tests/migrations.test.ts       SQLite 迁移幂等与自愈
tests/search-query.test.ts     trigram 检索边界（短词、引号、中文、ANSI）
tests/waiting.test.ts          授权提示识别、尾部锚定、抗转圈、空闲兜底
tests/workspace-guard.test.ts  目录归一化与写型会话互斥
tests/changes-archive.test.ts  归档改动识别
```

**覆盖形状**：全部集中在**纯逻辑层**（parser / 迁移 / 检索 / waiting 判定 / 守卫）。`CONTRIBUTING.md` 自己写明：「窗口嵌入、Diff 审阅这类 GUI 行为仍然只能靠『类型检查 + 构建 + 实机验收』兜底」。

**零测试的高风险模块**：`changes/service.ts`（13.2KB）、`changes/git.ts`（11.7KB）、`pty/manager.ts`（15.6KB）、`window/embed.ts`（22.9KB）、`bridge/client.ts`（16.2KB）、`db/archive-repo.ts`（12.3KB）。

### 4.3 明显的技术债

| # | 债 | 证据 | 严重度 |
|---|---|---|---|
| D1 | **CI 不跑测试**。CI 只有 install → typecheck → build，`pnpm test` 从未被 CI 调用 | `.github/workflows/ci.yml:36,39,45`（无 test step）；`docs/TODO.md`「工程债」自列此项 | 🔴 高 |
| D2 | **无可复现的发布构建**。`cargo build --offline` + rsproxy 镜像 + 无签名步骤全在 CI 之外 | `scripts/build-bridge.mjs:22`；`CONTRIBUTING.md`「CI 说明」；`ci.yml` 注释「暂不纳入 CI」 | 🔴 高 |
| D3 | **安装包未签名**，且 README 直接教用户绕过 SmartScreen | `README.md:50,75,81`；`scripts/sign-release.mjs`（无证书时只打印接法）；`docs/TODO.md`「签名决策」`[~]` | 🔴 高 |
| D4 | **文档与实现系统性脱节** | README 说 `user_version = 8`（`README.md:33`），实际是 10（`docs/PROGRESS.md:24`）；README 说 M4 收尾中（`README.md:19`），ROADMAP 已标核心完成；`AgentDoctor.tsx:97` 停留在 M3 前；`docs/PROGRESS.md` §5 仍列「非 Git 不能回滚」「运行中改动不自动刷新」，而 P1 已修 | 🟠 中高 |
| D5 | **CI 跑 `pnpm typecheck` 但只检查一个包**。`packages/{core,registry,parsers,adapters}` 是被 `apps/desktop/tsconfig.node.json:13-17` 的 `include` 顺带检查的；**`packages/ui` 根本不在任何 tsconfig 里** | `apps/desktop/tsconfig.node.json:9-18`；根 `package.json` 的 `typecheck: pnpm -r --if-present typecheck`（5 个包无该脚本） | 🟠 中 |
| D6 | **无 lint / 无格式化**。没有 eslint / prettier 配置，根 `package.json` 无 `lint` 脚本 | 根 `package.json` scripts 段 | 🟠 中 |
| D7 | **原生模块重编译是手工步骤**。node-pty / better-sqlite3 需针对 Electron 版本 rebuild，`pnpm rebuild` 不在 CI | `apps/desktop/package.json` `rebuild` 脚本；`CONTRIBUTING.md` 环境表 | 🟠 中 |
| D8 | **文档声明的分层没落地**（`packages/adapters`、`packages/ui` 是空壳） | 见 §2.3 S1/S2 | 🟠 中 |
| D9 | **硬编码 Windows-only**。ConPTY / Win32 / Job Object / 注册表扫描 / NSIS，无跨平台抽象层 | `docs/PLAN.md` 关键决策 #2 | 🟡 中低（是刻意决策） |
| D10 | **单实例 + 单数据目录**，无法多开、无法多用户、无法无头 | `main/index.ts:73` | 🟡 中低 |

### 4.4 扩展性瓶颈（面向公众后会被放大）

1. **上游依赖是活靶子**。10 个 Agent 的会话文件格式**随时会变**，每家每次改格式都会静默打断归档解析。产品靠「声明式注册表 + Agent 体检页」缓解，但**没有格式版本探测、没有降级提示、没有回归样本集**——`docs/TODO.md` 只写了「新增或修改适配器时用真实样本验证」，而真实样本不在仓库里（公开放仓库不含用户数据）。这意味着一次上游改版 = 静默丢历史，用户无从察觉。
2. **`opencode` / `zcode` 的架构分叉**。这两个走主进程特例而不是 `packages/parsers`（§2.3 S4）。每加一个「会话存 SQLite 的 Agent」都要在主进程开一个特例分支，而不是加一个 parser 文件——扩展成本随 Agent 数量**线性增长且不可摊薄**。
3. **文档/结论靠人工同步**。README、PLAN、ROADMAP、PROGRESS、TODO 五份文档各说各的（D4）。这是「单维护者 + 小团队」的结构性代价，面向公众后 Issue 涌入会更糟。
4. **没有可观测性**。零遥测、零崩溃上报（且是刻意的隐私立场）。一旦面向公众，**你不会知道有多少人遇到崩溃、在哪一步崩**。这是隐私换来的真实代价，需要产品化地补上（用户主动上报的崩溃包 + 一键诊断）。

### 4.5 面向公众的真实采用数据

查询公开仓库（2026-12-13）：

| 指标 | 值 |
|---|---|
| 可见性 | public，MIT |
| Star / Fork | **2 / 0** |
| Open issues | 4 |
| 仓库描述 | **空** |
| Topics | **空** |
| 最后 push | 2026-12-05 |
| Release | `v0.1.0`（**pre-release**），2026-11-16 发布 |
| 安装包下载量 | **1** |

**结论**：它已经「在公开网络上发布了」，但**发布 ≠ 触达**。下载量 1 次说明公开分发目前没有跑通任何漏斗；同时也说明**尚无真实用户反馈**，所以下面 §6 的风险全是「将要发生」而不是「已发生」。

### 4.6 工作区状态（一个必须点名的事实）

当前工作区**有大量未提交改动**，公开仓库（`pushed_at: 2026-12-05`）与本地代码已经分叉：

- 27 个已跟踪文件被修改（`git diff --stat` = 27 files, +1033 / −155）
- 13 个新文件未入库，含：`packages/core/src/waiting.ts`、`packages/core/src/changes.ts`、`apps/desktop/src/main/waiting.ts`、`main/history/`、`main/sessions/`、`main/changes/{archive,auto-refresh,snapshot}.ts`、`main/db/{live-repo,snapshot-repo}.ts`、`main/notifications.ts`
- 也就是说：**F5/F6/F7/F8 这四项「已完成」的功能只存在于本地工作区，公开仓库和已发布的 v0.1.0 安装包里都没有**
- 已发布的 v0.1.0 安装包构建于 2026-11-17，而 HEAD 是 2026-12-05 → **发布物落后于代码两个提交 + 整个 M4.5/P1**

---

## 5. 目标用户第一分钟能得到什么

### 5.1 对「已经装了编程 Agent 的开发者」

> **打开软件 → 添加一个本地代码目录 → 在目录上点 "+" 选一个已安装的 Agent → 内嵌终端立刻跑起来，输出自动落盘；随后在「审阅」页逐 hunk 看它改了什么并接受或回滚。**

这条路径是真实存在的，证据链完整：空状态就是照着这个流程写的三步引导（`App.tsx:40-42`）、`dispatchSession` 从侧栏/快速派发都能建会话（`store.ts:33`）、`TerminalPane` 挂 PTY、`changes/service.ts` + `ReviewView.tsx`（29.9KB，最大的渲染组件）承接审阅。

### 5.2 对「没装任何编程 Agent 的普通人」

> **什么都做不了——而且不会告诉你下一步该做什么。**

具体卡点：
- 空状态只说「当前可用的 CLI Agent 0 个，请先安装」（`App.tsx:34`），**没有安装链接、没有推荐、没有示例项目**
- 快速派发直接红字报错「没有可用的 CLI Agent，请先在「Agent 体检」里确认安装状态。」（`QuickDispatch.tsx:145`）
- 「Agent 体检」只做**探测**，不做**安装引导**（`AgentDoctor.tsx` 全篇只有探测与刷新按钮）
- 工作区要先存在，而「添加工作区」是原生目录选择框，没有任何示例/沙盒/试用项目

### 5.3 中间用户（「装了一个 Agent，但不知道这产品比原客户端强在哪」）

也拿不到第一分钟价值。产品真正的差异化在**第 10 分钟之后**（攒够历史 → 统一检索 → 多 Agent 改动汇入一个审阅队列），但产品**没有任何一处引导用户走到那里**：没有「试试这些」的引导、没有演示数据、没有对比说明。

**一句话回答任务里的问题**：

> **对第一分钟的目标用户（已装 Agent 的 Windows 开发者），他可以「在本地代码目录里拉起一个已装好的编程 Agent，并立即在统一审阅界面里逐 hunk 检查/回滚它的改动」；对一个真正「第一次接触」的普通用户，第一分钟是零价值——他连一个能用的 Agent 都没有。**

---

## 6. 面向公众发布最严重的三个问题（按严重程度排序）

### ① 🔴 分发信任链断裂：未签名安装包 + 不可复现的构建 + 无更新通道

**证据**
- `README.md:50`「安装包当前未做代码签名，首次运行请先核对 SHA-256，再按下面『安装提示』放行」；`README.md:75-85` 整节在教用户如何处理「Windows 已保护你的电脑」；`docs/TODO.md`「签名决策」仍是 `[~]`
- `scripts/build-bridge.mjs:22` 用 `cargo build --release --locked --offline`，`CONTRIBUTING.md`「CI 说明」承认干净 runner 编不出来
- `.github/workflows/ci.yml` 无签名、无 bridge、无 test、无 publish 步骤
- `docs/TODO.md`「版本与更新」→ 自动更新源仍是 `[ ]`（M6 未开始）
- 实测：已发布 `v0.1.0` 安装包**下载量 1 次**

**为什么排第一**
面向公众发布 = 让陌生人在自己机器上跑一个「能读写任意目录、能启动/强杀任意进程、能嵌入第三方窗口、能解析别的 App 私有数据」的程序。SmartScreen 的「Windows 已保护你的电脑」对绝大多数普通用户是**终点**而非障碍；即使硬着头皮放行，SmartScreen 信誉分低 + 无签名 = 几乎必然被更多杀软拦下。

更严重的是第二层：**发布物不可复现**。CI 编不出 Rust bridge，意味着「用户装的包 == GitHub 上的源码」这条链**无法被任何人验证**。一旦出现投毒或供应链事故，你连「我们的包是不是就是这份代码」都无法回答。

第三层：**没有自动更新**。0.1.x 一旦有安全修复，只能靠用户手动重装——对一个要长期留在用户机器上的、权限面极大的程序，这是不可接受的运维形态。

**这一条同时是「下载转化率」和「事故追责能力」的双重断裂，是当前与「面向公众」之间最硬的一堵墙。**

### ② 🔴 权限面极大 + 零可观测性：出事既止不住血也定位不了

**证据**
- `main/index.ts:46` `sandbox: false`（渲染进程未开 sandbox）；虽然 `contextIsolation: true` / `nodeIntegration: false`（`main/index.ts:47-48`）挡住了最粗暴的路径，但 preload 暴露了 **63 个 invoke 方法**（`packages/core/src/api.ts:64`），其中包含 `git:commit`、`git:revertFile`、`changes:revertHunk`、`sessions:stop`
- `main/changes/worktree.ts:180` `git add -A` + `commit`；`main/changes/snapshot.ts` 直接把基线内容写回用户磁盘
- `apps/desktop/src/main/changes/git.ts` 在工作区创建 `refs/awp/sessions/*`
- `native/agent-bridge/src/process.rs` 用 Job Object 杀进程树
- **零遥测、零崩溃上报**：`PRIVACY.md:3`，且代码里无任何网络调用

**为什么排第二**
现在的安全姿态是「按本机可信文件设计，不把不可信输入当安全边界」（`SECURITY.md` 信任边界一节）。对**自己机器上的自己**这是合理取舍。但面向公众后有两处放大：

1. **归档器解析的是第三方 App 的文件**。用户装了一个来路不明的 Agent，它的会话文件里可以是任意内容。`packages/parsers` 现在按「可信」处理，畸形输入导致的崩溃/资源占用被 `SECURITY.md` 明确划到「健壮性问题，不在安全范围内」——**在公开分发场景下这个免责是站不住的**。
2. **零可观测 = 零止血能力**。面向公众后你不会知道有多少人崩溃、崩在哪一步；出事了只能靠用户在 Issue 里贴日志（而 `CONTRIBUTING.md`「提 Issue」还在要求用户「先删掉本机用户名、绝对路径」）。隐私立场本身是对的，但「零遥测」和「零主动诊断通道」被绑在了一起——**补一条用户主动触发的一键诊断包导出，比开遥测更符合这个产品的隐私承诺**。

### ③ 🟠 拉新断层 + 质量护栏失灵：产品找不到人，代码防不住人

**证据（拉新侧）**
- 空状态假定用户已有 Agent，无安装引导、无示例、无试用项目（`App.tsx:31-42`、`QuickDispatch.tsx:145`、`AgentDoctor.tsx` 只探测不安装）
- 仓库描述为空、topics 为空、2 star / 0 fork（实测公开仓库）
- 产品定位是「已经同时用 2~3 个编程 Agent 的 Windows 开发者」——这个人群 worldwide 量级很小，且**没有护城河**：Claude Code / Codex / Gemini CLI 自己都在快速迭代会话历史与多 Agent 编排，一旦上游做了「统一工作台」，这个中间层就被吞掉

**证据（质量侧）**
- CI 不跑测试（`ci.yml:36,39,45`）
- 五个高风险模块零测试（§4.2）
- `packages/ui` 不在任何 tsconfig 里（`apps/desktop/tsconfig.node.json:9-18`）
- 文档与实现系统性脱节（§4.3 D4）
- 公开仓库与本地工作区已分叉（F5/F6/F7/F8 只在本地，§4.6）

**为什么排第三**
① 会让人「装不上」，② 会让人「出事」，③ 是「装上了不知道该干嘛」+「产品随时会被上游吞掉」。

一个更尖锐的判断：**这个产品当前是一个「高质量的单人效率工具」，不是「可公开发布的产品」。** 它的竞争对手不是别的 AI 产品，而是「用户直接在终端里开三个 CLI」——这个替代方案零安装成本、零信任成本、零学习成本。把一个必须签名安装、必须先装 Agent 的 Electron 应用，和 `tmux` 比谁更好用，是一次很难打赢的比较。

### 附：迟早要付、但还没到最痛的账

| 账 | 触发条件 | 证据 |
|---|---|---|
| 无账号 / 无多用户 / 无云同步 | 想做「我的配置跨机器可用」「团队共享 Agent 配置」时 | 全仓无 auth 概念；`SECURITY.md` 明示不提供本机多用户隔离 |
| 无计费 | 想商业化时——但当前架构**连 token 用量都无法在实时侧读到**（§2.2 H2），必须先补 | `packages/core/src/archive.ts:22,89` 有 cost 字段，但只在归档历史里可见 |
| Windows-only | 想覆盖 macOS 用户时（D1 用户里 macOS 占比不低） | `docs/PLAN.md` 决策 #2；`native/agent-bridge` 全是 Win32 |
| 单实例单数据目录 | 想支持「多开 / 团队共用一台机器 / 无头 CI 跑」时 | `main/index.ts:73` |
| 上游格式漂移无回归集 | 任一 Agent 改会话格式时 | `packages/parsers/` 无样本集；公开仓库不含用户数据 |
| 缺「AGENTS.md / MCP 配置统一注入」 | 用户想「一次配置，所有 Agent 通用」时（这是 M6 的真实价值点） | `docs/ROADMAP.md` M6 |

---

## 附录 A：本次核验方式

| 检查 | 手段 | 结果 |
|---|---|---|
| 依赖/测试/类型/构建 | 实际执行 `pnpm test`、`pnpm typecheck`、`pnpm build` | 51/51 通过；typecheck 通过；build 通过 |
| IPC 通道数 | 解析 `packages/core/src/ipc.ts:3-88` 的常量表 | 75 个（63 invoke + 12 事件），与 `docs/PLAN.md` 声称的「56 个 invoke 通道」不符（文档过期） |
| 数据库版本 | `docs/PROGRESS.md:24` = 10；`README.md:33` = 8 | 文档漂移，代码侧 `migrations.ts` 已含 v9/v10 迁移 |
| 账号/计费/遥测 | 全仓 grep `login\|auth\|oauth\|license\|billing\|quota\|telemetry\|userId\|tenant` | 源码零命中（仅 `scripts/sign-release.mjs` 的 PFX 密码） |
| 网络调用 | 全仓 grep `fetch(\|axios\|WebSocket\|XMLHttpRequest` 于 `packages/` 与 `apps/desktop/src/` | 零命中，证实「无后端/无遥测」 |
| 空壳包 | 读 `packages/ui/src/index.ts`（6 行）、`packages/adapters/src/index.ts`（15 行） | 均为空壳 |
| parser 数量 | `packages/parsers/src/index.ts:47-58` | 8 个，与 10 个 manifest 不匹配（OpenCode/ZCode 走主进程特例） |
| 公开状态 | `gh api repos/0324springp/agent-work-platform` 与 `.../releases` | public / MIT / 2 star / 0 fork / 4 issues / 描述空 / topics 空；v0.1.0 pre-release，下载量 1 |
| 产物存在性 | 列出 `native/agent-bridge/target/**/agent-bridge.exe`、`release/*.exe` | release 与 debug 两个 bridge 存在；`AgentWorkPlatform Setup 0.1.0.exe`（135.8 MB）存在 |
| 工作区分叉 | `git status --short` / `git diff --stat` | 27 改 + 13 新增未入库 |

## 附录 B：未做 / 未验证的事

- **未做实机 GUI 验收**：窗口嵌入、Diff 审阅、150% DPI、智能输入法、模态框等 GUI 行为按 `CONTRIBUTING.md` 要求必须实机验证，本次未执行，本文对这些能力的判断基于代码与文档，而非实机结论
- **未执行 `pnpm dist`**：只确认了历史产物的存在与 electron-builder 配置，未重新打包
- **未执行 `pnpm build:bridge`**：确认了本机已有 release 版二进制与 `--offline` 约束，未重编
- **未验证签名流程**：`scripts/sign-release.mjs` 未实际运行（无证书）
- **未修改任何产品代码**：本次只新增了本文件