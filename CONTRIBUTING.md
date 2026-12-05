# 贡献指南

谢谢你愿意帮这个项目。它是 Windows 桌面应用，构建链里带 Rust 原生助手和两个需要重编译的 Node 原生模块，环境准备比纯 TypeScript 项目麻烦一点，先把下面看完再动手。

## 环境

| 依赖 | 要求 | 说明 |
|---|---|---|
| Windows | 10 1809+ / x64 | ConPTY 是内嵌终端的前提 |
| Node.js | 22+ | 根 `package.json` 的 `engines` 声明 |
| pnpm | 11 | `packageManager` 锁定 11.24.0，直接用 corepack 即可 |
| Rust | 1.100+ | 只在编译 `native/agent-bridge` 时需要 |
| C++ 生成工具 | VS2019+ | node-pty / better-sqlite3 重编译、bridge 链接 |

```bash
pnpm install
pnpm dev
```

国内网络可选用镜像加速；海外环境请跳过，直接用官方源：

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
```

> `native/agent-bridge/.cargo/config.toml` 把 crates.io 指向了 `rsproxy.cn` 镜像，同样是为国内网络准备的；
> 海外环境拉不到 crate 时，可临时移除 `replace-with` 段改回官方源。另外 `pnpm build:bridge` 用的是
> `cargo build --offline`，依赖本机已缓存的 crate。

## 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 开发模式启动桌面应用 |
| `pnpm typecheck` | 全 workspace 类型检查 |
| `pnpm test` | 自动化测试（parser 归一化 / 迁移幂等 / trigram 检索边界） |
| `pnpm build` | 构建桌面端（不编译 Rust bridge） |
| `pnpm build:bridge` | 编译 `native/agent-bridge` |
| `pnpm dist` | bridge + 桌面端 + NSIS 安装包，输出到 `release/` |
| `pnpm verify:release` | 只读自检打包产物，打印 SHA-256 与签名状态 |
| `pnpm sign:release` | 给安装包做 Authenticode 签名（未配置证书时脚本会打印接法） |

> **CI 说明**：`build-bridge.mjs` 目前用 `cargo build --offline`，依赖本机已缓存的 crate，
> 干净的 CI runner 上无法直接编译。因此 CI 只跑 `install` / `typecheck` / `build`，
> 暂不包含 bridge 与安装包构建。要做可验证构建（例如申请 SignPath 免费签名）时，
> 得先把 `--offline` 和 `.cargo/config.toml` 的镜像配置改成可在 CI 复现的形式。

## 动手前先读

- [设计方案](docs/PLAN.md)：定位、边界、架构与数据模型
- [路线图](docs/ROADMAP.md)：里程碑与验收标准
- 待办与已知问题看 GitHub Issues / Projects

## 改动红线

这个项目原先没有测试框架，现在补上了第一批自动化测试：`packages/parsers` 的归一化、SQLite 迁移的幂等与自愈、
trigram 检索的边界行为（`pnpm test`，零新增依赖，用 Node 内置的 `node:test` + `node:sqlite`）。

窗口嵌入、Diff 审阅这类 GUI 行为仍然只能靠「类型检查 + 构建 + 实机验收」兜底，以下模块改之前必须先跑一遍对应回归：

- **M3 窗口嵌入与键盘焦点** — `apps/desktop/src/main/window/`、`apps/desktop/src/main/bridge/`、`native/agent-bridge/`。
  改动后至少验证：Qoder / WorkBuddy 嵌入可见、点击后能输入、切换会话与视图、150% DPI 缩放、
  已运行实例接管、bridge 崩溃后自愈。
- **M4 Diff 审阅** — `apps/desktop/src/main/changes/`、渲染层 `ReviewView.tsx`。
  改动后至少验证：基线生成、文件与 hunk 的接受 / 回滚、审阅队列、非 Git 工作区不报错。
- **归档解析** — `packages/parsers/`。新增或修改适配器时用真实样本验证，别只靠类型检查。
- **Git 写操作的作用域** — `apps/desktop/src/main/changes/repos.ts`。渲染层只持有主进程派生的仓库 id，
  主进程按已登记的工作区 / ChangeSet / 运行中会话反查绝对路径；新增 Git 操作入口时必须走 `resolveRepoPath`，
  不要把渲染层传来的路径直接喂给 git。
- **归档库体积** — `apps/desktop/src/main/db/fts-maintenance.ts`。trigram 索引会随增量导入越来越松散，
  维护任务每 6 小时检查一次，膨胀超阈值就重建 + VACUUM。改动迁移后请确认 `archive_events_fts` 没被重建出多余 segment。

一句话：**别只跑 `pnpm typecheck` 就提 PR**，GUI 和 Diff 的很多问题类型系统看不见。

## 提交与 PR

- 提交信息沿用仓库现有风格：`type(scope): 简述`，例如 `fix(m3): …`、`docs: …`、`feat(release): …`
- 一个 PR 一件事，别把格式化与功能改动混在一起
- PR 前至少跑：`pnpm typecheck`、`pnpm build`；动了 bridge 再跑 `pnpm build:bridge`；
  打了安装包再跑 `pnpm verify:release`
- PR 描述写清楚**怎么验的**，GUI 相关改动附实机结论（Windows 版本、DPI、Agent 与版本）
- 不要提交 `release/`、数据库、日志、日志片段里的本机路径、证书 / 私钥 / `.env`

## 提 Issue

Bug 请用仓库的 Issue 模板，尽量附上：Windows 版本、DPI 缩放、Agent 名称与版本、应用版本、
复现步骤、`%APPDATA%/AgentWorkPlatform/data/logs` 里的相关片段。
**贴日志前请先删掉本机用户名、绝对路径和会话内容里的敏感信息。**

安全或隐私问题请走 [安全政策](SECURITY.md) 私下报告，不要开公开 Issue。

## 许可证

提交贡献即表示同意按 [MIT](LICENSE) 授权你的改动。
