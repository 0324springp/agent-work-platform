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

## 会读哪些本机文件

归档器会**读取**各 Agent 在本机生成的会话文件，解析后存进上面那个本地数据库。它不修改这些源文件，也不把内容发送出去。读取范围以应用内首次运行告知展示的清单为准（`packages/registry/agents/*.json` 的 `discover` 配置，当前覆盖 pi / Codex / OpenCode / WorkBuddy / Qoder / dsh / ZCode / Claude Code / Gemini CLI / Copilot CLI 十类），典型的目录例如：

| Agent | 会话文件位置 |
|---|---|
| Claude Code | `%USERPROFILE%\.claude\projects\` |
| Codex CLI | `%USERPROFILE%\.codex\sessions\`、`archived_sessions\` |
| OpenCode | `%USERPROFILE%\.local\share\opencode\opencode.db` |
| WorkBuddy | `%USERPROFILE%\.workbuddy\projects\`（改动快照在 `changes-index\`） |
| Qoder | `%USERPROFILE%\.qoder-cn\projects\` |
| dsh | `%USERPROFILE%\.dsh\sessions\` |
| ZCode | `%USERPROFILE%\.zcode\cli\db\db.sqlite` |
| pi | `%USERPROFILE%\.pi\agent\sessions\` |
| Gemini CLI | `%USERPROFILE%\.gemini\tmp\`、`history\` |
| Copilot CLI | `%USERPROFILE%\.copilot\session-state\` |

WorkBuddy 的历史改动快照（`changes-index\` / `changes-detail\`）会在归档开启时一并读入，转成只读的审阅条目。

## 首次运行的告知与开关（默认关）

首次运行时应用会弹一次**数据与隐私告知**：列出上面这张读取清单、说明数据是否离开本机、并让你选择「开启归档读取」或「关闭，继续使用」。这个选择会被记住，之后不会反复弹出；完整文案随时可以在 **设置 → 隐私** 里回看，开关也在同一处。

默认状态是**关闭**：你没有明确同意之前，应用不会读取任何第三方会话文件。选择开启后，应用按清单读取并解析会话文件供历史回放与全文搜索使用。

**关闭归档后的实际行为**（首次告知与设置页写的是同一套）：不再读取任何第三方会话文件；已导入的归档会话、事件与全文索引会被清空；历史页只显示本应用自己创建的会话。工作区、终端、diff 审阅、Agent 拉起不受影响。之后可以随时重新开启（开启后会重新全量扫描）。

选择记录在本机（向导进度存 `localStorage` 的 `awp.onboarding.v1`，开关状态存应用数据库的 settings 表），不上传。点 ✕ 关掉向导不算做出选择——下次启动还会再问一次，直到你明确表达为止。

Diff 审阅会在工作区里创建 Git 隐藏 ref（`refs/awp/sessions/*`）来记录基线，同样只在本机，不推送到任何远端。

## 第三方行为不在本说明范围内

工作台会启动第三方 Agent 进程、嵌入它们的窗口。这些工具**自己**可能联网、上传代码或提示词、写自己的配置目录——是否发生、发生什么，取决于它们的设置与隐私政策。工作台不代理、不拦截、也不替你做选择，用之前请自行确认各工具的行为。

同理，从 GitHub Releases 下载安装包走的是 GitHub 的网络与日志，与本机应用无关。

## 公开仓库里有什么

GitHub 上只有源码、文档和构建产物（安装包），**不含任何用户数据**。仓库的 `.gitignore` 排除了数据库、日志、`release/` 产物、环境变量与证书材料。
当前公开安装包未做代码签名，下载后请先核对 Release 附带的 SHA-256（`AgentWorkPlatform Setup <version>.exe.sha256`），放行方式见 README「安装提示」。
GitHub 上还有两个与隐私无关的产物：`SHA256SUMS`（全部资产的校验表）与 `latest.yml`（自动更新清单，内容只有版本号与校验值）。

## 想彻底清掉数据

1. 退出应用
2. 删除 `%APPDATA%\AgentWorkPlatform\`（或只删其中的 `data\`）
3. 按 Windows 常规方式卸载

工作区里残留的 `refs/awp/sessions/*` 会在应用内删除会话或由孤儿基线回收清理；必要时也可以自行删除该命名空间下的 ref。

## 这份说明会不会变

会。自动更新已经加进来了，所以这份说明里写了它到底会连哪里、带走什么、怎么关掉——
兑现了当初的承诺：**以后再加崩溃上报或任何数据同步，也会先在 README 和本文件写清楚，并提供关闭方式**，不会悄悄加。
相关设计讨论见 [路线图](docs/ROADMAP.md) 的 M6。
