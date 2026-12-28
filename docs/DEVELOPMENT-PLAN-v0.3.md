# AgentWorkPlatform 开发计划 v0.3（重排）

> 重排日期：2026-12-28
> 基线：`main` @ `a672886`（工作区干净，与 `origin/main` 同步）
> 取代：`docs/DEVELOPMENT-PLAN-v0.2.md`（保留为历史记录，排期以本文为准）
> 事实依据：本次独立核对（`git log v0.2.0..HEAD`、`pnpm test`、`gh release view v0.2.0`、`gh repo view`、源码与文档比对），核验记录见附录 A。
> 决策记录（2026-12-28）：**D-1 已确认，下一版版本号 0.3.0**。
> **发布记录（2026-12-28 15:46）**：A1–A5 已完成，`v0.3.0` 正式发布（Release run 52250224230，5 个资产，Latest 已指向）。
> 本次发布**未签名**（仓库变量 `AWP_SIGNATURE_POLICY=optional`，无证书 Secrets）；资产名与 `latest.yml` 逐字一致。
> Phase A 剩余：仅 A2 里未做的部分（`docs/adapters/` 补 5 篇新 Agent 笔记、README 首屏截图等已归入 Phase D）。

## 0. 结论先行

一句话现状（发布前，2026-12-28 15:33）：**核心能力（会话托管 / 归档 / 审阅 / 首启向导 / 隐私告知 / bridge 自愈）都已完成并合入 main，但"发出去"和"验收过"停在 12-15 的 v0.2.0；12-16 至 12-28 的 26 个提交（首启向导、隐私同意、bridge 重连、6 个新 Agent 条目、Tools 页、界面整改）没有版本号可发，已装用户拿不到。**

> **当前状态（2026-12-28 15:46 发布后）**：上述 26 个提交已随 **v0.3.0** 正式发布，GitHub `releases/latest` 已指向 v0.3.0，装了 0.2.0 的用户可自动更新。下面的 F1–F5 是**发布前的核对结论**，保留作为决策依据。

本轮重排依据的五条事实：

| # | 事实 | 影响 |
|---|---|---|
| F1 | 线上 `v0.2.0` 发布于 2026-12-15，标签指向 `5bfee8a`，`main` 已领先 26 个提交。线上资产是旧点号命名：`AgentWorkPlatform.Setup.0.2.0.exe` 等 4 件（无 blockmap），与 README 写的 `AgentWorkPlatform-<version>-Setup.exe` 也不一致。本地 12-28 12:31 重建的 `0.2.0` 安装包仍是旧版本号，且构建早于最后的 `a672886`（13:38）。 | 不升版本号就发不出去；自动更新对 0.2.0 用户永远判定"已是最新" |
| F2 | 文档滞后于代码：`PROGRESS.md` 没记录 12-14 以后的 P0 / P1 安全 / P2 任何一轮；`TODO.md`「下一步建议」列的仍是已完成的 M4 收尾项；`RELEASE-CHECKLIST.md` 全未勾；`README.md` 仍把空壳包 `packages/adapters` / `packages/ui` 写成实现，归档写 14 类（实际 15 个 manifest 配了归档来源），文档链接漏了 `chatgpt.md`；`PLAN.md` 仍写 Kimi CLI 归档"分支开发中"；`docs/adapters/` 缺 5 个新 Agent 的笔记 | 发版前必须做一次文档对齐，否则发出去的都是错的 |
| F3 | 能力闸门默认只审计不拦截：`audit: true`、`enforce: false`、`requireConfirmation: false`（`packages/core/src/gate.ts:54-56`） | 与"破坏性操作 100% 二次确认"的目标有落差，需要一次明确决策 |
| F4 | 12-21~12-25 大改过窗口嵌入与界面（`WindowPane.tsx` 重写约 574 行，`embed.ts` / `window/manager.ts` / `overlay.rs` 均有改动），而 L3 实机验收记录停在 11-16 | 嵌入功能的验收结论已过期，发布后第一件事是重跑 |
| F5 | `P1-6` 高风险模块补测试只完成一部分：`bridge/client.ts`、`window/embed.ts` 已有 `bridge-protocol` / `bridge-embed` / `embed-app-overlay` 覆盖；`changes/service.ts`、`changes/git.ts`、`pty/manager.ts`、`db/archive-repo.ts` 仍无任何测试引用 | 补 4 个模块，不是 6 个 |

重排原则：

1. **先发布收口，再补质量债**：功能已在主干、298 条测试全绿，卡住的只是版本号与文档。
2. **外部等待立刻启动**：签名申请（SignPath / Certum，审核 1–2 周）与 Phase A 并行提交，不占人日。
3. **验收跟着改动走**：12-25 动过的嵌入路径，发布后重跑 L3 实机清单。
4. **M5 并行编排与 P4 场景继续等真实用户信号**，不提前开工。

---

## 1. 进度总账（截至 2026-12-28）

### 1.1 里程碑

| 里程碑 | 状态 | 说明 / 未完成部分 |
|---|---|---|
| M0 骨架 | ✅ 完成 | — |
| M1 CLI Agent | ✅ 完成 | Job Object 已由 bridge 接替；CLI 会话跨进程恢复未做（架构级，不排期） |
| M2 历史归档 | ✅ 核心完成 | 注册清单 16 类（8 CLI + 8 GUI），15 类配了归档来源（`kimi-code-gui` 尚未接归档）；遗留：OpenCode SDK 实时流、ZCode artifacts、qoder leveldb |
| M3 GUI Agent | 🟡 L1/L2 完成，L3 实验可用 | 键盘焦点已修并实测；IME / 快捷键 / 拖拽 / 无障碍 / 模态框 / 下拉菜单 / DPI 变化 / 性能 / 缩略图回归未验收，且 12-25 改动后验收过期 |
| M4 Diff 审阅 | 🟡 核心完成 | 终审闭环（非 Git 快照与回滚、归档汇入、运行中自动刷新）已由 P1 补齐；遗留：逐轮基线切分、按时间/数量保留 |
| M4.5 等待信号 / 统一历史 | ✅ 完成 | — |
| P1 审阅闭环 + 红线 #3 | ✅ 完成 | — |
| M5 并行编排 | ⬜ 未开始 | 等真实用户信号（Phase E） |
| M6 打磨扩展 | ⬜ 未开始 | 托盘/通知（M4.5）与自动更新（P0-5）已完成；MCP 配置共享、AGENTS.md 注入、每 Agent 档案、Aider/Cline、接入向导 UI 化未做 |

### 1.2 v0.2 计划各阶段状态

**P0 · 发布基础设施**

| ID | 状态 | 依据 / 缺口 |
|---|---|---|
| P0-1 CI 补跑测试 | ✅ 完成 | `.github/workflows/ci.yml`：test → typecheck → build → verify:packaging；独立 Rust bridge job |
| P0-2 bridge 干净 runner 编译 | ✅ 完成 | 去掉 `--offline`，加 cargo 缓存 job |
| P0-3 发布 workflow | 🟡 代码完成，新版门禁未实测 | `release.yml` 在 2026-12-15 的 `v0.2.0` 上成功跑过一次（run 49456964686）；但之后的资产名门禁、无空格产物名、草稿转正式流程都是 12-15 之后才改的，尚未再打 tag 跑过 |
| P0-4 代码签名 | ❌ 未做 | 无证书，仍是未签名 + SHA256；需提交申请 |
| P0-5 自动更新 | ✅ 代码完成 | electron-updater + update-feed + 设置开关 + 隐私说明；新版未发，更新链路未在线上验证 |
| P0-6 版本号策略 | 🟡 已升 0.3.0，未打标签 | 2026-12-28 决策 0.3.0，版本字段已全仓升级（根 / desktop / workspace 包 / Rust bridge / README / PROGRESS / RELEASE-CHECKLIST）；tag 与产物待 A3–A4 |
| P0-7 文档对齐 | 🟡 12-28 做过一轮，再出新漂移 | 见 F2 |

**P1 · 安全与可信**

| ID | 状态 | 依据 / 缺口 |
|---|---|---|
| P1-1 渲染进程 sandbox | ✅ 完成 | — |
| P1-2 能力模型 + 闸门 + 二次确认面板 | ✅ 机制完成 | 默认只审计不拦截（F3），见 Phase B3 |
| P1-3 解析器健壮性 | ✅ 完成 | 新接入解析器同样走 `safe.ts` 边界，畸形样本覆盖 |
| P1-4 回归样本集 | ✅ 完成 | fixtures / baseline 已随新 Agent 扩展 |
| P1-5 一键诊断包 | ✅ 完成 | — |
| P1-6 高风险模块补测试 | 🟡 2/6 有覆盖 | `bridge/client`、`window/embed` 有测试；`changes/service`、`changes/git`、`pty/manager`、`db/archive-repo` 无测试引用 — 见 Phase B1 |

**P2 · 零运维与首次体验**

| ID | 状态 | 依据 / 缺口 |
|---|---|---|
| P2-1 首次运行向导 + 安装指引 + 最小演示 | ✅ 完成（12-16） | 向导四步、可跳过、不反复强推；安装指引只给链接与命令，不自动执行第三方软件 |
| P2-2 示例工作区 / 演示模式 | 🟡 仅向导内内存演示 | 独立演示模式 / 真实示例工作区 / 持久化未做（待决策，倾向不做） |
| P2-3 安装 / 升级 / 卸载回归矩阵 | ❌ 未做 | `RELEASE-CHECKLIST.md` §3 全未勾 — 见 Phase C2 |
| P2-4 bridge 协议协商 + 自动重连 | ✅ 完成（12-17） | 只恢复通道，嵌入退回 L2 由用户重嵌 |
| P2-5 迁移前备份 + 失败回滚 | ❌ 未做 | 迁移自愈已有，缺备份与回滚 — 见 Phase B2 |
| P2-6 首次运行隐私告知 | ✅ 完成（12-17） | 归档默认开启但首启须明确同意；拒绝后停止扫描并清理 |
| P2-7 配置导出 / 导入 | ❌ 未做 | 纯本地 JSON — 见 Phase E1 |

**P3 · 口碑与分发**

| ID | 状态 | 依据 / 缺口 |
|---|---|---|
| P3-1 仓库门面 | ❌ 未做 | 实测：description 空、topics 空、无截图/GIF；2 star / 0 fork / 4 issue |
| P3-2 分发渠道 | ❌ 未做 | 无 winget / Scoop 清单 |
| P3-3 反馈通道 | 🟡 部分 | Issue 模板与诊断包入口已有；Discussions 未开启；设置页/README 的版本信息复制入口待核对 |
| P3-4 文档补齐 | ❌ 未做 | `docs/adapters/` 11 篇，缺 5 篇：antigravity-cli、antigravity-gui、minimax-code-gui、kimi-code-cli、kimi-code-gui；无 FAQ / 安装排障 |
| P3-5 文档-实现对照常态化 | ❌ 未做 | 无脚本、无门禁 |

**P4 · 从用户长出的场景**：P4-1 ~ P4-4 全部 ❌ 未开始（依赖真实用户信号）。

### 1.3 未完成清单（按计划阶段归位）

| 项 | 来源 | 现状 | 计划阶段 |
|---|---|---|---|
| 26 个提交已随 v0.3.0 发布 | P0-6 / F1 | ✅ 2026-12-28 完成：Release `v0.3.0` 正式发布，Latest 已指向 | —（已完成） |
| 文档全面滞后 | P0-7 / F2 | 待做 | A2 |
| release.yml 新版门禁实测 | P0-3 | ✅ 2026-12-28 完成（run 52250224230） | —（已完成） |
| `changes/service`、`changes/git`、`pty/manager`、`db/archive-repo` 补测试 | P1-6 | 4 个模块无测试 | B1 |
| 迁移前备份 + 失败回滚 | P2-5 | 待做 | B2 |
| 能力闸门默认策略 | P1-2 / F3 | 默认只审计 | B3 |
| 删空壳包 / lint | 工程债 | 待做 | B4 |
| L3 实机验收重跑 | M3 / F4 | 结论过期 | C1 |
| 干净虚拟机安装矩阵 | P2-3 | 待做 | C2 |
| 自动更新线上验证 | P0-5 | 未验证 | C3 |
| 代码签名 | P0-4 | 待提交申请 | C4（外部等待并行） |
| 仓库门面 / winget / Discussions / 文档 / 对照脚本 | P3-1~P3-5 | 待做 | D1–D5 |
| 配置导出导入、演示模式决策、逐轮基线切分、保留策略 | P2-7 / P2-2 / M4 遗留 | 待做 | E1 |
| Kimi Code GUI 归档、OpenCode SDK 实时流、ZCode artifacts、qoder leveldb | M2 遗留 | 待做（先核实来源存在） | E2 |
| P4 场景、M5 并行编排、M6 剩余、CLI 跨进程恢复 | P4 / M5 / M6 | 未开始 | E3（等信号） |

---

## 2. 阶段计划

单人执行，人日为估算；外部审核不计入人日。阶段顺序：A → B → C → D，E 按需。签名申请（C4）在 W1 立即提交，与 A/B 并行等待。

### Phase A · 发布收口（W1：12/29–01/04，约 2 人日）

**目标**：把 26 个提交变成可下载、可更新、文档自洽的 0.3.0。

| ID | 任务 | 落点 | 完成定义 | 人日 |
|---|---|---|---|---|
| A1 | 定版本 0.3.0（✅ 2026-12-28 完成并已发布） | 根 `package.json` / `apps/desktop/package.json` / 各 workspace 包 / `native/agent-bridge/Cargo.toml` / 文档版本号 | 全仓版本一致（已核：7 个 package.json + Cargo.toml/Cargo.lock + adapter 版本常量 + README / PROGRESS / RELEASE-CHECKLIST 当前版本行）；`v0.3.0` 标签留待 A4 打 | 0.25（已完成） |
| A2 | 文档对齐（按下方清单） | README / PLAN / PROGRESS / TODO / ROADMAP / RELEASE-CHECKLIST | 🟡 已做公开面订正（README 版本 / 归档类数 15 / 空壳包目录说明 / ChatGPT 笔记链接；PLAN 的 Kimi 归档来源与 parser 覆盖类数；ROADMAP 的 15 类归档注记）；PROGRESS / TODO / RELEASE-CHECKLIST 为维护者内部文档（`.gitignore` 已排除，不随仓库发布），已同步本次发布结果 | 1（剩余归 Phase D） |
| A3 | 重建与自检 | `pnpm build:bridge` → `pnpm build` → `pnpm dist` → `pnpm verify:release` → `pnpm verify:assets` | ✅ 2026-12-28：bridge 编译通过；本地 `release/` 被运行中的实例占用（EBUSY），改用 `AWP_RELEASE_OUTPUT=release-030` 打包成功；`verify:release` 21 项通过（签名 UNMET 按 optional 放行），`verify:assets` 16 项通过 | 0.25（已完成） |
| A4 | 实测 release.yml 新版门禁 | 打 `v0.3.0` 标签 → 草稿 → 上传前 / 线上资产名门禁 → 草稿转正式 | ✅ 2026-12-28：tag `v0.3.0` → `7d5a635`，Release run 52250224230 全步骤通过（草稿 → 线上资产名核对 → 转正式），无空格产物名首次实测通过 | 0.5（已完成） |
| A5 | 发布后核对 | `gh release view v0.3.0`、下载安装包核对 SHA-256 | ✅ 2026-12-28：5 个资产齐（安装包 136,255,978 B + blockmap + sha256 + latest.yml + SHA256SUMS）；`releases/latest` 已指向 v0.3.0；线上 SHA-256 `087545ff…` 与 `SHA256SUMS` 一致；`releases/latest/download/latest.yml` 返回 version 0.3.0、path 无空格文件名；安装包 HEAD 200 | 0.25（已完成） |

**A2 文档对齐清单**

- `README.md`：版本 0.2.0 → 0.3.0；目录里 `packages/adapters` / `packages/ui` 改为实际状态（或 B4 删包后删行）；归档类数 14 → 实际 15（或改为"托管 16 类 / 归档 15 类"并交给 D5 对照脚本锁定）；文档链接补 `chatgpt.md`；安装提示里的安装包文件名与线上实际资产名对齐。
- `docs/PLAN.md`：Kimi Code CLI 历史来源改为已合入（`wire.jsonl` + 归属判定）；分层说明按现状（Event/Session Store 在 `main/db`，两个空壳包状态）；通道数、parser 数按当前值复核。
- `docs/PROGRESS.md`：补一节 "P0 发布基础设施 / P1 安全与可信 / P2 首启与自愈 / 新 Agent 接入（12-14 ~ 12-28）"；重写 §5 已知问题（删掉"非 Git 无 patch 不能回滚""ChangeSet 不自动刷新""归档改动未入队""WorkBuddy 未汇入"等已被 P1 解决的条目）；§6 指向本文。
- `docs/TODO.md`：「下一步建议」里已完成的 M4 项打勾或删除；剩余项与本文 §1.3 对齐并标注所属阶段 A–E。
- `docs/ROADMAP.md`：M2 注记更新（Kimi 已合入）；M3 / M4 状态与未完成项对齐；补一句 P0/P1/P2 的归属。
- `docs/RELEASE-CHECKLIST.md`：把本轮已实际做过且有记录的项打勾；未做项保持空并注明"排期以 DEVELOPMENT-PLAN-v0.3 为准"。

**出口标准**：GitHub Release `v0.3.0` 正式发布且 5 个资产名一致；`pnpm verify:release` / `verify:assets` PASS；README / PROGRESS 不再有已证伪的陈述。

### Phase B · 质量护栏与安全收口（W2–W3：01/05–01/18，约 7–11 人日）

**目标**：把"能发"变成"敢发"——高风险模块有测试，数据库升级有退路，安全默认值有明确说法。

| ID | 任务 | 落点 | 完成定义 | 人日 |
|---|---|---|---|---|
| B1 | 4 个高风险模块补测试 | `tests/` 新增用例（命名可调） | 每个模块覆盖主路径 + 至少一条失败/边界路径。顺序：`changes/git`（diff 解析、基线、untracked）→ `changes/service`（接受/回滚、路径越界）→ `db/archive-repo`（FTS、裁剪、迁移后读写）→ `pty/manager`（启动/停止/回放/幂等，node-pty 可注入桩） | 5–8 |
| B2 | P2-5 迁移前备份 + 失败回滚 | `main/db/migrate.ts`、`migrations.ts`、`tests/migrations.test.ts` | 迁移前复制 `app.db` 到 `data/backups/`（保留最近 N 份）；迁移抛错时还原备份并以旧版本正常启动，日志/界面有明确提示；备份失败不阻塞启动 | 1–2 |
| B3 | 能力闸门默认策略（F3） | `packages/core/src/gate.ts`、设置页、`docs/SECURITY-MODEL.md`、`README.md` | 决策落纸并改代码：推荐 `requireConfirmation` 默认开（破坏性通道走既有确认面板），`enforce` 在 B1 测试通过后再评估默认开；若继续全部只审计，则在 README / SECURITY 显著写明"默认只记录不拦截，可在设置中开启拦截" | 0.5–1 |
| B4 | 工程债小项 | 删除 `packages/adapters`、`packages/ui`（`cn` 并入 desktop 或 core）；评估最小 lint（可选） | `pnpm typecheck` / `build` / `test` 全绿；README / PLAN 同步 | 0.5–1 |

**出口标准**：`pnpm test` 在 298 条基础上新增 B1/B2 用例且全绿；4 个模块均有测试引用；迁移失败演练通过；闸门默认行为有测试 + 文档。完成后可发 0.3.1 补丁版（也可把 B 并入下一个小版本）。

### Phase C · 实机验收与签名（W4–W5：01/19–02/01，约 5–9 人日 + 外部等待）

**目标**：在真机上证明"能用、能装、能升"，并推进签名。

| ID | 任务 | 落点 | 完成定义 | 人日 |
|---|---|---|---|---|
| C1 | L3 实机验收回归（12-25 改动后重跑） | `RELEASE-CHECKLIST.md` §1 | 逐项验：键盘输入、中文输入法（候选框跟随 / 上屏 / 不串）、快捷键（Ctrl+C/V/K）、拖拽、模态框 / 下拉 / 右键菜单、LIVE↔EMBED 无黑屏、150% DPI 及运行中改缩放、切换会话 0 次 detach、嵌入性能；至少 Qoder + WorkBuddy（有 ZCode 则加测）。任一项黑屏 / 丢输入 / 窗口还原即算不过，记缺陷回 TODO | 1.5–2.5 |
| C2 | P2-3 干净虚拟机安装矩阵 | `RELEASE-CHECKLIST.md` §3 | 至少 Win11 24H2 + Win10 1809 两套环境跑完：安装 → 首启向导（含隐私同意）→ 建会话 → 覆盖升级（0.2.0 → 0.3.x，数据 / 归档不丢）→ 卸载（程序清除、数据按说明保留或清理）→ 杀软不误拦 bridge。Smart App Control 与杀软环境可延后，但未验必须在 Release 注明 | 3–5 |
| C3 | 自动更新线上验证 | 安装线上 0.2.0 的机器 | 0.2.0 客户端检测到 0.3.x → 下载 → 校验 → 重启完成升级；设置里关闭后不再检查 | 0.5–1 |
| C4 | 代码签名（P0-4） | `docs/CODE-SIGNING.md`、`release.yml` Secrets、`scripts/sign-release.mjs` | W1 即提交 SignPath Foundation（备选 Certum Open Source / IV 自购）；证书到位后接线，`pnpm sign:release -- --verify` 返回 Valid，`AWP_REQUIRE_SIGNATURE=1 pnpm verify:release` 全 PASS | 1–2（+外部等待 1–2 周） |

**出口标准**：`RELEASE-CHECKLIST` §1 全部勾选或有书面缺陷记录；§3 至少 2 个环境通过；自动更新实测通过；签名要么生效，要么在 Release 里明确写"仍未签名 + 延期计划"。

### Phase D · 分发与口碑（W6–W7：02/02–02/15，约 4–6 人日）

**目标**：让目标用户找得到、看得懂、敢装、能反馈。

| ID | 任务 | 落点 | 完成定义 | 人日 |
|---|---|---|---|---|
| D1 | P3-1 仓库门面 | GitHub 仓库设置 + `README.md` 首屏 | description / topics 填好；README 首屏 3 屏内说清"是什么、和每天开三个 CLI 的关系"，配统一审阅与多 Agent 会话截图或 GIF | 1–2 |
| D2 | P3-2 winget（先）/ Scoop | 新增清单 / 上游 PR | `winget install` 可安装 0.3.x；清单校验通过并向上游提 PR（审核等待不阻塞主线） | 1–2 |
| D3 | P3-3 反馈通道 | GitHub Discussions + README / 设置页 | 开启 Discussions（Announcements / Q&A / Ideas）；README 与设置页"关于"放 Issue 链接 + 一键复制版本信息；诊断包入口首屏可达 | 0.5 |
| D4 | P3-4 文档补齐 | `docs/adapters/` + `docs/FAQ.md`（或等价） | 补 5 篇：antigravity-cli、antigravity-gui、minimax-code-gui、kimi-code-cli、kimi-code-gui（注明暂未接归档）；补安装排障、常见问题、性能建议、从"开三个终端"迁移的对照 | 1–2 |
| D5 | P3-5 文档-实现对照脚本 | `scripts/check-docs.mjs` + `package.json` + CI / release | 核对：全仓版本号一致、README 的 DB 版本与 migrations 最新版一致、Agent 清单数 / 归档数 / 适配笔记数、通道数；接入 `pnpm verify:docs` 并在发版 workflow 必跑 | 1 |

**出口标准**：仓库首页到 Release 不超过 3 次点击；`pnpm verify:docs` PASS 且进入发版门禁；winget 清单已提交（合并进度不阻塞）；至少 1 条来自非作者用户的完整 issue 且 72 小时内有实质回应（外部依赖）。

### Phase E · 体验补完与长线（W8 起，按需，不占关键路径）

**E1 小项（每项 1–2 人日，可穿插）**

- P2-7 配置导出 / 导入：纯本地 JSON，覆盖工作区列表与偏好。
- P2-2 演示模式：推荐不做独立模式——向导内内存演示已满足"0 依赖跑通一次审阅"验收；标记为"已降级完成"。
- M4 逐轮基线切分：在用户输入 / Agent turn 边界捕获基线，替换"本轮 = 会话基线"。
- M4 保留策略：ChangeSet 与隐藏 ref 按时间 / 数量主动回收（当前仅孤儿回收）。

**E2 M2 遗留（先核实来源真实存在再动手）**

- Kimi Code GUI 归档：`kimi-code-gui.json` 目前无 `discover`，与 CLI 共用 `~/.kimi-code/sessions`，归属判据已有 `archive/ownership.ts`（按 `clientKind=desktop` 归属桌面端），按此接入。
- OpenCode SDK 实时事件流（历史已由 SQLite 覆盖，价值待评估）。
- ZCode `cli/artifacts` 工具输出附件回读。
- qoder `%APPDATA%/Qoder` leveldb 会话（确认存在再做）。

**E3 等真实用户信号（P4 闸门）**

- P4-1 / P4-2：`docs/USE-CASES.md` 与四条准入标准。
- P4-3 首个场景：a. AGENTS.md / MCP 配置注入；b. 多 Agent 改动统一审批收口；c. 会话成本 / 耗时对比（c 需先补实时 token / 成本采集）。
- M5 并行编排：worktree 隔离 + N 路派发 + 结果对比（15–25 人日；写型互斥与 worktree 工具作为前置已具备）。
- M6 剩余：MCP 配置共享、AGENTS.md 注入、每 Agent 模型档案、Aider / Cline 接入、接入向导 UI 化。
- CLI 会话跨进程恢复：架构级，单独评估，不承诺。

---

## 3. 一页纸排期

| 周 | 日期 | 主线 | 并行 / 外部 | 出口标准 |
|---|---|---|---|---|
| W1 | 12/29–01/04 | **A** 发布收口（0.3.0） | C4 提交签名申请 | Release v0.3.0 上线，5 资产名一致，文档对齐 |
| W2 | 01/05–01/11 | **B** 补测试 + 迁移备份 | 等签名审核 | `changes/git`、`changes/service` 等测试入库 |
| W3 | 01/12–01/18 | **B** 完成 + 闸门默认值 + 删空壳包 | 等签名审核 | `pnpm test` 全绿；闸门默认行为有测试与文档；可发 0.3.1 |
| W4 | 01/19–01/25 | **C** L3 实机验收 + 安装矩阵 | | §1 有结论；至少 1 套干净环境通过 |
| W5 | 01/26–02/01 | **C** 升级 / 自动更新实测 + 签名接线 | 证书到位即接入 | §3 至少 2 环境通过；签名生效或写入延期说明 |
| W6 | 02/02–02/08 | **D** 仓库门面 + winget + Discussions | winget PR 审核 | 仓库首页可直达下载；Discussions 可用 |
| W7 | 02/09–02/15 | **D** 文档补齐 + 对照脚本 | | `pnpm verify:docs` PASS 并接入发版 |
| W8+ | 02/16 起 | **E** 按需：E1 小项 / E2 M2 遗留 | P4 信号 | 仅在出现真实用户信号或有明确收益时开工 |

---

## 4. 明确不做（本轮）

| # | 不做 | 理由 |
|---|---|---|
| N1 | 账号 / 登录 / 订阅 / 支付 / license | 沿用 v0.2；全仓无 auth 能力，定位为免费本地工具 |
| N2 | 小程序 / 应用商店上架 | 合规成本与定位冲突 |
| N3 | 通用编排画布 / 造 Agent 平台 | 头部厂商正在关停这类形态 |
| N4 | macOS / Linux | Windows 单平台（ConPTY / Win32 / Job Object） |
| N5 | 独立演示模式（P2-2） | 向导内内存演示已满足首启验收（待决策确认） |
| N6 | 自动下载执行第三方 Agent 安装包 | 许可与供应链风险；只给链接与命令 |
| N7 | 本轮启动 M5 并行编排、P4 场景 | 等真实用户信号 |
| N8 | CLI 跨进程恢复 | 架构级投入，只评估不开工 |

---

## 5. 待拍板决策

| # | 决策 | 推荐 | 备选 | 影响 |
|---|---|---|---|---|
| D-1 | 下一版版本号 | **已定：0.3.0**（2026-12-28 确认）：26 个提交含 6 个新 Agent 条目（Antigravity CLI/GUI、MiniMax Code、ChatGPT、Kimi Code CLI/GUI）、Tools 页、首启向导、界面整改，属新增功能 | ~~0.2.1~~（未采纳） | A1（版本字段已升级）与全部文档 |
| D-2 | 能力闸门默认值 | B3 内先默认打开 `requireConfirmation`（破坏性通道走既有二次确认），`enforce` 等 B1 测试通过后再评估 | 继续默认只审计，在 README / SECURITY 写明 | B3 |
| D-3 | P2-2 演示模式是否独立化 | 不做独立模式，向导内内存演示即验收口径 | 独立演示模式（+1–2 人日） | E1 |
| D-4 | 签名路线 | SignPath Foundation → Certum Open Source → IV 自购 | 先只发未签名版 + SHA256 | C4 |

---

## 6. 文档维护约定（防再次漂移）

- 每个阶段收尾在 `PROGRESS.md` 追加一节（沿用现有格式），在 `TODO.md` 勾选对应项。
- 功能提交与文档订正在同一批或相邻提交完成，不把文档留到"以后统一改"。
- 发版前跑 `pnpm verify:docs`（D5 落地后）；在此之前人工对照附录 A 的核验项。
- 排期以本文为准；v0.2 只作历史记录。

---

## 附录 A：本次核验记录（2026-12-28）

| 项 | 方法 | 结果 |
|---|---|---|
| 代码基线 | `git log -1` / `git status -sb` | `a672886`（2026-12-28 13:38 +0800），`main...origin/main` 同步，工作区干净 |
| 线上版本 | `gh release view v0.2.0` | 2026-12-15 发布，Latest；资产 4 件：`AgentWorkPlatform.Setup.0.2.0.exe`、`AgentWorkPlatform.Setup.0.2.0.exe.sha256`、`latest.yml`、`SHA256SUMS`（旧点号命名，无 blockmap） |
| 标签差距 | `git rev-parse v0.2.0^{commit}` / `git log v0.2.0..HEAD --oneline` | 发布前：标签指向 `5bfee8a`（12-15 11:39），HEAD 领先 26 个提交；发布后 `v0.3.0` → `7d5a635` |
| 本地产物 | `release/` 目录 | 12-28 12:31–12:32 重建的 0.2.0 五件套 `AgentWorkPlatform-0.2.0-Setup.exe`（约 136 MB）等；早于 HEAD 提交时间 13:38 |
| Actions 运行记录 | `gh run list` | `v0.2.0` 的 Release 运行成功（2026-12-15，run 49456964686）；`v0.3.0` 的 Release 运行成功（2026-12-28，run 52250224230，全步骤通过）；同批 CI（run 52250208756）成功 |
| 测试 | `pnpm test` | 298 条通过 / 0 失败（35 个测试文件，约 15 秒） |
| Agent 清单 | `packages/registry/agents/*.json` | 16 个（8 CLI + 8 GUI）；15 个配置了 `discover` 归档来源；`kimi-code-gui` 没有 |
| 能力闸门默认值 | `packages/core/src/gate.ts:54-56` | `audit: true`、`enforce: false`、`requireConfirmation: false` |
| 高风险模块测试覆盖 | 在 `tests/` 检索模块引用 | `bridge/client`、`window/embed` 有引用；`changes/service`、`changes/git`、`pty/manager`、`db/archive-repo` 无引用 |
| 空壳包 | `packages/adapters/src/index.ts`、`packages/ui/src/index.ts` | 仍存在（504 / 150 字节） |
| 仓库门面 | `gh repo view` | description 空、topics 空、Discussions 关闭、2 star / 0 fork / 4 issue |
| 文档滞后 | 对照 `PROGRESS.md` / `TODO.md` / `README.md` / `PLAN.md` / `ROADMAP.md` / `RELEASE-CHECKLIST.md` / `docs/adapters/` | 见 F2 |

## 附录 B：与既有文档的关系

| 文档 | 关系 |
|---|---|
| `docs/DEVELOPMENT-PLAN-v0.2.md` | 历史版本，保留其任务拆解与估算依据；排期、状态以本文为准 |
| `docs/ROADMAP.md` | 里程碑定义（M0–M6）继续有效；M3/M4 状态与 P 阶段归属见本文 §1 |
| `docs/PLAN.md` | 设计与数据模型；现状订正列入 Phase A2 |
| `docs/PROGRESS.md` | 交接记录；每次阶段收尾追加，§6 已指向本文 |
| `docs/TODO.md` | 任务勾选清单；与本文 §1.3 对齐 |
| `docs/RELEASE-CHECKLIST.md` | 发版与实机验收清单；Phase A/C 直接复用 |
| `docs/SECURITY-MODEL.md` / `docs/CODE-SIGNING.md` | 安全机制与签名路线；B3、C4 的事实依据 |
