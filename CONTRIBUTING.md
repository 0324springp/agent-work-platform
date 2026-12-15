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

> `pnpm build:bridge` 默认走**官方 crates.io**（`cargo build --release --locked`），所以干净的 CI runner 也能复现。
> 国内网络拉不动 crate 时，脚本会识别「网络不可达」并自动改用 rsproxy 镜像重试一次；也可以显式指定：
> `$env:AWP_CARGO_MIRROR='rsproxy' pnpm build:bridge`（`$env:AWP_CARGO_MIRROR='crates.io'` 可强制只用官方源）。
> 之前这里写的是 `--offline`，它要求本机 `~/.cargo/registry` 里已经有全部 crate，干净 runner 上必然失败。

## 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 开发模式启动桌面应用 |
| `pnpm typecheck` | 全 workspace 类型检查 |
| `pnpm test` | 自动化测试（parser 归一化 / 迁移幂等 / trigram 检索边界） |
| `pnpm build` | 构建桌面端（不编译 Rust bridge） |
| `pnpm build:bridge` | 编译 `native/agent-bridge` |
| `pnpm dist` | bridge + 桌面端 + NSIS 安装包，输出到 `release/` |
| `pnpm release:checksum` | 给发布产物生成 `.sha256` 与 `SHA256SUMS` 校验文件 |
| `pnpm verify:release` | 只读自检发布产物（存在性 / 校验和 / latest.yml / 架构 / 签名） |
| `pnpm verify:assets` | 只读校验**发布资产名**：上传后的真实资产名必须与 latest.yml 的 path / files[].url 逐字一致 |
| `pnpm sign:release` | 给安装包做 Authenticode 签名（未配置证书时脚本会打印接法） |

> **CI 说明**：`.github/workflows/ci.yml` 分两个 job——`check` 跑 install / test / typecheck / build；
> `bridge` 在干净的 windows runner 上真正编译 Rust bridge（官方 crates.io 源 + `~/.cargo/registry` 缓存）。
> 打包与发版在 `.github/workflows/release.yml`（打 tag 触发），流程见下面「发版流程」。

## 发版流程

面向没参与过发布的人：从改版本号到 GitHub 上出现安装包，全流程如下。

### 一次发布要准备什么

| 项目 | 在哪 | 说明 |
|---|---|---|
| 版本号 | 根 `package.json` 与 `apps/desktop/package.json` | 两处 `version` 要一起改、保持一致；tag  `v` + 这个版本号 |
| 自动更新源 | `apps/desktop/update-feed.json` 的 `url` | 填发布资产所在地址的根目录，例：`https://github.com/<owner>/<repo>/releases/latest/download`（本仓库对应 `https://github.com/0324springp/agent-work-platform/releases/latest/download`）。留空则本次产物没有 `latest.yml`，release workflow 会直接报错拦住 |
| 签名证书 | 仓库 Secrets：`AWP_SIGN_PFX_BASE64`（base64 后的 `.pfx`）+ `AWP_SIGN_PFX_PASSWORD` | 没有就不配，产物会以「未签名」发布（见下） |
| 签名策略 | 仓库变量：`AWP_SIGNATURE_POLICY` | `required`（默认，未签名即失败不发版）/ `optional`（允许发未签名版本，Release 说明里会标注）。旧开关 `AWP_ALLOW_UNSIGNED=1` 等价于 `optional`（优先级见下） |

### 步骤

1. **本地先跑通一遍**

   ```bash
   pnpm install
   pnpm test             # 必须全绿
   pnpm typecheck
   pnpm dist             # bridge + 桌面端 + NSIS 安装包，产物在 release/
   pnpm release:checksum # 生成 .sha256 与 SHA256SUMS
   pnpm verify:release   # 自检；未签名时退出码 5（见下面的退出码表）
   pnpm verify:assets    # 资产名一致性校验：本地文件名 ↔ latest.yml ↔ .sha256 ↔ SHA256SUMS
   ```

2. **提交并打 tag**

   ```bash
   git add -A
   git commit -m "release: v0.2.0"
   git tag v0.2.0
   git push origin main
   git push origin v0.2.0    # tag 一推，Release workflow 就开始跑
   ```

   > tag 必须与两个 `package.json` 的 `version` 一致，否则 workflow 的「检查发布配置」这一步会失败并说明差在哪。

3. **等 workflow 跑完**（`.github/workflows/release.yml`）

   步骤顺序固定：checkout → install → test → typecheck → 装 Rust → 缓存 cargo → 编译 bridge →
   构建桌面端 → 打 NSIS 包 → 检查发布配置 → （有证书则）签名并记录签名状态 → 生成校验文件 →
   **产物自检** → **核对发布资产名（上传前）** → 上传工作流产物 → **创建 GitHub Release（草稿）** →
   **核对线上资产名** → **发布 Release（草稿转正式）**。

   后三步是发版链上的资产名门禁：先建草稿、把线上真实资产名核对通过，再把草稿转成正式 Release。
   核对不过就停在草稿态（草稿对公众不可见），不会发出一个自动更新下载不了的版本。

4. **产物在哪**

   - GitHub 仓库的 Releases 页面：`AgentWorkPlatform-<version>-Setup.exe`、同名 `.blockmap`、同名 `.sha256`、`SHA256SUMS`、`latest.yml`
     （文件名里**不能有空格**，见下面「发布资产名必须与 latest.yml 一致」）
   - workflow 运行页的 Artifacts 里也有一份（`windows-installer-<run number>`），失败时同样会留一份便于排查

### 发布资产名必须与 latest.yml 一致（0.2.0 踩过的坑）

GitHub 在保存 Release 资产时会对文件名做规范化（平台侧 `sanitize_file_name`），**空格会被换成点**。
0.2.0 发布后核对产物时才发现：

| | 本地文件名 | 上传后的真实资产名 |
|---|---|---|
| 安装包 | `AgentWorkPlatform Setup 0.2.0.exe` | `AgentWorkPlatform.Setup.0.2.0.exe` |

而 electron-builder 写进 `latest.yml` 的 `path` / `files[].url` 仍是带空格的名字，
electron-updater 的 generic provider 直接拿它拼下载地址 → 404 → 自动更新下载失败。
0.2.0 靠发布后人工重传 `latest.yml` 才恢复；现在改成流程内自动拦截。

**现在的做法**：产物名由 `apps/desktop/electron-builder.config.mjs` 的 `artifactName` 决定，
不含空格（`AgentWorkPlatform-<version>-Setup.exe`），平台不会改写它，
「上传后的真实资产名」与「latest.yml 里的 path / files[].url」天然逐字相同。

规则与依据（改之前先看，**不要凭印象扩**）：`scripts/lib/github-asset-name.mjs` 顶部记着来源——
[cli/cli#7024](https://github.com/cli/cli/issues/7024#issuecomment-1473622969)（平台侧规则转述）、
[cli/cli#10585](https://github.com/cli/cli/issues/10585)（GitHub 员工确认空白字符会被替换，issue 以 not planned 关闭），
以及 v0.2.0 的实测记录。单元测试见 `tests/github-asset-name.test.ts`。

**两道自动门禁**（都在发版 workflow 里）：

| 步骤 | 做什么 | 不过会怎样 |
|---|---|---|
| 核对发布资产名（上传前） | `pnpm verify:assets`：比对产物目录、`latest.yml` 的 path / `files[].url`、`.sha256` 内容里的文件名、`SHA256SUMS` 的条目 | 退出码 3，发布中止 |
| 核对线上资产名 | 上传完成后用 `gh release view <tag> --json assets` 读回**真实**资产名再比一次 | 退出码 3，Release 停在草稿态、不发布 |

`pnpm verify:assets` 的退出码：0 通过 / 1 用法错误 / 2 必要文件缺失 / 3 资产名不一致（拦住发布）。

**发布后的人工核对点**（每次发完做一遍）：

```powershell
gh release view <tag> --json assets --jq '.assets[].name'
```

期望 5 个资产，名字与 `latest.yml` 里的 `path` 逐字相同：

```
AgentWorkPlatform-<version>-Setup.exe
AgentWorkPlatform-<version>-Setup.exe.blockmap
AgentWorkPlatform-<version>-Setup.exe.sha256
SHA256SUMS
latest.yml
```

再顺带确认两件事：

- `latest.yml` 里 `path` / `files[].url` 指向的文件，在 Release 资产清单里**存在**；
- `SHA256SUMS` 里列的每个文件，都能在 Release 资产清单里找到（不多不少）。

### 校验文件里写什么名字

- `<安装包>.sha256`：内容是 `<sha256>  <安装包的资产名>`——写**安装包**的名字，
  不是 `.sha256` 自己的名字（写错的话，用户拿到的校验文件对不上自己下载的文件）。
- `SHA256SUMS`：只列**真正会发布的资产**（安装包、`.blockmap`、`.sha256`、`latest.yml`），
  不列打包目录里的其它文件（`builder-debug.yml` 之类线上并不存在，列进去 `sha256sum -c` 会报错）。
- `.blockmap` 必须发布：它是 NSIS 差分更新的依据，缺了只能退回整包下载。

两份文件都由 `pnpm release:checksum` 生成，名字取自同一个 `artifactName`。

### 为什么现在的安装包没签名

公开签名证书要用维护者本人的主体去申请（SignPath Foundation 免费计划、Certum Open Source，或自购 OV / EV），
审批与私钥保管都在维护者手上，仓库里不放任何证书材料。证书到位之前，
`pnpm verify:release` 会把「未签名」判为**未满足项并以退出码 5 结束**——它不会假装通过。

要发一个明知道自己没签名的版本：把仓库变量 `AWP_SIGNATURE_POLICY` 设为 `optional`，
workflow 会在 Release 说明与运行摘要里明确写出「未签名」，用户安装时仍会看到「未知发布者」。

### 拿到证书之后要做什么

1. 申请到 `.pfx`（SignPath / Certum / 自购都行），在 **Settings → Secrets and variables → Actions → Secrets** 里加两个 Secret：
   - `AWP_SIGN_PFX_BASE64`：`.pfx` 文件的 base64（Windows：`[Convert]::ToBase64String([IO.File]::ReadAllBytes('awp.pfx'))`）
   - `AWP_SIGN_PFX_PASSWORD`：`.pfx` 口令
2. 仓库变量 `AWP_SIGNATURE_POLICY` 保持 `required`。
3. **重新发一个版本**（打新 tag）：workflow 会自动还原证书、签名、验签，并把签名状态写进 Release 说明。
   已经在 Releases 上的旧版本不会被补签名——签名必须发生在打包那一刻。
4. 本地复核：`pnpm sign:release -- --verify`（应输出 `Valid`）。
5. 装上签名版之前，用户看到的仍是旧版本的「未知发布者」提示；升级是渐进的，不会突然改掉。

### 自检退出码（`pnpm verify:release`）

| 退出码 | 含义 | 常见原因 |
|---|---|---|
| 0 | 全部通过 | — |
| 1 | 用法错误 | 参数写错 |
| 2 | 产物缺失 | 没跑 `pnpm dist`，或 `--release-dir` 指错了 |
| 3 | 校验和不符 | 产物被改动过，或 `.sha256` 与文件对不上 |
| 4 | 元数据不一致 | `latest.yml` 的版本 / 路径与 tag 或安装包文件名对不上 |
| 5 | 签名未满足 | 未签名或签名无效（配 `AWP_SIGNATURE_POLICY=optional` 或 `AWP_ALLOW_UNSIGNED=1` 可放行，但仍会打印未满足项） |

这几条判定有回归测试兜着：`tests/verify-release.test.ts` 会在 `pnpm test` 里实际跑一遍产物齐全 / 缺失 / 校验和不符 / 版本不一致 / 未签名五种情况。
测试的子进程不继承宿主环境里的签名变量（`AWP_SIGNATURE_POLICY` / `AWP_ALLOW_UNSIGNED` / `AWP_REQUIRE_SIGNATURE` / `AWP_SIGNATURE_PROBE` 一律由用例自己声明），
所以本地开发机、CI runner 和发版 runner 上跑出来的结果一致。

### 签名是怎么判的

- **有没有内嵌签名**：读 PE 的 Certificate Table（数据目录第 4 项）。表为空就是没签，不依赖宿主工具。
- **签名是否有效**：才问操作系统（`Get-AuthenticodeSignature`）。宿主没有可用的 PowerShell 时（CI runner 上会踩到），
  这一步问不到就按上一条判定签名状态，并在输出里写明「宿主签名校验器不可用」；产物确实带内嵌签名却无法确认有效性时，
  按 fail-closed 处理（判失败，不放行）。
- 要指定用哪个命令问操作系统：`AWP_SIGNATURE_PROBE=pwsh pnpm verify:release`。

### 签名门禁的优先级

三个开关的作用关系（`scripts/verify-release.mjs` 按这个顺序解析）：

| 开关 | 作用 | 说明 |
|---|---|---|
| `AWP_SIGNATURE_POLICY` | 主开关 | `required`（默认）/ `optional`；不认识的取值按 `required` 处理（fail-closed：宁可拦住发布，也不误放行） |
| `AWP_REQUIRE_SIGNATURE=0` | 旧开关 | 只在没设 `AWP_SIGNATURE_POLICY` 时等价于 `optional` |
| `AWP_ALLOW_UNSIGNED=1` | 旧开关 | 等价于 `optional`，且不受主开关约束（主开关是 `required` 也会放行） |

- `optional` 与 `AWP_ALLOW_UNSIGNED=1` 都不会伪装成「已签名」：未签名仍然记为**未满足项**并打印在输出里，
  只是退出码从 5 变成 0；`required` 下未签名产物一律退出码 5。
- 输出里会写明这次是按哪条路径放行的（`AWP_SIGNATURE_POLICY=optional` 还是 `AWP_ALLOW_UNSIGNED=1`）。

> 发版 workflow 里 `AWP_SIGNATURE_POLICY` 只在需要它的步骤声明（检查发布配置 / 产物自检 / 创建 Release / 发布摘要），
> 不放在 workflow 级 env——workflow 级 env 会漏进 `pnpm test` 步骤，
> 宿主环境里的 `optional` 会把测试里「required 下未签名应判失败」的断言变成 0。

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
