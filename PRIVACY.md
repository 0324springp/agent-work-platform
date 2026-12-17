# 隐私说明

一句话：**AgentWorkPlatform 不收集、不上传、不共享任何数据。** 它没有服务端、没有账号、没有遥测——会话数据只写在你自己机器的硬盘上。

唯一的对外网络请求是**自动更新检查**（正式版才有，可随时关闭），下面单独说明。

## 自动更新会做什么

正式版（版本号不带 `-beta` / `-rc` 等预发布标记）启动约 15 秒后，会向**更新源**发一次普通 HTTPS
GET，拉取 `latest.yml`（一个只有版本号与校验值的小文本）。有新版就下载安装包，校验 SHA-512
通过后在下次退出时安装。

| 项目 | 说明 |
|---|---|
| 请求内容 | 只有 `latest.yml`（更新清单），不带任何本机标识、会话内容或统计数据 |
| 更新源地址 | 打包时写在 `apps/desktop/update-feed.json` 里，默认指向本仓库的 GitHub Releases；换成自己的地址就只访问那个地址 |
| 谁能看到请求 | 只有更新源所在的服务器（例如 GitHub）会看到一次普通 HTTPS 请求，和访问一个网页没有区别 |
| 开发版 / 预发布版 | 不检查更新 |
| 怎么关掉 | 设置 →「自动更新」关掉开关，之后完全不再发请求；也可以把 `update-feed.json` 的 `url` 留空，打出来的包根本没有更新通道 |
| 检查失败怎么办 | 不影响使用：当前版本继续正常跑，下次启动会再检查，也可以手动去 Releases 页下载 |

## 数据存在哪儿

所有运行时数据都在 `%APPDATA%\AgentWorkPlatform\data\`：

| 路径 | 内容 |
|---|---|
| `app.db` | SQLite：会话元数据、归档事件、全文索引、Diff 基线 / ChangeSet |
| `scrollback\` | 终端原始字节流、回放文本、会话元信息 |
| `logs\` | 应用运行日志 |

没有云端副本，也没有任何形式的统计、崩溃上报或「电话回家」。`scripts/` 里的产物自检只在本地读文件；签名脚本只在你需要签名时调用本机的 `signtool`，证书和私钥始终在你自己手上。

## 会读取哪些本机文件

归档器会**读取**各 Agent 在本机生成的会话文件，解析后存进上面那个本地数据库。它不修改这些源文件，也不把内容发送出去。下面的清单与产品内首次运行告知完全一致（同一份数据源：`packages/registry/agents/*.json` 的 `discover` 配置，由 `packages/core/src/privacy.ts` 的 `archiveSourcePatterns()` 生成）：

| Agent | 会话文件模式 |
|---|---|
| Claude Code CLI | `%USERPROFILE%/.claude/projects/**/*.jsonl` |
| Codex CLI | `%USERPROFILE%/.codex/sessions/**/*.jsonl`<br>`%USERPROFILE%/.codex/archived_sessions/**/*.jsonl` |
| Copilot CLI | `%USERPROFILE%/.copilot/session-state/*/events.jsonl` |
| deepseekHarness | `%USERPROFILE%/.dsh/sessions/**/session*.zstd`<br>`%USERPROFILE%/.dsh/sessions/**/*.jsonl` |
| Gemini CLI | `%USERPROFILE%/.gemini/tmp/*/chats/*.jsonl`<br>`%USERPROFILE%/.gemini/history/*/chats/*.jsonl` |
| OpenCode | `%USERPROFILE%/.local/share/opencode/opencode.db` |
| pi | `%USERPROFILE%/.pi/agent/sessions/**/*.jsonl` |
| Qoder | `%USERPROFILE%/.qoder-cn/projects/**/*.jsonl` |
| WorkBuddy | `%USERPROFILE%/.workbuddy/projects/**/*.jsonl` |
| ZCode | `%USERPROFILE%/.zcode/cli/db/db.sqlite` |

WorkBuddy 的历史改动快照（`%USERPROFILE%\.workbuddy\changes-index\` 与 `changes-detail\`）会在归档开启时一并读入，转成只读的审阅条目。

为了把历史会话聚进一个工作台，本应用会读取上述目录里的会话记录文件，解析后存进本机自己的数据库（%APPDATA%\AgentWorkPlatform\data\）。它不修改、不移动、不删除这些源文件。

## 数据会不会离开这台电脑

解析结果只存在你这台电脑的硬盘上。没有服务端、没有账号、没有遥测、没有崩溃上报；除了下面说的更新检查，本应用不主动发起任何网络请求。

唯一的对外网络请求：正式版本的自动更新检查（启动约 15 秒后向更新源发一次普通 HTTPS GET，只取版本清单，不带任何本机数据）。可以在 设置 → 自动更新 里关掉；开发版和预发布版不做这件事。

## 第三方 Agent 自己的行为

工作台会启动第三方 Agent 进程。这些工具自己可能联网、上传数据——那是它们的行为，本应用不代理也不拦截，请自行查看各工具的隐私说明。

## 数据与隐私：首次运行的告知与开关（默认关）

首次运行时应用会弹一次**数据与隐私**告知（先讲清楚本应用会读哪些本机文件、数据会不会离开这台电脑），分四块：会读取哪些本机文件、数据会不会离开这台电脑、第三方 Agent 自己的行为，以及下面这组选择。

这个选择会被记住，之后不会反复弹出；完整文案随时可以在 **设置 → 隐私** 里回看，开关也在同一处。

默认状态是**关闭**：你没有明确同意之前，应用不会读取任何第三方会话文件。

### 你来决定要不要开启

- **开启归档读取**

选择「开启」后：应用按上面的清单读取会话文件并存进本机数据库，供历史回放与全文搜索使用。随时可以在 设置 → 隐私 里关闭，关闭即清空已导入的数据。

- **关闭，继续使用**

选择「关闭」后：应用不再读取任何第三方会话文件，已导入的归档会话与搜索索引会被清空；历史页只显示本应用自己创建的会话。工作区、终端、diff 审阅、Agent 拉起等其余功能全部正常。之后可以随时在 设置 → 隐私 里重新开启。

## 想彻底清掉数据

1. 退出应用
2. 删除 `%APPDATA%\AgentWorkPlatform\`（或只删其中的 `data\`）
3. 按 Windows 常规方式卸载

工作区里残留的 `refs/awp/sessions/*` 会在应用内删除会话或由孤儿基线回收清理；必要时也可以自行删除该命名空间下的 ref。

## 这份说明会不会变

会。自动更新已经加进来了，所以这份说明里写了它到底会连哪里、带走什么、怎么关掉——
兑现了当初的承诺：**以后再加崩溃上报或任何数据同步，也会先在 README 和本文件写清楚，并提供关闭方式**，不会悄悄加。
相关设计讨论见 [路线图](docs/ROADMAP.md) 的 M6。
