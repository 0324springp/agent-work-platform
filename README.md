# AgentWorkPlatform

把本机所有编程 Agent 收进一个工作台：**统一会话管理、统一历史归档、统一 Diff 审阅**。

支持两类 Agent：

- **CLI Agent**（pi / Codex / OpenCode / Claude Code / Gemini CLI / Copilot CLI / Antigravity CLI / Kimi Code CLI）→ 内嵌终端 + 结构化 Transcript
- **GUI Agent**（WorkBuddy / Qoder / deepseekHarness / ZCode / Antigravity / MiniMax Code / ChatGPT / Kimi Code）→ 进程监护 + 窗口缩略图 / 实验嵌入 + 历史归档

整个应用是**纯本地**的 Windows 桌面程序——没有服务端、没有账号、没有遥测，会话归档、全文检索、Diff 审阅都在你自己机器上完成，数据目录固定在 `%APPDATA%/AgentWorkPlatform/data`。各 Agent 自身的联网行为由它们自己负责，工作台不代理、不上传（详见 [隐私说明](PRIVACY.md)）。

## 特性

- **统一会话**：CLI Agent 走内嵌终端，GUI Agent 由 Rust 原生助手监护进程与窗口，状态集中可见
- **统一归档**：15 类 Agent 的历史会话解析成统一事件，SQLite FTS5 全文检索，原始字节流可回放
- **统一审阅**：用 Git 隐藏 ref 记录基线，按文件 / hunk 接受或回滚改动，审阅队列串起多轮会话
- **本地优先**：无后端、无账号、无遥测，归档数据不离开本机

> 当前版本 **0.3.2**；M3 窗口嵌入与 M4 Diff 审阅仍在收尾，见下方状态表。

## 状态

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M0 | 骨架、IPC、SQLite、日志 | ✅ 完成 |
| M1 | CLI Agent 接入、内嵌终端、回放 | ✅ 完成（Job Object 由 M3 bridge 接替） |
| M2 | 历史归档、嗅探器、全文搜索 | ✅ 完成（16 类 Agent 清单，其中 15 类接入归档解析，含 OpenCode / ZCode 等 SQLite） |
| M3 | GUI 监护、DWM 缩略图、窗口嵌入 | 🟡 L1/L2 完成 + L3 实验（嵌入与键盘已可用，验收中） |
| M4 | 统一 Diff 审阅 | 🟡 核心完成（Git / 本轮文件双标签、hunk 接受回滚、审阅队列） |
| M5 | 并行编排 | ⬜ 待开始 |
| M6 | 打磨扩展 | ⬜ 待开始 |

当前数据库 `user_version = 11`。

## 文档

- [贡献指南](CONTRIBUTING.md) · [安全政策](SECURITY.md) · [隐私说明](PRIVACY.md)
- [设计方案](docs/PLAN.md) — 定位、决策、架构、数据模型
- [路线图](docs/ROADMAP.md) — 里程碑与验收标准
- Agent 适配笔记：[pi](docs/adapters/pi.md) · [Codex](docs/adapters/codex.md) ·
  [OpenCode](docs/adapters/opencode.md) · [Claude Code](docs/adapters/claude-code.md) ·
  [Gemini CLI](docs/adapters/gemini.md) · [Copilot CLI](docs/adapters/copilot.md) ·
  [WorkBuddy](docs/adapters/workbuddy.md) · [Qoder](docs/adapters/qoder.md) ·
  [dsh](docs/adapters/dsh.md) · [ZCode](docs/adapters/zcode.md) · [ChatGPT](docs/adapters/chatgpt.md)
- 待办与问题跟踪走 GitHub Issues / Projects（维护者内部清单不随仓库发布）

## 快速开始

从仓库的 Releases 页面下载 `AgentWorkPlatform-<version>-Setup.exe`（Windows 10 1809+ / x64）直接安装。
每个 Release 同时附带三样东西：安装包、`AgentWorkPlatform-<version>-Setup.exe.sha256`（校验值）、
`latest.yml`（自动更新清单）。安装包当前**未做代码签名**，首次运行请先核对 SHA-256，再按下面「安装提示」放行。

正式版会检查更新（可在「设置 → 自动更新」关闭）；开发模式与预发布版本不参与自动更新。

想自己编译，继续看「开发」。

### 首次运行（不用读外部文档）

第一次打开应用会进入一个短向导，四步走完一轮真实任务：

1. **检测** —— 列出本机已安装的编程 Agent，告诉你几个能用、几个没装；
2. **安装指引** —— 对每个没装的 Agent，给出**官方安装页链接 + 可复制的安装命令**（点链接跳浏览器，命令一键复制）。
   本应用**不会自动下载、也不会自动执行任何第三方软件**，命令由你自己粘到终端里跑；
3. **拉起** —— 选一个已装的 Agent 和一个工作区目录，直接把会话跑起来
   （一个都没装也行：选「用演示 Agent 走一遍」，不需要安装任何东西）；
4. **审阅** —— 看一次 Agent 改了什么，逐 hunk 决定**接受**还是**回滚**
   （走既有二次确认，不会静默改你的文件）。

向导可以随时**跳过**，跳过后不会再自动弹；空状态页的「开始首次体验」可以随时手动重开。
一个真实 Agent 都没装时，演示模式用内置样例改动走完同一套审阅流程（不落盘、不装任何东西）。

## Agent 页（内置 pi 会话）

除了托管外部 CLI / GUI Agent，工作台顶栏的 **Agent** 标签页还内置了基于 `pi` 内核的原生对话工作区，可直接选择工作目录与模型发起多轮编码任务，并在桌面端完成工具审批。

### 快速使用

1. **打开入口**：点击顶栏 **Agent** 切换到原生 Agent 页。
2. **配置模型**：点击底部输入栏的**模型选择器**（或输入 `/model`）打开设置 → **模型**：
   - **桌面端 BYOK**：添加 OpenAI 兼容服务（预设含 OpenAI、Ollama、自定义等），填写 Base URL、API Key 与模型 ID，支持测试连接并自动拉取模型列表。
   - **复用本机 `~/.pi/agent` 配置**：在设置 → **常规** 开启后，会自动合并 `~/.pi/agent/models.json` 中的外部 Provider（如 Magpie、Qwen、Sensenova 等）；与 BYOK 同名的 Provider 优先保留桌面端配置，同步写入时采用合并策略，不会覆盖已有外部 Provider。
3. **选择工作目录 / 环境**：在底部输入栏选择本地工作目录，或通过 `/ssh` 管理并选择远程 SSH 主机（`/folder` 可直接打开目录选择器）。
4. **发起对话与审批**：输入任务直接发送，执行写入或命令类工具时会弹出审批确认；支持在输入栏切换权限模式（`/ask` 默认审批、`/full` 完全放行）。

### 常用能力

- **输入交互**：支持 `@` 引用工作区文件，以及 `/` 斜杠命令：
  - `/new` 新建对话 · `/compact` 压缩长对话上下文 · `/model` 配置模型
  - `/folder` 选择工作目录 · `/ssh` 管理 SSH 主机
  - `/ask` 默认审批 · `/full` 完全放行 · `/clear` 清空输入
- **设置面板**：包含 **常规 / 模型 / 技能 / 子代理 / 插件 / MCP** 6 个标签页，集中管理运行配置与扩展能力。
- **`enabledModels` 筛选规则**：复用本机 `~/.pi/agent` 配置时，如果 `settings.json` 中配置了非空的 `enabledModels`，桌面端会按与 pi CLI 一致的大小写不敏感 `*` / `?` 通配符过滤（同时匹配 `providerId/modelId` 与 `modelId`）；未配置或为空数组时显示全部模型。若某个外部 Provider（如 `magpie`）下有多个模型却只显示其中一个，请检查 `enabledModels` 是否只精确写了单个模型 ID（改为 `magpie/*` 或逐个列出即可）。详见 [pi 适配器笔记](docs/adapters/pi.md)。

## 开发

```bash
pnpm install
pnpm dev             # 启动桌面应用（开发模式）
pnpm build           # 构建桌面端
pnpm build:bridge    # 构建 Rust 原生助手（M3）
pnpm typecheck       # 类型检查
pnpm test            # 自动化测试
pnpm dist            # 构建 bridge + 桌面端 + NSIS 安装包（输出到 release/）
pnpm release:checksum  # 生成发布产物的 SHA-256 校验文件
pnpm verify:release    # 只读自检发布产物（校验和 / latest.yml / 架构 / 签名）
```

安装包构建走 electron-builder（配置见 `apps/desktop/electron-builder.config.mjs`）。
自动更新源只有一个配置点：`apps/desktop/update-feed.json` 的 `url`，留空则本次产物不含 `latest.yml`。
国内网络可选用镜像（海外环境跳过）：

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
pnpm dist
```

产物：`release/AgentWorkPlatform-<version>-Setup.exe`（应用图标见 `apps/desktop/build/`），
以及 `pnpm release:checksum` 生成的 `.sha256` 与 `SHA256SUMS` 校验文件。

### 安装提示（公开版本未签名）

公开安装包目前**没有代码签名**（证书由维护者本人走 SignPath / Certum 路线申请，流程见
[贡献指南 · 发版流程](CONTRIBUTING.md#发版流程)）。双击时 Windows 会提示「未知发布者」，SmartScreen
也可能弹「Windows 已保护你的电脑」。点「更多信息 → 仍要运行」即可继续，这是未签名的正常提示，
不是文件损坏；若机器开了 Smart App Control 或企业策略，可能直接被拦且没有绕过按钮。

**请先核对 SHA-256 再运行**：每个 Release 都会附带 `AgentWorkPlatform-<version>-Setup.exe.sha256`，
下载后对照即可。Windows 自带命令：

```powershell
Get-FileHash '.\AgentWorkPlatform-0.3.2-Setup.exe' -Algorithm SHA256
```

快捷键：`Ctrl+K` 快速派发会话（可选 prompt 自动发送）；`Ctrl + = / - / 0` 调整终端字号；
`Ctrl + 滚轮` 缩放。历史归档入口在左栏底部。

要求：Windows 10 1809+（ConPTY）、Node.js 22+（与根 `package.json` 的 `engines` 一致）、pnpm 11+；
M3 原生助手需要 Rust 1.100+ 与 VS2019 C++ 工具链（`pnpm build:bridge`）。

## 目录

```
apps/desktop        Electron 主进程 / preload / React 渲染层
packages/core       领域模型与存储
packages/registry   Agent 声明式注册表
packages/adapters   适配器接口（占位，暂无实现）
packages/parsers    会话文件 → 统一事件
packages/ui         条件类名工具 cn（占位）
native/agent-bridge 原生助手（M3）
docs                设计文档
scripts             构建 / 产物自检 / 签名脚本
```

## 隐私

工作台没有服务端、没有账号、不带遥测。会话记录、滚动缓冲区、日志和数据库都只写在本机的
`%APPDATA%/AgentWorkPlatform/data`。归档时会读取各 Agent 在本机留下的会话文件，但不会把它们发送出去。

唯一的对外请求是**自动更新检查**：正式版启动后会向更新源拉一次 `latest.yml`（默认指向本仓库的
GitHub Releases），只发普通 HTTPS GET，不带本机标识、会话内容或任何统计；检查失败不影响使用。
开发模式与预发布版本不检查更新，也可以在「设置 → 自动更新」里彻底关掉。
完整说明见 [隐私说明](PRIVACY.md)。

## 贡献

欢迎提 Issue 和 PR。动手前先看 [贡献指南](CONTRIBUTING.md)：环境怎么搭、提交信息怎么写、哪些模块是
「改动前必须跑回归」的红线。发现安全或隐私问题请走 [安全政策](SECURITY.md) 私下报告，**不要开公开 Issue**。

## 许可证

[MIT](LICENSE) © 2026 0324springp
