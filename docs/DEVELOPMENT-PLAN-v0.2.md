# AgentWorkPlatform 开发计划 v0.2

> 计划日期：2026-12-13 · 计划窗口：v0.2 发布准备 → v0.3 场景化
>
> **已被取代（2026-12-28）**：排期与进度以 `docs/DEVELOPMENT-PLAN-v0.3.md` 为准；本文保留作历史记录。
> 读者：作者本人 + 未来加入的开发者 · 定位：**可直接照着开工的执行文档**
> 事实依据：`docs/PUBLIC-READINESS-AUDIT.md`（现状盘点，76 处文件级证据）、`docs/MARKET-REPORT-FACT-CHECK.md`（外部事实核对：成立 6 / 有偏差 3 / 不成立 0）
> 仓库依据：`README.md`、`docs/PLAN.md`、`docs/ROADMAP.md`、`docs/PROGRESS.md`、`docs/TODO.md`、`docs/RELEASE-CHECKLIST.md`、`docs/CODE-SIGNING.md`、`.github/workflows/ci.yml`、`package.json`
> 本文只描述计划，**未修改任何产品代码**。
> 与既有文档的关系：`docs/ROADMAP.md` 记录 M0–M6 里程碑（做什么），`docs/PLAN.md` 记录设计（怎么设计），**本文记录下一轮怎么排、怎么验收**；三者冲突时以本文的"排期与验收"为准。

## 标注约定（阅读时请先看这个）

| 标记 | 含义 |
|---|---|
| 【现状】 | 有文件路径（尽量带行号）支撑的事实陈述 |
| 【建议】 | 我的推断或主张，尚未验证，可被推翻 |
| 【需确认】 | 需要外部事实核实、供应商报价或属地主管部门确认的事项 |
| 【不做】 | 明确排除，写在这里是为了防止范围悄悄变大 |

---

## 0. 本文档怎么用

### 0.1 一句话战略

以现有本地资产为地基，先让它**能装、敢装、能用**，再从真实用户里长出场景；**不做通用编排平台**。

外部证据支持这条主线（详见 `docs/MARKET-REPORT-FACT-CHECK.md`）：OpenAI 自定义 GPT 于 2026-12-11 全面退役、Agent Builder / Evals 于 2026-11-30 停用、腾讯元器于 2026-11-09 停服、Claude Cowork 于 2026-09-16 并回 Claude——**头部厂商正在关停"造 Agent / 编排平台"这类形态**。同时 `docs/MARKET-REPORT-FACT-CHECK.md` 判定"方向 A（面向垂直人群的工作台）"的需求证据存在命题替换与被同源材料反向证伪的问题，权重应下调。

### 0.2 阅读顺序

1. §1 目标与非目标 —— 先确认这一版**不做什么**
2. §2 阶段划分 —— 五个阶段，每阶段含任务/验收/依赖/工作量/风险
3. §3 架构取舍 —— 现在修什么、推迟什么
4. §4–§5 不收费的取舍与合规关系 —— 产品与法务边界
5. §6–§7 指标与排期 —— 怎么判断有效、怎么排

### 0.3 开工前的三件前置事（顺序不要换）

1. **把工作区未提交改动提交到主干**。【现状】当前工作区有 27 个已跟踪文件被修改、13 个新文件未入库（`git status --short`），其中 F5（非 Git 回滚）/ F6（等待信号）/ F7（live↔archive 打通）/ F8（写型会话互斥）**只存在于本地**，公开仓库 `origin/main`（`cd90213`，2026-12-05）与已发布的 v0.1.0 安装包（构建于 2026-11-17）都没有这些能力。【现状】已发布安装包落后 HEAD 两个提交 + 整个 M4.5/P1。
   → 不先做这件事，后面所有阶段都建在一个**别人拿不到的基线**上。
2. **把 `pnpm test` 加进 CI**。【现状】`.github/workflows/ci.yml` 只有 install → typecheck → build 三步，**没有 test step**；`docs/TODO.md` 自己列了这项工程债。改动量约 15 分钟，收益是挡住后面所有回归。
3. **定签名路线并提交申请**。【现状】`docs/TODO.md`「签名决策」仍是 `[~]`；`docs/CODE-SIGNING.md` 已给出三条路径与接法，但 SignPath 免费路线审核需 1–2 周，**这是全计划里最长的外部等待**，要最先发起。

### 0.4 如果要并行开工

| 可并行的部分 | 不能并行的部分 |
|---|---|
| P0-2（bridge CI 化）与 P0-1（CI 加测试） | P0-4 签名依赖 P0-3（release workflow 存在）才能走 SignPath |
| P1-4（parser 样本集）与 P1-3（parser 健壮性） | P1-2（能力模型）依赖 P1-1（sandbox）定下的边界 |
| P2-2（安装矩阵）与 P2-4（bridge 自愈） | P3 依赖 P0 产物与 P2 首次体验 |
| §3 的"删空壳包"可随时做，0.5–1 人日，互不阻塞 | — |

---

## 1. 目标与非目标

### 1.1 目标（这一版要达成什么）

| # | 目标 | 可观测含义 |
|---|---|---|
| G1 | **能装**：陌生用户从下载到装好，全程不撞死胡同 | 干净虚拟机安装成功率；SmartScreen 提示不再是终点 |
| G2 | **敢装**：包的来源可验证，权限面用户看得懂、能控制 | Authenticode 状态 Valid；破坏性操作 100% 有确认 |
| G3 | **能用**：不读文档也能完成第一个真实任务 | 首启→完成首个任务并审阅一次 diff 的时长 |
| G4 | **出事能止血**：崩溃可诊断，异常能自愈，版本能升级 | 崩溃率；bridge 自愈成功率；自动更新覆盖率 |
| G5 | **有反馈回路**：真实用户的问题能回流到主干 | Issue 首响时长；非作者用户 issue 数 |

### 1.2 非目标（这一版明确**不做**）

> 这一节的作用是防止范围悄悄变大。以下每一条都写了"为什么现在不做"，将来有人提议时可以直接引用。

| # | 不做 | 理由 |
|---|---|---|
| N1 | 账号体系、登录、订阅、支付、license 校验、激活码 | 已定商业模式为不收费；且【现状】全仓源码 grep `login\|auth\|oauth\|license\|billing\|subscription\|quota\|telemetry\|userId\|tenant` **零命中**（唯一命中是 `scripts/sign-release.mjs` 的 PFX 密码），架构上从未预留 |
| N2 | 小程序分发、应用商店上架、微信生态 | 会触发支付/标识/平台规则一整套合规（见 §5），与"面向开发者的免费本地工具"定位冲突 |
| N3 | 通用编排画布、Agent 构造器、"造 Agent 平台" | 外部证据显示头部厂商正在关停这类形态（§0.1）；【建议】做这类产品的沉没成本极高 |
| N4 | 多平台（macOS / Linux） | 【现状】`docs/PLAN.md` 关键决策 #2 是刻意的 Windows-only；ConPTY / Win32 / Job Object / 注册表扫描 / NSIS 全是 Windows 绑定。跨平台抽象会持续摊薄 Windows 深度投入 |
| N5 | 移动端、Web 端、服务端、headless 模式 | 【现状】当前无 Docker / 无服务端 / 无 Web 端 / 无 headless（`apps/desktop/electron-builder.config.mjs`） |
| N6 | 自建模型代理、提示词编排、token 托管 | 【现状】全仓 `packages/` 与 `apps/desktop/src/` grep `fetch(\|axios\|WebSocket\|XMLHttpRequest` **零命中**；AI 能力完全来自被托管的第三方进程 |
| N7 | 本轮不做 M5 并行编排（N 路派发 + worktree 隔离 + 结果对比） | 前置已具备（写型会话互斥 `main/sessions/guard.ts`、worktree 工具 `main/changes/worktree.ts`），但三项加起来 15–25 人日且不解决"装不上/用不了"，推迟到 P4 之后单独评估 |
| N8 | 本机多用户隔离、跨机配置同步、团队共享 | 无账号无后端 → 见 §4.1。【现状】`SECURITY.md`「不在范围内」已明示"不提供本机多用户隔离" |
| N9 | 不做默认遥测 / 后台崩溃上报 | 保住隐私承诺（这是产品的差异化资产）。例外：自动更新的版本检查会联网，必须显式披露 + 可关闭（见 §4.3） |
| N10 | CLI 会话跨进程恢复 | 【现状】`docs/PROGRESS.md` §5 明确"应用重启后，CLI 会话无法恢复"（node-pty 句柄不能跨进程继承）。需要架构级方案，成本高收益不确定。降级方案：重启后明确标记已结束 + 提供"在同一目录一键重启" |
| N11 | 一次性解决全部文档漂移 | 只修会误导用户的部分（§2 的 P0-7），历史文档的完整重写推到 P3 |

### 1.3 关于"面向公众发布"的口径澄清

**【建议】本计划中的"面向公众发布"= 公开可获取（GitHub Releases / 公开仓库 / 包管理器清单），不等于面向大众 C 端。**

理由：目标用户已定为开发者 / 极客 / 同时使用多个编程 Agent 的那批人（§1.1 G3 的验收对象就是这类用户）。"公开"的含义是**陌生人可以下载安装并自行判断风险**，而不是"任何人打开都有第一分钟价值"。

【现状】这正是当前最大的落差：`docs/PUBLIC-READINESS-AUDIT.md` §5.2 记录，对"没装任何编程 Agent 的普通人"而言第一分钟是零价值——空状态只说"当前可用的 CLI Agent 0 个，请先安装"（`apps/desktop/src/renderer/src/App.tsx:34`），快速派发直接红字报错（`renderer/components/QuickDispatch.tsx:145`），而"Agent 体检"只探测不安装（`renderer/components/AgentDoctor.tsx` 全篇只有探测与刷新按钮）。

**因此本计划把"首次体验"做成 P2 的独立阶段，而不是 P0 的附属品。**

---

## 2. 阶段划分

阶段顺序不可随意调换：**P0 是所有后续阶段的前置（没有可复现的发布流水线，后面的验收都无法回归）；P1 的安全收敛必须在公开发布前完成；P2 决定真实用户是否留得住；P3 决定有没有人找到；P4 决定产品往哪长。**

---

### P0 · 发布基础设施

> **落地状态（2026-12-14）**：P0-1 / P0-2 / P0-3 / P0-5 / P0-7 的代码部分已完成。
> CI 已跑测试并新增独立的 bridge 编译 job；`scripts/build-bridge.mjs` 去掉 `--offline`，默认走官方 crates.io + `--locked`，
> 国内网络不可达时自动回退 rsproxy 镜像；新增 `.github/workflows/release.yml`（打 tag 触发，产出 NSIS + SHA256 + `latest.yml`）
> 与重写的 `scripts/verify-release.mjs`（退出码 0/1/2/3/4/5 可判定，未签名不放过）；已接 electron-updater
> （只在正式版通道启用、更新源集中在 `apps/desktop/update-feed.json`、设置页可关闭、失败可回退）；
> README / PRIVACY / CONTRIBUTING / docs/PLAN.md 已按代码事实订正。
> **仍未做**：P0-4 代码签名（证书申请与私钥保管由维护者本人处理，workflow 已留好 Secrets 注入点）。
> **更新（2026-12-28）**：P0-6 完成，版本号统一为 `0.2.0`（根 / `apps/desktop` / workspace 包 / Rust bridge / 文档），
> 本地产物已按 0.2.0 重新构建（`AgentWorkPlatform-0.2.0-Setup.exe`）。

**目标**：把"能装"从主观感受变成可复现的事实——任何人 clone 仓库都能产出与 Release 一致的安装包，且安装包有签名、有更新通道。

#### 任务清单

| ID | 任务 | 落点 | 建议产出 |
|---|---|---|---|
| P0-1 | CI 补跑测试 | `.github/workflows/ci.yml`（现只有 install/typecheck/build 三步） | 增加 `pnpm test` step；建议同时加 `pnpm --filter @awp/desktop typecheck` 显式校验 |
| P0-2 | bridge 可在干净 runner 编译 | `scripts/build-bridge.mjs:22`（`cargo build --release --locked --offline`）、`native/agent-bridge/.cargo/config.toml`（rsproxy 镜像） | 去掉 `--offline`；提供 CI 模式（CI 用官方 crates.io + `actions/cache` 缓存 `~/.cargo/registry`），本地仍可保留镜像 |
| P0-3 | 发布 workflow | 新增 `.github/workflows/release.yml` | install → test → typecheck → build → build:bridge → dist → `pnpm verify:release` → 上传 Release + SHA256 + `latest.yml` |
| P0-4 | 代码签名 | `scripts/sign-release.mjs`（已支持 PFX / 证书库 / SHA1 三种接法，无需改 `electron-builder.config.mjs`） | 首选 SignPath Foundation 免费申请；兜底 Certum Open Source 或 IV 自购（路线见 `docs/CODE-SIGNING.md`） |
| P0-5 | 自动更新 | `apps/desktop/package.json`（已引入 electron-updater 6.8.11）、`apps/desktop/electron-builder.config.mjs` | 引入 electron-updater + generic provider，指向 GitHub Releases；**同时必须**改 `PRIVACY.md` / `README.md` 并提供关闭开关 |
| P0-6 | 版本号策略 | 根 `package.json`（已统一为 `0.2.0`） | ✅ 已完成（2026-12-28）：SemVer；公开可安装版 `0.2.0`；根 / `apps/desktop` / workspace 包 / `native/agent-bridge/Cargo.toml` / 文档全部对齐；tag 与 package.json version 对齐 |
| P0-7 | 文档对齐（只修会误导用户的） | `README.md:33`（写 `user_version = 8`，实际 10，见 `docs/PROGRESS.md:20`）、`README.md:50,77`（未签名说明）、`renderer/components/AgentDoctor.tsx:97`（停留在 M3 前）、`docs/PLAN.md:152`（写"56 个 invoke 通道"）、`docs/PLAN.md:69,71`（声称 `packages/adapters` / `packages/ui` 有内容） | ✅ 已完成（2026-12-28 复核：README 已对齐版本 0.2.0 / DB v11 / 16 类 Agent 清单 / 14 类归档解析；PLAN 已对齐 75 invoke / 74 接线）；并把"文档-实现对照"列入发版 checklist |

> **P0-5 的连带义务**：【现状】`PRIVACY.md`「这份说明会不会变」已承诺"以后如果要加自动更新、崩溃上报或任何数据同步，会先在 README 和本文件明确写出，并提供关闭方式，不会悄悄加"。**加自动更新必须先改隐私说明**，这不是可选项。

#### 验收标准（可执行 / 可观测）

1. `pnpm verify:release` 全部 PASS；严格模式下 `AWP_REQUIRE_SIGNATURE=1 pnpm verify:release` 也 PASS（该脚本已支持此开关，见 `scripts/verify-release.mjs`；注意 `AWP_REQUIRE_SIGNATURE` 只在未设置 `AWP_SIGNATURE_POLICY` 时才参与判定）。
2. `pnpm sign:release -- --verify` 返回 `Status = Valid`。
3. 全新 `windows-latest` runner 上 `pnpm build:bridge` 成功（当前做不到，`--offline` 依赖本机 crate 缓存）。
4. 故意提交一个失败测试 → CI 必须变红。
5. Release 资产齐全：安装包、SHA256、`latest.yml`。
6. 干净虚拟机（Win10 1809 / Win11）安装 → 启动无致命错误。
   **判定口径**：UAC 不再显示"未知发布者"= 通过；仍弹 SmartScreen"Windows 已保护你的电脑"= **不算不通过**（新证书零声誉期属正常，`docs/CODE-SIGNING.md` 已说明），但需在验收记录里把"未签名"与"SmartScreen 声誉不足"两件事分开记。
7. `PRIVACY.md` / `README.md` 已写明自动更新的联网行为与关闭方式。

#### 依赖关系

- P0 内部：P0-4（SignPath 路线）依赖 P0-3（SignPath 要求 CI 可验证构建 + 人工审批流）；Certum / IV 路线不依赖 P0-3。
- 外部依赖：无（可与 P1 的部分任务并行）。

#### 预估工作量

| 任务 | 人日 | 依据 |
|---|---|---|
| P0-1 | 0.5 | 单个 step，参考 `.github/workflows/ci.yml` 现有写法 |
| P0-2 | 2–3 | 需试通 Rust 工具链 + 缓存策略；不确定性在 rsproxy 镜像与官方源二选一的兼容性 |
| P0-3 | 2–3 | 需处理原生模块 rebuild（`apps/desktop/package.json` 的 `rebuild` 脚本，当前不在 CI，见 `docs/TODO.md` D7）与产物上传 |
| P0-4 | 1–2 | 脚本已备好，主要是证书申请与首次接线；**外部审核等待 1–2 周不计入人日** |
| P0-5 | 2–3 | 首次接 electron-updater + 渠道配置 + 隐私文档改动；增量更新与 asar/extraResources 的兼容坑是主要不确定性 |
| P0-6 | 0.5 | 策略讨论为主 |
| P0-7 | 1 | 约 8 处订正 + checklist 补一条 |
| **合计** | **9–13 人日** | 约 2–3 自然周（单人） |

#### 主要风险与回退

| 风险 | 回退方式 |
|---|---|
| SignPath 申请被拒（`docs/CODE-SIGNING.md` 已提示新项目可能因"可验证声誉"被拒） | 转 Certum Open Source（本地签名、不改 CI）或 IV 自购；不影响 P0 其余任务 |
| 证书成本超预期 | 先发未签名版 + SHA256 + GitHub Artifact Attestations 做来源证明，不阻塞 P1 |
| electron-updater 与 asar / extraResources 打包冲突 | 降级为"检查更新 → 跳转 Release 手动下载"，代码量小一个数量级 |
| 干净 runner 仍编不出 bridge | 把 build 与 publish 拆开：CI 只跑测试与 typecheck，bridge + 打包临时人工执行并把产物提交（**这是显式降级，不是终态**） |
| P0-5 破坏隐私承诺 | 若用户反馈抵触，直接在设置里默认关闭更新检查，功能降级为手动更新 |

---

### P1 · 安全与可信

**目标**：把"能读写任意目录、能强杀进程树、能嵌入第三方窗口、能解析别人 App 私有数据"的权限面，收敛成用户**看得懂、能控制、可审计**的模型；同时让"我装的包就是这份源码"可验证。

【现状】为什么必须现在做：`SECURITY.md`「信任边界」明确写着归档器"按**本机可信文件**设计，不把不可信输入当作安全边界……畸形输入导致解析失败、崩溃或资源占用属于健壮性问题"。面向公众发布后，陌生用户装的第三方 Agent 的会话文件就是**不可信输入**，这条免责不再成立。

> **落地状态（2026-12-15）**：P1 第三轮完成，**P1 全部任务已收口**。
> 本轮做的是 P1 最后两项：解析器健壮性（P1-3）与回归样本集（P1-4）。
> 解析入口统一到 `packages/parsers/src/safe.ts`（10 类 Agent 同一套失败语义），
> 单文件解析失败只跳过该文件、不中断导入、不崩主进程，错误可定位到 Agent / 文件 / 行；
> 建立 `tests/fixtures/parsers/` 脱敏样本集（20 份）＋ 显式更新的基线文件；
> 体积 / 行数 / 行长 / 事件数四道上限 + 时间预算；`pnpm test` 120 → 142 条全绿。
> 机制与用法见 `docs/SECURITY-MODEL.md` §11。
> P1-5（诊断包）在第二轮已落地；**P1-6（6 个高风险模块补测试）仍未做**，是 P1 之后唯一挂账项。

#### 任务清单

| ID | 任务 | 落点 | 说明 |
|---|---|---|---|
| P1-1 | 渲染进程开 sandbox | `apps/desktop/src/main/index.ts`（P1 第二轮已改为 `sandbox: true`） | 【现状】**已完成**：实机查证发现打包产物的 preload 里有 `require("zod")`（preload 从 `@awp/core` 根入口取通道常量，根入口依赖 zod），sandbox 下 preload 只能 require `electron/events/timers/url` → preload 加载即抛错，`window.awp` 为 undefined，整个应用变白。修法：通道常量拆到零依赖的 `packages/core/src/channels.ts`，preload 改从 `@awp/core/channels` 取。结论与证据见 `docs/SECURITY-MODEL.md` §7 |
| P1-2 | 三档能力模型 + 路径白名单 + 破坏性操作二次确认 | `packages/core/src/capabilities.ts`（纯声明，可单测）+ `packages/core/src/gate.ts`（开关语义）+ `apps/desktop/src/main/gate.ts`（执行）+ 渲染层确认面板 | 【现状】P1 第二轮已接入主进程 IPC 注册处，**默认只记录不拦截**（开关默认关，拦截逻辑已完整实现）；审计日志 + 一键诊断包已落地。详细机制见 `docs/SECURITY-MODEL.md` §5–§8 |
| P1-3 | 解析器健壮性（输入视为不可信） | `packages/parsers/src/{safe,limits}.ts`、`apps/desktop/src/main/archive/importer.ts` | 【现状】**已完成**（第三轮）：统一入口 `parseFile()` 永不抛异常，10 类 Agent（8 个 JSONL + OpenCode/ZCode 两个 SQLite）同一套失败语义；文件级失败只跳过该文件、错误记入 `status.errors`（含 Agent / 文件 / 行号）；上限：单文件 32 MiB、单行 1 MiB、20 万行、5 万事件、5 秒预算；坏 zstd、截断 JSONL、非 UTF-8 字节、深层嵌套均有测试覆盖。**未做**「格式版本探测 + 降级提示」——上游文件里没有可靠的版本字段可依赖 |
| P1-4 | 回归样本集 | `tests/fixtures/parsers/` | 【现状】**已完成**（第三轮）：10 类 Agent × {正常, 畸形} 共 20 份脱敏样本（全部自行构造的假数据，无真实会话、无联网下载）＋ 6 组跨 Agent 极端输入（空 / 截断 / 非 UTF-8 / 深层嵌套 / 垃圾内容 / 字段错乱）；配套 `baseline.json` 基线（确定性摘要），**只能显式更新**（`pnpm test:baselines`），测试里绝不自动接受新结果 |
| P1-5 | 一键诊断包（用户主动触发） | `apps/desktop/src/main/{zip,audit-store}.ts` + 设置面板入口 | 【现状】**已完成**（第二轮）：设置页「安全 → 诊断包 → 导出」，产出 `%APPDATA%/AgentWorkPlatform/data/diagnostics/awp-diagnostics-*.zip`；含 manifest / 应用日志 / 审计日志，用户目录与密钥类字段脱敏；**不自动上传** |
| P1-6 | 高风险模块补测试 | `tests/` | 【现状】**仍未做**（P1 之后唯一挂账项）：以下 6 个模块仍**零测试**：`changes/service.ts`(13.2KB)、`changes/git.ts`(11.7KB)、`pty/manager.ts`(15.6KB)、`bridge/client.ts`(16.2KB)、`db/archive-repo.ts`(12.3KB)、`window/embed.ts`(22.9KB)。注意 `changes/service.ts` 的路径越界部分已随第三轮收敛到 `packages/core/src/paths.ts` 并有测试，但该模块其余逻辑仍未覆盖 |

#### 验收标准

1. `sandbox: true` 下 `pnpm build` 通过，且实机 smoke 全通：建会话 → 终端输出 → 窗口嵌入可见 → 审阅 → hunk 回滚。
2. 新增 `tests/permissions.test.ts`：越界路径被拒；`destructive` 档通道在无确认时不执行；批量操作只确认一次但面板显示受影响文件数与行数。
3. 畸形样本不崩溃：喂入截断 JSONL / 垃圾 zstd / 超大文件，应用不退出，日志有明确记录。
4. 诊断包 3 步内生成，内容不含明文会话正文（可选脱敏开关），且"复制 Issue 摘要"可用。
5. P1-6 中至少 `changes/service.ts`、`changes/git.ts`、`pty/manager.ts`、`bridge/client.ts` 四个模块有回归测试且 `pnpm test` 全绿。
6. 实机验证：开启 sandbox 后 4 类 Agent（CLI ×2 + GUI ×2）会话均可创建与停止。

#### 依赖关系

- P1-1 → P1-2（能力模型的边界依赖 sandbox 结论）
- P1-3 → P1-4（先能容错，再补样本锁住行为）
- P1 整体不阻塞 P0，但**必须在任何公开发布之前完成**

#### 预估工作量

| 任务 | 人日 | 依据 |
|---|---|---|
| P1-1 | 1–2 | preload 已核查无需改；主要成本是实机回归矩阵（终端 + 嵌入 + 通知 + 归档） |
| P1-2 | 5–8 | 最大头。涉及 71 个 preload invoke 方法的分档、6–8 个破坏性通道的 UI 确认、路径白名单接入。参考 `main/changes/repos.ts:71-74` `resolveRepoPath` 的既有实现思路 |
| P1-3 | 3–5（实际约 1.5） | 8 个 JSONL parser 各加边界处理 + 超时；需构造畸形样本。实际做法：把失败边界抽到一层（`safe.ts`）而不是在 8 个 parser 里各写一遍，另把 OpenCode/ZCode 的行解析一并纳入，所以比估算便宜 |
| P1-4 | 2–4（实际约 1） | 8 个 JSONL parser × (1 份脱敏样本 + 1 条断言)，按每份 0.25–0.5 人日。实际补到 10 类 Agent × 2 份样本 + 1 个基线文件 + 1 条基线比对测试 |
| P1-5 | 2–3 | 打包 + 脱敏规则 + UI 入口 |
| P1-6 | 5–8 | 4 个模块，按每个 1–2 人日 |
| **合计** | **18–30 人日** | 约 4–6 自然周（单人） |

#### 主要风险与回退

| 风险 | 回退方式 |
|---|---|
| 开 sandbox 引发功能回归 | 保留 `sandbox: false` 但在 `SECURITY.md` 显式记录该风险；不阻塞 P1 其余任务 |
| 能力闸门一次改 63 个通道面太大 | **渐进式**：先只对 6–8 个破坏性通道上闸门（`git:commit`、`git:revert-file`、`changes:revert-file`、`changes:revert-hunk`、`changes:accept-file`、`changes:accept-hunk`、`sessions:remove`、`sessions:stop`），其余后置 |
| 确认弹窗过重（每次回滚都弹） | 批量操作合并为一次确认；提供"信任此工作区"的会话级豁免；设置里提供"严格 / 平衡（默认）/ 宽松"三档 |
| 收紧 parser 导致真实历史读不出 | 保留"宽松模式"开关，抽样验证后再转默认 |
| 诊断包泄露隐私反而被诟病 | 默认全脱敏（路径哈希化、会话正文排除），提供"包含原始日志"的显式二次确认 |

---

### P2 · 零运维与首次体验

**目标**：装完之后，用户不用读文档就知道下一步做什么；安装 / 升级 / 卸载不出错；异常能自愈。

> **落地状态（2026-12-16）**：**P2-1 已完成**（首次运行向导 + Agent 安装指引 + 最小演示能力）。
>
> - **首次运行向导**：`packages/core/src/onboarding.ts`（纯状态机，可单测）+ `apps/desktop/src/renderer/src/components/FirstRunWizard.tsx`（界面）。
>   流程固定四步：**检测 → 缺什么给安装指引 → 拉起一个 Agent → 审阅一次 diff** → 完成。
>   每一步都有明确出口；可跳过；跳过后记 `used` 标记，**不再自动强推**（空状态仍可手动重开）。
> - **安装指引**：数据集中在 `packages/registry/src/install-guides.ts`，10 类 Agent 的**官方安装页链接 + 可复制命令逐条对着官方文档核对过**（核对日期 2026-12-16）。
>   **不自动下载、不自动执行任何第三方软件** —— 界面只给链接与命令，由用户自己打开、自己复制。
>   同一份指引同时出现在首次运行向导与「Agent 体检」页（`AgentDoctor.tsx`），共用组件 `InstallGuideCard.tsx`。
> - **最小演示能力**：`packages/registry/src/demo.ts`（桩 Agent + 内置样例 diff），**不落盘真实仓库、不引入真实第三方依赖**，
>   0 个真实 Agent 也能走完一轮 diff 审阅；演示与真实审阅共用同一个 diff 渲染组件（`DiffPatch.tsx`）。
> - **闸门语义没动**：向导里的真实改动接受 / 回滚走既有 `changes:*` 通道与破坏性二次确认，向导不绕过能力闸门。
> - **测试**：`tests/onboarding.test.ts`（16 条）+ `tests/install-guides.test.ts`（9 条），`pnpm test` 166 → **191 条全绿**；typecheck / build 通过。
>
> **P2-1 剩余范围 / 与 P2-2 的边界（本轮只做最小版本，后续范围留给维护者决策）**：
> 本轮的演示能力只保证「用户能在向导里走完一轮」—— 演示改动是内存里的样例 diff，接受 / 回滚只改内存，
> 不落盘、不进真实改动集合流水线；真实改动仍然走 `changes:*` 通道与二次确认。
> **P2-2 尚未做**：示例工作区（真实目录）、演示模式接入真实会话与改动集合、演示数据生成器、演示态的持久化与清理。

#### 任务清单

| ID | 任务 | 落点 | 说明 |
|---|---|---|---|
| P2-1 | 首次运行向导 + Agent 安装指引 | `packages/core/src/onboarding.ts`、`packages/registry/src/install-guides.ts`、`renderer/components/{FirstRunWizard,InstallGuideCard,DiffPatch}.tsx`、`AgentDoctor.tsx`、`App.tsx` 空状态 | ✅ **已完成（2026-12-16）**：向导走通「检测 → 指引 → 拉起 → 审阅一次 diff」，可跳过、不反复强推；10 类 Agent 的官方安装页链接 + 可复制命令逐条核对（数据集中在 `packages/registry/src/install-guides.ts`）。**不自动下载执行第三方软件**（许可与供应链风险） |
| P2-2 | 示例工作区 / 演示模式 | 新增 | 让 0 依赖用户也能跑通一轮"审阅一次 diff"。【建议】备选方案：内置演示模式（桩 Agent + 假 diff），不落盘真实仓库，体积更小 |
| P2-3 | 安装 / 升级 / 卸载回归矩阵 | `docs/RELEASE-CHECKLIST.md` §3（当前全未勾） | 4 种环境：Win10 1809 / Win11 24H2 / Win11 开 Smart App Control / 装有杀软。每种跑：安装 → 首启 → 建会话 → 覆盖升级 → 卸载 → 数据残留检查 |
| P2-4 | bridge 协议版本协商 + 自动重连 | `apps/desktop/src/main/bridge/client.ts`、`native/agent-bridge/src/main.rs` | ✅ **已完成（2026-12-17）**：每条管道先协商协议 1.0，同主版本兼容。异常退出后按 300/600/1200/2000 ms 封顶退避自动重连，状态复用体检栏和降级提示。只恢复通道，嵌入退回 L2。见 [维护说明与 30 秒强杀回归](../native/agent-bridge/README.md) |
| P2-5 | 迁移前备份与失败回滚 | `apps/desktop/src/main/db/migrate.ts`、`migrations.ts` | 【现状】迁移自愈已有（`migrations.test.ts` 覆盖）；需补"迁移前自动备份 + 迁移失败自动回滚" |
| P2-6 | 首次运行的隐私告知 | 设置 / 首次运行向导 | ✅ **已完成（2026-12-17 调整）**：归档读取默认开启，首次须明确同意后才开始读取。`archive.enabled` 记录偏好，`archive.consent` 记录授权。拒绝后停止扫描和监听，清空已导入的归档与增量标记，重启保持关闭，只有在 设置 → 隐私 手动开启才恢复。旧版向导的明确拒绝也保留。文案、读取清单和测试见 §5.3。 |
| P2-7 | 配置导出 / 导入（纯本地） | 新增 | 【建议】补"无账号无后端"的刚需：换机后不用重配工作区与偏好。纯本地 JSON，不涉及云同步 |

> **【不做】P2-4 不含**：CLI 会话跨进程恢复（N10）、多开多实例（见 §3.5 推迟清单）、"自动安装第三方 Agent"。

#### 验收标准

1. 新用户路径全通：**下载 → 安装 → 首启 → 无需外部文档 → 完成"拉起一个 Agent + 审阅一次 diff"**。每一步记录时长与卡点。
2. 安装矩阵 4/4 通过（安装、覆盖升级后数据不丢、卸载后程序文件清除且数据目录按提示清理）。
3. bridge 被 `kill` 后 ≤ 30 秒自动恢复连接，**无需重启应用**。
4. 迁移故意失败时：DB 能回滚到迁移前状态，应用可正常启动并给出明确提示。
5. 诊断包入口与"关于"页的版本信息在首屏可达。

#### 依赖关系

- P2-1/P2-2 依赖 P0（要有可分发的安装包才能测首启）与 P1-1（sandbox 开关会影响首启路径）
- P2-4 依赖 P0-2（bridge 在 CI 可编译后才有干净的 bridge 行为基线）
- P2-7 建议在 P1-5（诊断包）之后做，可复用脱敏逻辑

#### 预估工作量

| 任务 | 人日 | 依据 |
|---|---|---|
| P2-1 | 2–3 | 主要是内容（10 个 Agent 的安装指引）+ UI；【现状】`packages/registry/agents/*.json` 已有 `installHints` 字段可复用 |
| P2-2 | 2–3 | 生成器 + 演示数据；【建议】若走"演示模式"可省 1 人日 |
| P2-3 | 3–5 | 4 环境 × 矩阵 + 记录；需准备 4 台环境（含 Smart App Control 开启），环境准备本身是隐性成本 |
| P2-4 | 2–3 | bridge 协议加版本字段 + 重连；【现状】`bridge/client.ts` 已有超时与崩溃降级逻辑可复用 |
| P2-5 | 1–2 | 迁移事务化已有（`docs/ROADMAP.md` M2 第 12 条），加备份/回滚 |
| P2-6 | 0.5–1 | 首次明确选择、授权持久化与偏好开关 |
| P2-7 | 1–2 | 纯本地 JSON 导入导出 |
| **合计** | **11–17 人日** | 约 3–4 自然周（单人） |

#### 主要风险与回退

| 风险 | 回退方式 |
|---|---|
| 自动安装第三方 CLI 触碰许可 / 供应链 | **刻意裁剪为"指引 + 复制命令"，不自动执行**；这是范围决策不是回退 |
| 示例工作区增加体积与困惑 | 降级为"演示模式"（桩 Agent，不落盘） |
| 4 种测试环境凑不齐 | 先跑 2 种（Win10 1809 + Win11 24H2），Smart App Control 与杀软场景延后，但**必须在 Release 说明中标注未验证** |
| bridge 自动重连引入竞态 | 只重连 bridge 通道，不自动恢复进行中的窗口嵌入（降级回 L2 缩略图） |
| 首次告知弹窗被当成打扰 | 明确选择后不再重复告知。跳过或点 ✕ 暂不读取，下次启动再问 |

---

### P3 · 口碑与分发

**目标**：让对的人找到我们；让他们第一次尝试后愿意留下；让反馈能回流到主干。

#### 任务清单

| ID | 任务 | 落点 | 说明 |
|---|---|---|---|
| P3-1 | 仓库门面 | 仓库描述、topics、`README.md` 首屏 | 【现状】仓库描述为空、topics 为空（2026-12-13 实测）。首屏要回答"这是什么、和我每天开三个 CLI 有什么关系"，配"统一审阅"的截图或 GIF |
| P3-2 | 分发渠道 | 新增 Scoop / winget 清单 | 【建议】纯文本清单，成本极低，能绕开"手动下载 + 未知发布者"的信任成本。**不做**应用商店 / 小程序 |
| P3-3 | 反馈通道 | Issue 模板（已有）+ Discussions + 诊断包入口（P1-5） | 不建后端。设置页与 README 放 Issue 链接 + 一键复制版本信息 |
| P3-4 | 文档补齐 | `docs/adapters/`（已有 10 篇，与 README 列表一致 ✅）、`docs/` 其余 | 补：安装排障、常见问题、性能建议、从"直接开三个终端"迁移的对照说明 |
| P3-5 | 文档-实现对照常态化 | 新增脚本 + checklist 条目 | 【现状】文档漂移是系统性的（README 写 DB v8 实际 v10；AgentDoctor 停留在 M3 前；PLAN 写 56 通道实际 75）。发版时跑一次对照检查 |

#### 验收标准

1. 新访客从仓库首页到下载页 ≤ 3 次点击。
2. 至少 1 条来自**目标用户（非作者本人）**的完整 issue，且 72 小时内有首个实质回应。
3. Scoop / winget 清单 PR 被合入官方清单仓库（可观测：合并记录）。
4. `docs/` 内所有"当前版本/数量/通道数"类陈述在发版当天全部为真。

#### 依赖关系

- 依赖 P0（要有可下载的安装包）与 P2（要有能走通的首次体验，否则拉来的人只会更快流失）
- P3-5 依赖 P0-7 的订正先做完

#### 预估工作量

| 任务 | 人日 | 依据 |
|---|---|---|
| P3-1 | 1–2 | README 重写 + 截图录制 |
| P3-2 | 1–2 | 两个清单文件 + 自测 |
| P3-3 | 0.5–1 | 模板与入口 |
| P3-4 | 1–2 | 4 篇文档 |
| P3-5 | 1 | 半自动化脚本（grep 关键数字 + 与代码比对） |
| **合计** | **5–8 人日** | 约 1–2 自然周（单人） |

#### 主要风险与回退

整体风险低。唯一实质风险是**渠道审核慢**（Scoop / winget 提 PR 后需维护者审核）——不阻塞，靠 README + Release 先行。

---

### P4 · 从用户长出的场景

**目标**：不预先设计场景，而是从 P1–P3 的真实使用里长出 1–2 个高频场景；且长出来之后仍然是"本地工具"，不是"平台"。

#### 任务清单

| ID | 任务 | 落点 | 说明 |
|---|---|---|---|
| P4-1 | 场景信号采集 | 新增 `docs/USE-CASES.md` | 把 Issue / Discussions / 诊断包里的诉求聚类；记录"哪个用户用哪种组合、卡在哪" |
| P4-2 | 场景准入标准 | 同上 | 【建议】四条硬标准，缺一不做：① 至少 3 个独立用户提过同一需求；② 能靠现有"三个统一"能力解决，不需新造编排引擎；③ 不引入账号 / 后端 / 遥测；④ 不依赖某个 Agent 的私有接口 |
| P4-3 | 首个候选场景实现 | 待 P4-1 数据确认后再定 | 【建议】候选（按契合度排序）：<br>**a. AGENTS.md / MCP 配置一次性注入**——【现状】`docs/ROADMAP.md` M6 已列，成本最低、对开发者受众最相关<br>**b. 多 Agent 改动的统一审批收口**——复用 `changes/` + 归档汇入（`packages/core/src/changes.ts`），缺的是审批流与批量操作<br>**c. 会话成本 / 耗时对比**——【现状】阻塞项：实时会话看不到 token / 成本，只有归档历史有（`renderer/components/HistoryView.tsx:441,443-444` 显示 `selected.cost`，字段定义在 `packages/core/src/archive.ts:22`），需先补实时采集 |
| P4-4 | M5 并行编排单独评估 | — | 【建议】推迟到 P4 之后。前置已具备（`main/sessions/guard.ts` 写型互斥 + `main/changes/worktree.ts` worktree 工具），但含三块：N 路派发、worktree 隔离与异常残留清理、结果对比视图 |

#### 验收标准

1. `docs/USE-CASES.md` 累积 ≥ 10 条来自真实用户的场景记录。
2. 选定的 1 个场景获得 ≥ 3 个独立用户"这解决了我"的确认，且已合入主干。
3. 该场景的实现**不引入**账号 / 后端 / 遥测；新增对内核的改动保持在单域内（不新增 main 顶层目录）。
4. 若做 P4-4：3 个 Agent 并行派发、各自独立 worktree、结束后可并排对比并拣选。

#### 依赖关系

- 强依赖 P1–P3 全部完成，且**必须有真实用户数据**（没有用户，P4 无法开始，这是设计意图）
- P4-3 的候选 c 依赖"实时 token / 成本采集"这条前置能力先落地

#### 预估工作量

| 任务 | 人日 | 说明 |
|---|---|---|
| P4-1 | 2–3 | 聚类 + 文档维护 |
| P4-2 | 1 | 标准制定 |
| P4-3 | **8–20** | 范围差极大，**必须在选定场景后重估**；下界对应候选 a（配置注入），上界对应候选 b（审批流 + 批量操作） |
| P4-4 | 15–25（另计） | 三块各自都不小：worktree 隔离 6–10、N 路派发 4–6、对比视图 5–9 |
| **合计（P4-1~3）** | **11–24 人日** | 约 3–6 自然周；P4-4 视决定另排 |

#### 主要风险与回退

| 风险 | 回退方式 |
|---|---|
| **场景选错**（这是全计划最可能失败的地方） | 用 P4-2 的四条标准过滤；第一个场景必须是最小可交付（不改内核）；P4-1 的数据没到位就不启动 P4-3 |
| 上游（Claude Code / Codex 等）自己做统一工作台，本产品被吞掉 | 不是加速造平台来对抗，而是把"本地留痕 + 跨 Agent 审阅"做深、保持可被替代的成本低。**这是接受的风险，不设回退** |
| P4 拖太久，v0.2 之后没有进展 | P4 的产出是文档与访谈，本身也是有效交付；不要用"必须做完一个场景"来卡发布节奏 |

---

## 3. 架构取舍

### 3.1 现在修 vs 现在推迟（总览）

| 结构问题 | 决定 | 理由 |
|---|---|---|
| `packages/adapters` / `packages/ui` 空壳 | **现在删** | 它们不是"待填的架构"，而是在持续误导文档与新人 |
| `apps/desktop/src/main` 44 个文件 / 305,752 字节 | **不整体拆，只做边界固化 + 一个受控抽取** | 纯重构不产生用户价值；当前只有 1–2 个开发者 |
| 扩展新 Agent 成本线性增长 | **现在改成"两档固定成本"** | 这是产品被上游吞掉的主要技术原因 |
| sandbox 与权限模型 | **现在收敛** | 分发一旦开始就很难收回，成本随分发规模上升 |
| 多平台抽象层 | 推迟 | `docs/PLAN.md` 决策 #2 是刻意的 |
| renderer 组件下沉到 `packages/ui` | 推迟 | 无第二消费者 |
| CLI 会话跨进程恢复 | 推迟（N10） | 架构级成本，收益不确定 |
| M5 并行编排 | 推迟到 P4 之后 | 不解决"装不上/用不了" |

### 3.2 `packages/adapters` 与 `packages/ui`：建议删除，而不是填充

【现状】
- `packages/adapters/src/index.ts` 共 15 行，只有 1 个 `AgentAdapter` interface 和 1 个版本常量。
- `packages/ui/src/index.ts` 共 6 行，只有一个 `cn()`（clsx 封装）。
- `packages/ui` **不在任何 tsconfig 里**（`apps/desktop/tsconfig.node.json:9-18` 的 include 列表没有它）——根 `package.json` 的 `typecheck: pnpm -r --if-present typecheck` 也覆盖不到它。
- 13 个 UI 组件全在 `apps/desktop/src/renderer/src/components/`。
- 而 `docs/PLAN.md:69,71` 声称这两个包分别是"每个 Agent 一个目录"和"共享组件（Transcript / Diff / TerminalTab）"。

**【建议】删除这两个包**，理由三条：

1. **它们已经在制造误导。** PLAN.md 的分层图是下一个开发者读到的第一份架构说明，而它指向两个空壳。
2. **填充它们现在没有收益。** `packages/adapters` 若按原计划做成"每 Agent 一个目录"，等于把 `packages/parsers` 的内容复制一份；`packages/ui` 若现在下沉组件，只增加构建配置成本、不产生复用。
3. **删除是零风险的。** 二者没有实现、没有消费者、没有测试。

具体做法：
- 删 `packages/adapters/`、`packages/ui/` 两个 workspace 包；从 `apps/desktop/package.json` 的 devDependencies 移除 `@awp/adapters`、`@awp/ui`；`cn()` 迁到 renderer 内部（若将来要共享，迁进 `packages/core`）。
- 同步改 `docs/PLAN.md:69,71` 与 §3 分层图、`README.md`「目录」段。

工作量：**0.5–1 人日**。风险：极低（唯一风险是 grep 引用漏掉 → 用 `pnpm typecheck` + `pnpm build` 兜底）。

### 3.3 `apps/desktop/src/main/`：不整体拆，但立刻停止横向膨胀

【现状】main 目录 **44 个文件、305,752 字节**（本次统计），最大单文件 `window/embed.ts` 22.9KB、`main/ipc.ts` 20.1KB、`bridge/client.ts` 16.2KB、`pty/manager.ts` 15.6KB。渲染层只有 20 个文件。复杂度几乎全压在主进程。

**【建议】现在做三件低成本的事，把"拆"推迟：**

1. **禁止 main 横向膨胀**（写进 `CONTRIBUTING.md`）：新代码必须归入既有子目录（`changes/`、`sessions/`、`archive/`、`window/`、`db/`、`agents/`、`history/`、`pty/`、`bridge/`），新增顶层文件需在 PR 里说明理由。
2. **纯逻辑一律推到 `packages/core`**。已有先例：`packages/core/src/waiting.ts`（9.9KB）与 `packages/core/src/changes.ts` 都是从 main 抽出的可单测纯逻辑。规则：**能写成纯函数的就不写在 main**。这与 §3.2 的"删空壳"不矛盾——区别在于新包有真实内容。
3. **受控抽取一个域**（**建议排在 P2 之后**，不是现在）：`apps/desktop/src/main/changes/` 有 9 个文件、约 4.1 万字符，是最大且边界最清晰的域（Git 基线 / ChangeSet / 快照 / 归档汇入 / 工作区面板），可抽成 `packages/changes` 或并入 `packages/core/src/changes/`。

**什么时候才整体拆**：出现第二个消费者（CLI / VS Code 扩展 / headless 模式）或 main 文件数超过 80 时。**理由**：现在拆很可能拆成"看起来分层、边界仍在漂"的第二套结构，而重构的沟通成本会直接挤占 P0/P1。

工作量：规则 1+2 ≈ 0.5 人日；受控抽取 ≈ 4–6 人日。

### 3.4 扩展新 Agent 的成本：从线性改成"两档固定成本"

【现状】现在接入一个 Agent 要动三处：
1. `packages/registry/agents/<id>.json`（声明式 manifest，10 个文件）
2. `packages/parsers/src/<id>.ts`（文本 parser，8 个）
3. **若会话存 SQLite**：还要在 `apps/desktop/src/main/archive/sources.ts:16` 的 `SQLITE_PARSERS = new Set(['opencode','zcode'])` 里加一个 id，并写一个主进程特例（`archive/opencode.ts` 6.7KB、`archive/zcode.ts` 9.9KB）

即：**文本类 Agent = 1 个 json + 1 个 parser（可摊薄）；SQLite 类 Agent = 上面全部 + 1 份不可摊薄的主进程特例**。这就是 `docs/PUBLIC-READINESS-AUDIT.md` §4.4 第 2 条说的"扩展成本随 Agent 数量线性增长且不可摊薄"。

**【建议】三条改造：**

1. **把 SQLite 特例下沉为一种 parser 类型**。在 `packages/parsers` 定义 `SessionSource` 抽象（文本来源 + sqlite 来源），让 `sources.ts:16` 的硬编码集合消失，改为由 manifest 的 `discover[].parser` + parser 自身声明的来源类型驱动。工作量 3–5 人日。
2. **manifest 能力位驱动解析**。`docs/PLAN.md` 决策 #4 声明"分层适配器，能力位驱动"但未实现。做法：manifest 里写 parser 的配置（编码、压缩、时间字段、消息字段映射），让"简单格式"只写 JSON 不写 TS。
3. **接入清单 + 回归样本**。新 Agent 接入 = 一份 `docs/adapters/<id>.md` + 一份 `tests/fixtures/parsers/<id>/` 样本 + 一条 manifest。**目标：中位接入成本 ≤ 1.5 人日（文本类）/ ≤ 3 人日（SQLite 类）**——这是可观测的目标，不是承诺。
4. **上游漂移预警**：manifest 加 `formatVersion` + 解析成功/失败率的本地统计（P1-3 顺带产出）。上游改格式时能主动发现，而不是静默丢历史。

### 3.5 sandbox 与权限模型：建议的收敛机制

【现状】已有的正面资产（不要推翻，要复用）：
- `contextIsolation: true` / `nodeIntegration: false`（`apps/desktop/src/main/index.ts:47-48`）
- IPC 入参全部走 zod `safeParse`（`apps/desktop/src/main/ipc.ts:122`）
- Git 写操作只接受主进程派生的 repoId，主进程反查白名单（`apps/desktop/src/main/changes/repos.ts:21` `repoIdFor`、`:71` `resolveRepoPath`，未登记直接 `log.warn('拒绝未登记的仓库操作')` 并拒绝）
- 路径越界防护（`main/changes/worktree.ts:112,163` 的 `路径越界` 抛出）
- 原生能力只进子进程；bridge 管道 ACL 限当前用户
- 第三方 GUI 的 SQLite 只读打开，不碰凭据表

【现状】缺口：
- ~~`sandbox: false`（`index.ts:46`）——渲染进程未开 sandbox~~ → **已开启**（P1 第二轮实机验证通过，详见 `docs/SECURITY-MODEL.md` §7）
- preload 暴露 **71 个 invoke 方法**（`apps/desktop/src/preload/index.ts`；IPC 常量表 `packages/core/src/channels.ts` 共 84 条 = invoke 72 + 事件 12，其中 `archive:import-for-session` 定义了但未在 preload 暴露）
- 破坏性操作无二次确认：`git:commit`（`main/changes/worktree.ts:183` 直接 `git add -A` + commit）、`git:revert-file`、`changes:revert-file`、`changes:revert-hunk`、`sessions:stop`（强杀进程树）
- 快照回滚直接写回用户磁盘（`main/changes/snapshot.ts:176-177,279` 的 `writeFile`）

**【建议】的四层机制：**

| 层 | 机制 | 落点 |
|---|---|---|
| 1. 进程隔离 | `sandbox: true` | `apps/desktop/src/main/index.ts:46` |
| 2 | **能力分级**：`read`（列表/状态/搜索）/ `write`（建会话/写设置/生成 ChangeSet）/ `destructive`（回滚、写回磁盘、`git add -A`+commit、强杀进程树、删除会话） | 声明在 `packages/core/src/capabilities.ts`（纯声明，可单测）；执行在 `apps/desktop/src/main/permissions.ts`；闸门挂在 `main/ipc.ts:122` 的 zod 校验之后 |
| 3 | **路径白名单**：默认可写根 = 已登记工作区目录 + `%APPDATA%\AgentWorkPlatform`；任何写操作必须落在白名单根内，复用 `worktree.ts:112,163` 的越界检查思路；越界 → 拒绝 + 明确文案 | `apps/desktop/src/main/permissions.ts` |
| 4 | **危险操作二次确认**：渲染层弹确认（显示受影响文件数 / 行数），主进程执行前再校验上下文是否仍允许（如会话已结束则不再回滚）；批量操作只确认一次 | 渲染层新增确认面板 + `permissions.ts` |

**再给一个档位开关**：设置里提供"严格 / 平衡（默认）/ 宽松"三档，对应不同确认粒度。这不是装饰——目标用户是极客，他们会要求能关掉。

**为什么是现在**：P0 一旦把安装包发出去，"这个程序能改我硬盘上任何文件"就会成为最容易被提出的质疑。安全收敛的成本随分发规模上升，而分发一旦开始就很难收回。

### 3.6 推迟清单（现在明确不修）

| 项 | 何时再议 |
|---|---|
| 整体拆分 `apps/desktop/src/main` | 出现第二个消费者，或文件数 > 80 |
| renderer 组件下沉 `packages/ui` | 出现第二个前端应用 |
| 多平台抽象层 | 【建议】不设触发条件——Windows-only 是刻意决策，除非用户规模压倒性增长 |
| CLI 会话跨进程恢复 | 用户明确要求"重启后继续对话"时 |
| 无头 / headless 模式 | 出现 CI / 批处理需求时 |
| 通用编排画布 | **不做** |

---

## 4. 不收费带来的取舍

前提：不收费 ⇒ 不做账号 ⇒ 不做后端 ⇒ 大量通常靠服务端解决的问题必须改用本地方式解决。下表逐条给出方案、放弃的能力、承担的风险。

### 4.1 多用户数据隔离

- 【现状】不存在，且明确不支持。`SECURITY.md`「不在范围内」写明"需要已能物理登录本机……才能实施的问题（本项目不提供本机多用户隔离）"；单实例锁 `app.requestSingleInstanceLock()`（`apps/desktop/src/main/index.ts:73`）；数据全落登录用户的 `%APPDATA%`；本地文件无额外加密。
- **【建议】方案**：把"单 Windows 账户单实例"升格为**显式产品约束**——写进 README、`SECURITY.md`、应用内"关于"页，并给出升级路径说明（多用户请用不同 Windows 账户）。**不实现**本机多用户隔离。
- **放弃**：共享一台机器的多人使用、团队统一配置、"谁在什么时候改了什么"的审计。
- **风险**：家庭 / 办公共用机器会误用；同机其他账户可读数据。
- **【建议】低成本缓解**：P2-7 的"配置导出 / 导入"让用户在换机 / 换账户时能带走设置。

### 4.2 崩溃上报

- 【现状】零崩溃上报是刻意的隐私立场（`PRIVACY.md:3`），且代码里确实无任何网络调用（全仓 grep 零命中）。
- **【建议】方案**：**做"用户主动触发的一键诊断包导出"（P1-5），不建上报服务，不做自动上传**。诊断包在本地生成 zip，用户自行贴到 Issue。
- **放弃**：崩溃的聚合统计视图（"多少人崩了、崩在哪一步"）。只能用 issue 里的人工样本归纳。
- **风险**：低频崩溃可能长期不可见；止血速度取决于用户是否愿意贴包。
- **缓解**：诊断包直接生成"可粘贴到 Issue 正文"的格式化摘要（含版本、系统、Agent 版本、栈），把用户成本压到一次复制粘贴。

### 4.3 遥测

- **【建议】维持"零遥测"**。这是本产品对开发者的核心差异化承诺之一，公开市场的替代品多，差异化少。
- **唯一例外**：自动更新的版本检查（P0-5）会发起网络请求。对应义务：
  1. `PRIVACY.md` 与 `README.md` 显式写明"会向 GitHub 查询最新版本号"；
  2. 只请求版本元数据，**不含任何用户标识**（可用 GitHub Releases 的 `latest.yml`，不引入用户 ID）；
  3. 设置里提供开关；
  4. 首次运行时明确告知（与 P2-6 的首次告知合并到同一处）。
- **放弃**：使用行为的量化认知（哪条路径最多人走、哪一步流失）。
- **替代**：本地使用日志 + 抽样访谈 + Issue 里的定性反馈 + 诊断包里的"上次运行时间"（用于估算回访间隔）。
- **风险**：产品决策依据少，容易凭感觉做错事。

### 4.4 用户反馈怎么收

- **【建议】方案**：GitHub Issues（已有模板）+ Discussions + 诊断包入口。不建后端、不做 in-app 反馈收集（没有用户标识就没有存储位置）。
- **放弃**：免登录的一键反馈、反馈的自动聚合。
- **风险**：反馈门槛高 → 愿意贴 Issue 的通常是最不满或最热心的少数。
- **缓解**：应用内"关于"页一键复制版本信息 + Issue 直达链接；README 顶部放 Issues 入口。

### 4.5 其余取舍一览

| 问题 | 本地方式解决 | 放弃的能力 | 承担的风险 |
|---|---|---|---|
| 配置跨机器 | P2-7 本地 JSON 导出/导入 | 云同步、漫游 | 换机要手动导入 |
| 授权 / license | 什么都不做（MIT 已允许） | 按用量计费、防止商业使用 | 无法阻止二次分发（接受） |
| 成本可见性 | 从 PTY 输出解析实时用量（**【建议】**补这条，与收费无关，是开发者用户自己的需求） | 精确账单 | 当前实时侧看不到 token / 成本（`HistoryView.tsx:441,443-444` 只有归档侧有） |
| 版本分发 | GitHub Releases + Scoop/winget 清单 | 应用商店审核、小程序 | 触达面窄（接受，目标用户本就窄） |
| 团队协作 | 不做 | 共享会话、共享配置、集中审阅 | 团队场景无法服务（**这是最大的放弃**） |
| 后台任务 | 不做 | 离开本机也能跑的任务 | 只能前台使用 |

### 4.6 结构性代价（必须写在计划里）

**不收费 ⇒ 长期维护只能靠个人时间 ⇒ 所有阶段的工作量必须把"稳态维护成本"压到可承受的范围。**

【建议】把"每月维护工时 ≤ 2 人日"作为一条硬约束，并据此判断哪些功能**不该做**：
- 不做需要长期跟随上游 API 变化的功能（→ §3.4 的"声明式优先"）
- 不做需要长期维护的在线服务（→ §4 全部方案都是本地的）
- 不做需要持续运营的社区功能（→ 不建 Discord / 论坛，只用 GitHub 原生设施）

---

## 5. 与"面向公众发布"的合规关系

### 5.1 口径

这里的"面向公众发布"= **公开可获取**（GitHub Releases、公开仓库、包管理器清单），不涉及在线服务、不面向 C 端规模用户。以下判断按"纯本地 Windows 桌面程序 + 公开免费分发"这一形态做出。

**下面每一条都标注了把握程度。涉及境内主管部门口径的部分，标【需确认】——最终应向属地网信部门确认，本文不代替法律意见。**

### 5.2 大概率不适用的义务

| # | 事项 | 判断 | 依据 / 说明 |
|---|---|---|---|
| 1 | ICP / 网站备案 | 大概率不适用 | 备案针对"从事互联网信息服务"的网站 / APP。本产品无网站、无服务器、不提供互联网信息服务。**【需确认】**：若为分发自建一个官网下载页，需确认该页面性质是否触发备案要求 |
| 2 | APP 登记 / 备案 | 大概率不适用 | 适用对象是向境内公众提供互联网信息服务的 APP。**【需确认】**：若未来上应用商店，结论可能变化（当前非目标） |
| 3 | 生成式 AI 服务备案 / 安全评估 / 内容标识 | 大概率不适用 | 本产品**不提供**生成式 AI 服务、不代理模型请求。AI 能力完全来自用户本机自行安装的第三方 Agent。**【需确认】**：第三方 Agent 自身的合规由其提供方负责；产品侧已声明不代理不拦截（`PRIVACY.md`「第三方行为不在本说明范围内」）。**若未来做"代理用户调用模型"，结论立刻反转** |
| 4 | 等保测评 | 大概率不适用 | 面向有重要数据的网络运营者。本产品无网络运营者身份 |
| 5 | 软件著作权登记 | 非强制 | 【建议】仍登记：成本低、周期约 1–2 个月、用于版权证明与侵权维权。**【需确认】** 最新流程与周期 |
| 6 | 个人信息保护法 / 数据安全法下的主体义务 | 基本不触发 | 不收集、不上传个人信息。【现状】`PRIVACY.md` 已披露读取范围。但**本机数据处理**仍需"告知" → 见 §5.3 |

### 5.3 唯一需要额外动作的：首次运行的告知

【现状】P2-6 已在首次运行向导的「数据与隐私」和 设置 → 隐私 共用 `PrivacyNoticeBody`。归档读取默认开启，首次同意后当场导入，以后启动时自动读取。未表态时不扫描、监听或导入第三方会话及 WorkBuddy 快照，手动导入也受同一授权判断约束。拒绝后保持关闭，直到用户在设置里手动开启。

主进程把 `archive.enabled` 和 `archive.consent` 一起写入 SQLite。旧版 `awp.onboarding.v1` 里 `privacyDecided=true` 的明确选择在缺少主进程决定时迁移一次，旧开关为 0 时保留关闭。只有旧开关 1、没有向导选择的记录需补一次确认。跳过或点 ✕ 不构成授权。

读取清单来自 Agent manifest 的 `discover`，规范文案来自 `packages/core/src/privacy.ts` 的 `PRIVACY_COPY`。运行 `node scripts/update-privacy.mjs` 重新生成 `PRIVACY.md` 中的四节，`tests/privacy-notice.test.ts` 逐字校验。

### 5.4 如果未来要做在线能力，会触发什么（触发清单）

| 未来要做的 | 大概率触发 | 备注 |
|---|---|---|
| 账号 / 云同步 | 个人信息处理者义务：隐私政策、账号注销、数据可携带 | 与 N1 / N8 直接冲突 |
| 自动更新（仅版本检查） | 网络请求 → 隐私说明披露 + 开关 | 已在 P0-5 计划内 |
| 遥测 | 告知同意；去标识化行为数据可能触发数据出境评估 | 与 N9 冲突 |
| 订阅 / 支付 | 电子商务法 + 支付机构合规 | 与 N1 冲突 |
| 小程序 / 应用商店上架 | 平台规则 + 可能的标识与虚拟支付规范 | 与 N2 冲突 |
| 代理用户调用模型 / 做 Agent 编排 | 可能被认定为提供"生成式 AI 服务" → 备案 / 安全评估 / 内容标识 | 与 N3 / N6 冲突 |
| 团队共享 / 企业部署 | 企业级数据处理 + 可能需要等保 | 与 N8 冲突 |

**【建议】**：在仓库里新建 `docs/COMPLIANCE-NOTES.md` 记录以上判断与"需向属地网信部门确认"的标注点，避免每次讨论重新推导。本计划**不新建**该文件（本次只产出本计划文档）。

### 5.5 一条容易被忽略的义务线

【建议】把"本产品不做 AI 内容生成、不做分发"写进 README 与 `PRIVACY.md` 的显式声明——不只是"我们没有这个功能"，而是"我们**不**承担第三方 Agent 的内容责任"。当前 `PRIVACY.md` 已有类似表述，但建议升级为更明确的边界声明。

---

## 6. 度量指标

**原则**：不编造基准数字。凡当前没有历史记录的指标，一律标注【需建立基线】并写明测量方法。

### 6.1 当前已知基线（2026-12-13 实测，来自 `docs/PUBLIC-READINESS-AUDIT.md` §4.5）

| 指标 | 当前值 |
|---|---|
| 仓库可见性 | public，MIT |
| Star / Fork | **2 / 0** |
| Open issues | 4 |
| 仓库描述 / topics | **空 / 空** |
| 最后 push | 2026-12-05 |
| Release | v0.1.0（pre-release，2026-11-16 发布） |
| 安装包下载量 | **1** |
| 测试 | 51 pass / 0 fail（本次复跑一致） |
| 自动测试覆盖的模块 | 全部在纯逻辑层；6 个高风险模块零测试 |
| CI 步骤 | install → typecheck → build（**无 test**） |
| 未提交工作区改动 | 27 改 + 13 新增 |

> "安装包下载量 1"是最重要的一条：**公开分发目前没有跑通任何漏斗**，因此下表所有转化率指标都属于【需建立基线】。

### 6.2 通用指标（每阶段都要看）

| ID | 指标 | 测量方法 | 目标 |
|---|---|---|---|
| M1 | 发布流水线成功率 | 成功产出且 `pnpm verify:release` 全 PASS 的次数 / 触发次数 | 【需建立基线】→ 稳定后 ≥ 90% |
| M2 | CI 绿灯率与时长 | Actions 页 | 绿灯率【需建立基线】；时长不超现有 30 分钟 timeout |
| M3 | 安装成功率 | 干净 VM 矩阵通过数 / 矩阵总数（P2-3） | 4/4 |
| M4 | 崩溃率 | 每次会话启动 / 每千次会话 | 【需建立基线】（P1-5 诊断包 + 本地日志） |
| M5 | 首启完成首个任务的时长 | 首次启动 → 完成"拉起 Agent + 审阅一次 diff"的耗时 | 【需建立基线】（P2 内部测试脚本记录） |
| M6 | 7 日留存 | 以"7 天内再次启动应用"计 | 【需建立基线】；无遥测 → 用诊断包的"上次运行时间" + 抽样回访估算 |
| M7 | Issue 首响中位数 | GitHub Issues 时间戳 | 【需建立基线】（当前 4 个 open issue 无统计）→ ≤ 72h |
| M8 | Star / 下载量 / issue 数 | 公开可见 | 【需建立基线】→ 不设硬指标 |

### 6.3 阶段专属指标

| 阶段 | 指标 | 判定 |
|---|---|---|
| P0 | 安装包 Authenticode 状态 | `Valid` |
| P0 | `pnpm verify:release` | 全 PASS（含严格模式） |
| P0 | Release 资产完整性 | 安装包 + SHA256 + `latest.yml` 齐全 |
| P1 | sandbox 开启后的功能回归 | 0 项回归失败 |
| P1 | 破坏性通道确认覆盖率 | 100%（每个 `destructive` 通道都有确认记录） |
| P1 | 畸形输入崩溃数 | 0 |
| P1 | 高风险模块测试覆盖 | ≥ 4 个模块（`changes/service.ts`、`changes/git.ts`、`pty/manager.ts`、`bridge/client.ts`） |
| P2 | 安装矩阵通过率 | 4/4 |
| P2 | bridge 自愈成功率 | ≥ 95% |
| P2 | 迁移回滚演练 | 演练成功 |
| P3 | 首页到下载的点击数 | ≤ 3 |
| P3 | 来自非作者的完整 issue | ≥ 1，且 72h 内首响 |
| P3 | Scoop / winget 清单合入 | 是 |
| P4 | 场景信号条数 | ≥ 10 |
| P4 | 场景用户确认数 | ≥ 3 个独立用户 |
| P4 | 新场景对内核的侵入 | 不新增 main 顶层目录；不引入账号 / 后端 / 遥测 |

### 6.4 刻意不设的指标

- **不设"日活 / 月活"**——无遥测就造不出可信数据，编一个反而误导决策。
- **不设"用户满意度评分"**——样本量不足时噪声大于信号；改用 Issue 的定性反馈 + 抽样访谈。
- **不设"新增 Agent 数量"**——【建议】应设的是**接入成本**（人日）与**上游漂移导致的静默失败率**，前者见 §3.4，后者见 P1-3。

---

## 7. 一页纸排期视图

| 阶段 | 目标 | 关键产出 | 验收（摘要） | 周期（人日 / 自然周，单人） | 前置依赖 |
|---|---|---|---|---|---|
| **P0 发布基础设施** | 能装 | CI 跑测试；bridge 可在干净 runner 编译；release workflow；代码签名；自动更新；版本策略；文档订正 | 干净 VM 装上不弹"未知发布者"；`verify:release` 全 PASS；Release 含 SHA256 + `latest.yml` | **9–13 人日 / 2–3 周** | 无（外部审核并行等待） |
| **P1 安全与可信** | 敢装 | `sandbox: true`；三档能力模型 + 路径白名单 + 破坏性操作二次确认；parser 健壮性；回归样本集；一键诊断包；高风险模块测试 | 0 功能回归；`destructive` 100% 确认；畸形输入 0 崩溃；≥4 个高风险模块有测试 | **18–30 人日 / 4–6 周**（第三轮已收口 P1-3 / P1-4，P1-6 高风险模块补测试仍挂账） | P0-3（发布流水线） |
| **P2 零运维与首次体验** | 能用 | 首次运行向导 + Agent 安装指引；示例工作区 / 演示模式；安装矩阵回归；bridge 自动重连；迁移备份回滚；首次告知；配置导出导入 | 零外部文档走通首任务；4/4 环境矩阵通过；bridge 自愈 ≥95%；迁移回滚演练成功 | **11–17 人日 / 3–4 周** | P0（产物）；P1-1（sandbox 边界） |
| **P3 口碑与分发** | 有人用 | 仓库门面（描述 / topics / 首屏 / 截图）；Scoop + winget 清单；反馈通道；文档补齐；文档-实现对照常态化 | ≤3 击到下载；非作者 issue ≥1 且 72h 首响；清单合入 | **5–8 人日 / 1–2 周** | P0；P2 |
| **P4 从用户长场景** | 长出场景 | `docs/USE-CASES.md`；场景准入四标准；首个场景实现（a/b/c 待数据定） | ≥10 条场景记录；1 个场景获 ≥3 用户确认且已合入 | **11–24 人日 / 3–6 周** | P1–P3 全部完成 + 真实用户数据 |
| （P4-4 M5 并行编排） | — | N 路派发 + worktree 隔离 + 结果对比 | 3 Agent 并行、独立 worktree、可并排对比 | **15–25 人日 / 另排** | P4 决策 |
| **合计** | | | | **P0–P3：43–68 人日（≈ 2–3 人月）** | |

**关键路径**：P0 → P1 → P2 → P3 → P4。单人串行执行时，总自然周 ≈ 13–21 周（不含外部审核等待）。
若两人并行（一人做 P0/P2 的实机与内容、一人做 P1 的代码），自然周可压到 ≈ 9–13 周，**但人日总量不变**。

---

## 8. 工作量估算依据（统一说明，避免"拍脑袋"）

本计划所有区间来自四类依据：

1. **同仓库已有先例**。例：P1-2 的能力闸门按"先覆盖 6–8 个破坏性通道"试点估，依据是 `packages/core/src/ipc.ts:3-88` 的通道表与 `main/changes/repos.ts:71` 的既有反查实现。
2. **历史产出速率**。【现状】`docs/PROGRESS.md` 记录 M4.5（等待信号 + 统一历史）与 P1（审阅闭环 + 互斥）两轮共新增约 13 个源文件、测试从 44 → 51 个；主干提交节奏约每 1–2 周一轮。折算约 **每轮 3–6 人日**。
3. **规模量化**。例：P1-4 = 8 个 JSONL parser（`packages/parsers/src/index.ts`）× (1 份脱敏样本 + 1 条断言)，按每份 0.25–0.5 人日。实际落地扩到 10 类 Agent × 2 份样本，并多出基线文件与基线比对测试。
4. **外部流程时长单独计**。SignPath 审核 1–2 周、证书签发数个工作日、4 台测试环境准备——这些是日历时间，不计入人日。

**不确定性来源（会推高区间上界）**：
- 实机 GUI 验证（窗口嵌入 / DPI / 中文输入法）只能人工，且历史上是主要返工点（见 `docs/RELEASE-CHECKLIST.md` §1 的 9 项未勾验收项）；
- 上游 Agent 会话格式漂移不可控（第三轮已建样本集与基线，能发现「结果变了」，但**发现漂移后仍要人工判断该怎么兼容**）；
- 首次公开后的 issue 种类与数量不可预测；
- 本计划按单人执行，区间下界假设"无插队需求"。

**所有区间是人日，不是工期承诺**；日历时间另受外部审核与测试环境准备影响。

---

## 附录 A：证据索引（本文每条现状陈述的出处）

| 主题 | 出处 |
|---|---|
| 产品定位、无服务端/无账号/无遥测 | `README.md:10`；`docs/PLAN.md:1-13`；全仓 grep `fetch(\|axios\|WebSocket\|XMLHttpRequest` 零命中 |
| 三大问题与 76 处文件级证据 | `docs/PUBLIC-READINESS-AUDIT.md`（§6 排序、§4.6 工作区分叉） |
| 外部事实（退役 / 停服 / 并回） | `docs/MARKET-REPORT-FACT-CHECK.md` §1–§3（逐条一手链接核对） |
| 方向 A 证据被证伪 | `docs/MARKET-REPORT-FACT-CHECK.md`「最薄弱的一环」一节 |
| IPC 通道 84 条（invoke 72 + 事件 12） | `packages/core/src/channels.ts`（P1 第二轮重新统计；第一轮为 79 = invoke 67 + 事件 12，本轮新增 5 条 `security:*` 治理通道） |
| preload 暴露 71 个 invoke 方法 | `apps/desktop/src/preload/index.ts`；`archive:import-for-session` 未在 preload 暴露 |
| sandbox: false / contextIsolation / nodeIntegration | `apps/desktop/src/main/index.ts:46,47,48` |
| preload 无 Node API（sandbox 可行） | `apps/desktop/src/preload/index.ts:1,11,13,129`（只 import `contextBridge`/`ipcRenderer`） |
| IPC 入参 zod 校验 | `apps/desktop/src/main/ipc.ts:122` |
| Git 写操作 repoId 反查与拒绝 | `apps/desktop/src/main/changes/repos.ts:21,71-74` |
| 路径越界防护 | `apps/desktop/src/main/changes/worktree.ts:112,163` |
| `git add -A` + commit 无二次确认 | `apps/desktop/src/main/changes/worktree.ts:183` |
| 快照直接写回用户磁盘 | `apps/desktop/src/main/changes/snapshot.ts:176-177,279` |
| 单实例锁 | `apps/desktop/src/main/index.ts:73` |
| SQLite 特例硬编码 | `apps/desktop/src/main/archive/sources.ts:16` |
| 归档体积上限 | `packages/parsers/src/limits.ts`（第三轮统一：单文件 32 MiB / 单行 1 MiB / 20 万行 / 5 万事件 / 5 秒）；发现上限仍在 `apps/desktop/src/main/archive/sources.ts` |
| 10 类 Agent 的解析入口 / 10 个 manifest | `packages/parsers/src/index.ts`（8 个 JSONL parser）+ `packages/parsers/src/{opencode,zcode}.ts`（2 个 SQLite 行解析，第三轮从主进程搬入，与前 8 个共用同一套失败边界）；`packages/registry/agents/*.json`（10 个 manifest） |
| 空壳包 | `packages/adapters/src/index.ts`（15 行）、`packages/ui/src/index.ts`（6 行）；`packages/ui` 不在任何 tsconfig |
| main 规模 44 文件 / 305,752 字节 | 本次统计 `apps/desktop/src/main` |
| 零测试的高风险模块 | `docs/PUBLIC-READINESS-AUDIT.md` §4.2 |
| CI 不跑测试、bridge 不可复现 | `.github/workflows/ci.yml`（无 test step）、`scripts/build-bridge.mjs:22`、`CONTRIBUTING.md`「CI 说明」 |
| 未签名 + SHA256 + 放行说明 | `README.md:50,77`；`docs/TODO.md`「签名决策」`[~]`；`scripts/sign-release.mjs` |
| 签名三条路径与成本 | `docs/CODE-SIGNING.md`（SignPath / Certum / IV；含 SignPath 要求 CI 可验证构建） |
| 产物自检与严格模式开关 | `scripts/verify-release.mjs`（`AWP_REQUIRE_SIGNATURE=1`；`AWP_SIGNATURE_POLICY` 未设置时才生效） |
| 空状态零价值 / 无安装引导 | `apps/desktop/src/renderer/src/App.tsx:31-42`、`QuickDispatch.tsx:145`、`AgentDoctor.tsx`（只探测）、`AgentDoctor.tsx:97`（文案停留在 M3 前） |
| 隐私立场与"以后加联网要显式写出"承诺 | `PRIVACY.md:3`、「这份说明会不会变」 |
| 不提供本机多用户隔离 | `SECURITY.md`「不在范围内」 |
| 信任边界按"本机可信文件"设计 | `SECURITY.md`「信任边界」 |
| 实时侧看不到 token / 成本 | `renderer/components/HistoryView.tsx:441,443-444`；`packages/core/src/archive.ts:22` |
| 文档漂移 | `README.md:33`（v8）vs `docs/PROGRESS.md:20`（v10）；`docs/PLAN.md:69,71,152`；`AgentDoctor.tsx:97` |
| CLI 会话无法跨进程恢复 | `docs/PROGRESS.md` §5 |
| bridge 版本协商与自动重连（P2-4 已完成） | `native/agent-bridge/README.md`、`tests/bridge-protocol.test.ts`、`tests/bridge-embed.test.ts`、`scripts/smoke-bridge.mjs` |
| 安装矩阵未做 | `docs/RELEASE-CHECKLIST.md` §3（全未勾） |
| 适配笔记 10 篇 | `docs/adapters/`（claude-code / codex / copilot / dsh / gemini / opencode / pi / qoder / workbuddy / zcode） |

---

## 附录 B：与既有文档的衔接

| 既有文档 | 关系 |
|---|---|
| `docs/ROADMAP.md`（M0–M6） | 保留。它记录"做过什么 / 还想做什么"；本文的 P0–P4 是"接下来按什么顺序做"。M5 并行编排对应本文 P4-4（推迟）；M6 打磨扩展中的"自动更新""MCP 配置共享""托盘通知"分别对应 P0-5、P4-3(a)、P0-3 |
| `docs/PLAN.md` | 保留，但需按 §3.2 / §3.3 订正分层图与红线落地表（`docs/PLAN.md:69,71,152`） |
| `docs/PROGRESS.md` | 保留作为交接记录；每次阶段收尾追加一节，格式沿用现有 |
| `docs/TODO.md` | 保留；P0–P3 的任务完成后在原条目上打勾（沿用 `[ ]/[~]/[x]` 规则） |
| `docs/RELEASE-CHECKLIST.md` | P0–P2 直接复用；建议在 §0 后补一节"自动化检查"对应 P0-1 |
| `docs/PUBLIC-READINESS-AUDIT.md` | 本计划的事实底稿；§6 的三大问题分别由 P0（问题①）、P1（问题②）、P2+P3（问题③）承接 |
| `docs/MARKET-REPORT-FACT-CHECK.md` | 本计划的方向依据；§5 的"最薄弱的一环"直接支撑 §1.2 的 N3 |

---

## 附录 C：变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-13 | 初版。基于 `docs/PUBLIC-READINESS-AUDIT.md`（2026-12-13）与 `docs/MARKET-REPORT-FACT-CHECK.md`（2026-12-13）撰写；现状陈述均经本次独立复核（git 状态、IPC 通道数、preload API、main 目录规模、关键行号）。未修改任何产品代码 |
