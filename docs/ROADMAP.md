# Roadmap

每个里程碑都以"可日用"为验收标准，不做半成品堆叠。

## M0 — 骨架 ✅ 已完成

**做**
- pnpm workspace、TypeScript 严格模式
- electron-vite（main / preload / renderer 三入口）
- 类型化 IPC：zod schema + `ipcMain.handle` 封装 + preload 白名单暴露
- SQLite（better-sqlite3）+ 迁移脚本
- 结构化日志（文件 + 控制台）

**验收**：`pnpm dev` 起窗口，渲染进程能通过 IPC 调通一个 `app.ping` 并返回版本号；
数据库文件在 `%APPDATA%\<app>\data.db` 正确创建。

> 实际验证：Electron 45.3.1 / Node 24.22.2，数据目录 `%APPDATA%\AgentWorkPlatform\data`，
> 迁移 v1 应用成功。

---

## M1 — CLI Agent 跑起来 ✅ 已完成

**已做**
1. ✅ 声明式注册表 `packages/registry/agents/*.json` + zod 校验
2. ✅ Agent 探测：PATH、`%APPDATA%\npm`、appDataDirs、显式路径
3. ✅ Agent 体检面板：路径 / 版本 / 能力 / 可用性
4. ✅ 通用 PTY 适配器：node-pty + ConPTY
5. ✅ 多标签 xterm.js（fit addon；默认 DOM 渲染，WebGL 因字形错位改为可选）
6. ✅ 进程树强杀（`taskkill /T /F`）
7. ✅ 终端输出 append-only 落盘 + 重启回放（原始流最近 4 MB；纯文本快照兜底）
8. ✅ 工作区 / 会话两级左栏
9. ✅ 终端外观：内置 JetBrains Mono / Cascadia Code 可变字体，字号 / 行高 / 字重 /
   光标可调，Ctrl + 滚轮与 Ctrl + = / - / 0 缩放
10. ✅ 回放策略：运行中且终端几何一致才重放原始字节流；否则回放纯文本快照，
    避免 TUI 的绝对光标定位序列在尺寸变化后错位叠字

11. ✅ Ctrl+K 快速派发：工作区 + Agent + 可选 prompt，进程拉起后自动写入首条输入；
    重复 `start` 不会重复派发
12. ✅ 状态语义拆分：`endedAt` 表示进程退出，`settledAt` 表示副作用收尾完成；
    收尾由独立流程执行，UI 会显示「待收尾」
13. ✅ 进程树兜底：停止前快照整棵进程树，`taskkill /T /F` 后二轮补杀已脱离原树的孙进程。
    真正的 Job Object 留给 M3 的 `agent-bridge.exe`（子进程持句柄，避免 PID 复用窗口）
14. ✅ 「写命令必须幂等」已写入工程红线（见 `PLAN.md`），`start` 以进程是否真实拉起作为
    `initialInput` 的发送条件

**验收结果**：`pi` / `codex` / `opencode` 均探测成功（1.0.0 / 0.147.0 / v2.2.7）；
会话启动后状态 running，终端输出 6 KB 真实 TUI 内容；停止后进程 PID 消失、状态 killed；
重启后重新拉起并继续追加回放。Ctrl+K 可一次完成「建会话 → 拉进程 → 发 prompt」。

**不做**：格式解析、Diff、缩略图、并行编排

---

## M2 — 统一历史归档 ✅ 已完成

**已做**
1. ✅ 格式嗅探器：按文件首行 key 指纹识别 pi / dsh / codex / workbuddy / qoder；
   未知格式会回落到 `sniffParser` 自动打分
2. ✅ Normalizer：
   - pi：`type=session` + `type=message`（thinking / text / toolCall / toolResult）
   - dsh：多帧 zstd 解压 → v4 斜杠事件；过滤 runtime-context / skill-catalog 等内部注入
   - codex：rollout `event_msg` + `response_item`；token_count 取累计值
   - workbuddy：`projects/**/*.jsonl`，从 system-reminder 里提取 `<user_query>`
   - qoder：`.qoder-cn/projects/**/*.jsonl`（Claude Code 式 user / assistant / tool_use）
   - opencode：只读 `~/.local/share/opencode/opencode.db`（session_v2 + session_message），
     不读凭据表；SDK 实时事件流按需再接
   - zcode：只读 `~/.zcode/cli/db/db.sqlite`（session + message + part），过滤 synthetic /
     transcript 隐藏消息，token 取 `model_usage`
3. ✅ 批量导入 + `fs.watch` 递归增量监听（1.8s 防抖）；按 mtime + size 跳过未变化文件；
   `PARSER_VERSION` 变化时强制重建
4. ✅ Transcript 视图：消息 / 推理 / 工具调用 / 工具结果 / 文件改动分块渲染；
   搜索命中可跳到对应事件并高亮
5. ✅ SQLite FTS5（trigram tokenizer）全文检索；短查询自动回落 LIKE；
   支持按 Agent 过滤
6. ✅ token 归一（输入 / 输出）与按 Agent 统计；pi 成本可直接汇总
7. ✅ 会话变更按 workspace / session 定向推送：`evt:sessions:changed` 携带
   `sessionId` / `workspaceId` / `removedId`，渲染层单条替换，不再全量刷新
8. ✅ 保留窗口：归档 365 天 / 单会话 2 万条事件；终端 raw 与文本快照默认 90 天，
   每 6 小时清理一次
9. ✅ 适配器边界：文件解析在 `packages/parsers`，OpenCode SQLite 适配器隔离在
   `archive/opencode.ts`，历史 UI 只认统一 `EventType`
10. ✅ 数据库维护：启动 `PRAGMA optimize`，退出 `wal_checkpoint(TRUNCATE)`
11. ✅ 归档索引维护：FTS5 的段合并与 `PRAGMA optimize` 不是一回事（后者只做 ANALYZE），
    增量导入 + 全量重导入会让索引越来越松散。维护任务每 6 小时检查「库体积 / 索引正文体积」比值，
    超阈值就重建索引 + `VACUUM`。实测 5.3 万事件从 1382.8 MB 收敛到 210.4 MB
12. ✅ 迁移事务化：每个迁移包在事务里；遗留库「列已加但版本号没跟上」会被守卫识别并自愈

**后续（非 M2 验收范围）**
- ⬜ OpenCode SDK 实时事件流（历史已由 SQLite 覆盖）
- ✅ WorkBuddy `modify_backup` / `changes-detail` → ChangeSet（已在 M4 完成，47 个只读 ChangeSet）
- ⬜ qoder `%APPDATA%\Qoder` 下的 leveldb 会话（若确实存在再补）

**验收结果**：本机接入 10 类 Agent（pi / dsh / codex / workbuddy / qoder / opencode / zcode /
claude-code / gemini / copilot）。上一轮全量导入为 244 个会话、约 4.2 万条事件（7 类），
关键词可跨 Agent 检索，点击结果能定位到会话内对应事件。
数据库当前为 **v8**（events + FTS5 + workspace origin + GUI 会话 pid/hwnd + ChangeSet；
trigram 索引只索引每条事件前 1024 字符，真实库 843 MB → 171.9 MB，搜索仍可命中）。

> 2026-12 追加的三个 CLI（Claude Code 2.1.334 / Gemini CLI 0.72.0 / Copilot CLI 1.0.118）
> 解析器已用本机真实会话文件验证：Claude Code 35 条事件、Gemini 3 条、Copilot 6 条，
> 各自拿到 cwd、标题、模型与 token 用量；库内数据待下次启动全量导入后复查。
> 详见 [适配笔记](adapters/claude-code.md)。

---

## M3 — GUI Agent 纳入 🟡 L1/L2 完成，L3 实验中

**技术栈**：✅ 已确定 **Rust**（`windows` crate + MSVC，release 产物约 330 KB，无运行时依赖）。
本机已安装 Rust 1.100 stable；VS2019 C++ 工具链可用。

**已完成**
1. ✅ `native/agent-bridge` Rust 工程与命名管道 JSON-RPC（NDJSON，按行分帧）
2. ✅ Job Object：`proc.launch` 以 `CREATE_SUSPENDED` 启动 → `AssignProcessToJobObject`
   → `ResumeThread`；`job.attach` 可把 node-pty 已拉起的进程挂进 Job；`proc.killTree`
   用 `TerminateJobObject` 一次收掉整棵树
3. ✅ `proc.state`（存活 / 退出码 / 内存 / CPU）与 `proc.wait`
4. ✅ 窗口能力：`window.find` / `window.list` / `window.focus`
   （枚举可见顶层窗口，过滤 Progman / WorkerW / 任务栏）
5. ✅ DWM 缩略图：`thumb.bind` / `thumb.update` / `thumb.unbind`。
   目标窗口需由 bridge 自己拥有，因此创建 **顶层浮层窗口**（`WS_POPUP` + tool window +
   鼠标穿透），把目标窗口缩略图投到浮层；坐标从 parent 客户区换算到屏幕坐标
6. ✅ Electron 侧 `bridge/client.ts`：按需拉起 bridge、连接管道、超时与崩溃降级
7. ✅ CLI 会话自动挂 Job Object：启动后 `job.attach`，停止/退出时优先走
   `proc.killTree`，900ms 内不可用再回退 `taskkill` + 进程树快照
8. ✅ 父进程监护：Electron 崩溃 / 被强杀时 bridge 通过 `WaitForSingleObject` 感知，
   自行退出并关闭 Job Object，避免孤儿进程继续持有 Agent 进程树

9. ✅ L1 会话模型：`control: window` 会话创建 / 启动 / 窗口绑定 / 状态上报；
   DB 增加 `pid` / `hwnd` / `window_title`
10. ✅ 已运行实例接管：启动前用 `window.findByExe` 找同程序窗口，接管已有
    WorkBuddy / Qoder，不重复拉起；接管会话停止时只解除监护，不杀用户进程
11. ✅ GUI 会话 UI：窗口卡片、PID / HWND / 窗口标题、聚焦、停止 / 启动
12. ✅ 窗口查找按 Job Object 进程集合进行，兼容 launcher → 真实窗口进程的层级
13. ✅ L2 缩略图：`WindowPane` 预览区域绑定 DWM 缩略图；
    `thumb.update` 支持 `visible`，失焦 / 最小化隐藏、恢复时重新显示
14. ✅ 浮层跟随：`BrowserWindow` 的 `move` / `resize` + 60ms bounds 轮询，
    parent 移动或缩放时自动重算屏幕坐标
15. ✅ 坐标换算：用 `window.clientSize`（HWND 客户区物理尺寸）/ renderer viewport
    CSS 尺寸求真实缩放比，不直接依赖 `devicePixelRatio`
16. ✅ 浮层层级：创建时把 Electron 窗口设为 owner（`WS_POPUP` 的 hwndParent），
    owned window 始终位于 Electron 之上；并做 60ms 内并发 bind 去重
17. ✅ 鼠标穿透：`WM_NCHITTEST` 返回 `HTTRANSPARENT`，不抢焦点、不拦截点击
18. ✅ L3 实验窗口嵌入（POC）：`window.embed` / `embedSetBounds` /
    `embedSetVisible` / `window.detach`，保存并恢复原 parent / style / rect；
    `WindowPane` 增加「嵌入窗口 ↔ 缩略图模式」开关，嵌入失败自动回退缩略图
19. ✅ 嵌入模式鼠标点击可作用于原应用；切回缩略图 / 停止会话时还原原窗口
20. ✅ 嵌入期间冻结窗口轮询，避免反复 detach / embed；嵌入与 resize 后强制重绘
21. ✅ 安装路径探测：注册表 `App Paths` + 卸载项 + 开始菜单快捷方式（Launcher 回退），
    索引缓存 7 天；manifest 移除本机盘符硬编码
22. ✅ L3 自愈：`window.embed` 返回原始 parent / style / rect，bridge 崩溃重启后
    `window.restoreEmbed` 还原并重新嵌入；2s 心跳检测窗口重建并按 pid 重新嵌入
23. ✅ 活动面板：运行中会话卡片（状态 / PID / HWND / 窗口标题）+ 文件 / 进程 / 窗口 /
    会话合并时间线，支持筛选与跳转；工作区文件变化在会话运行期间实时采集
24. ✅ 重启接管：启动时按 pid / hwnd 校验并重新接管仍在运行的 GUI 会话
    （CLI 会话受 node-pty 句柄限制仍标记结束）
25. ✅ 缩略图支持仅客户区（`DWM_TNP_SOURCECLIENTAREAONLY`，`AWP_THUMB_CLIENT_AREA=1`）；
    默认整窗，避免 Chromium 窗口黑屏
26. ✅ 嵌入能力保持对所有 GUI Agent 开放；带 `WS_EX_NOREDIRECTIONBITMAP` 的窗口
    （Qoder 0.5.7）自动改用浮层嵌入；Qoder 启动时关闭 Chromium 原生遮挡检测
    （`CalculateNativeWinOcclusion` / 后台遮挡降级），bridge 启用 Per-Monitor V2
    DPI awareness；主窗口聚焦时浮层置顶、其它应用前台时取消
27. ✅ 黑屏最终根因（2026-11-16）：工作台自身也是 DirectComposition 窗口，DComp
    表面盖住了嵌入窗口。主进程与 Qoder 均加 `--disable-direct-composition`，
    按窗口真实 `exstyle` 选择子窗口 / 浮层嵌入；`window.info` 带出真实 `pid`，
    launcher 转发场景也能按 pid 恢复窗口
28. ✅ 「重启应用」按钮：强制结束旧参数进程并按 Agent 声明参数重启；接管旧实例时
    通过 `evt:embed:hint` 提示用户
29. ✅ 切换会话 / 视图不再 detach：嵌入绑定区分 `active` 与 `visible`，切走只隐藏、
    切回直接复用；历史 / 活动 / 审阅视图保持面板挂载，用 CSS 隐藏
30. ✅ 键盘焦点修复：跨进程 `SetParent` 子窗口点击后用 `AttachThreadInput` 绑定线程
    输入队列，bridge 60ms 监听鼠标并 `SetFocus(target)`；切走时焦点交回工作台

**剩余**
- ⬜ L3 输入完整性验证：键盘已修复，剩余输入法、快捷键、拖拽、无障碍
- ⬜ L3 模态框 / 下拉菜单的跟踪与处理
- ⬜ 缩略图模式下 Qoder / WorkBuddy 实机回归、嵌入模式性能与 DPI 变化回归
- ⬜ bridge 协议版本协商、重启后自动重连（当前为进程级生命周期）

**验收**：活动面板同时显示 3 个 CLI 会话与 3 个 GUI 应用；点击 GUI 卡片能聚焦其窗口；
缩略图跟随窗口内容刷新；关闭 GUI 应用后无残留进程。

---

## M4 — 统一 Diff 审阅 🟡 核心完成

**已做**
1. ✅ ChangeSet 快照：`git stash create` 生成不改工作区的基线并挂到
   `refs/awp/sessions/<sessionId>`；同时记录启动时已有的 untracked 文件
2. ✅ 非 git 工作区兜底：文件 size + mtime 快照，能发现新增 / 修改 / 删除
3. ✅ 接入 Git 工作区：会话结束自动生成 ChangeSet；手动「重新计算」刷新
4. ✅ 统一 diff 解析：修改 / 新增 / 删除 / 重命名；untracked 生成 new-file patch
5. ✅ 文件级接受 / 回滚：新增删除、删除 checkout、修改反向 patch
6. ✅ hunk 级接受 / 回滚：单 hunk `git apply -R --recount`
7. ✅ 审阅队列 UI：按最后活动时间稳定排序，按待审阅 / 已接受 / 已回滚筛选
8. ✅ WorkBuddy `changes-index` / `changes-detail` → 只读 ChangeSet（hunks 转 patch）
9. ✅ Diff 审阅双标签页：**Git**（工作区状态 / 目录树 / diff / 撤销 / 提交）与
   **本轮文件**（会话基线改动 / 写入·编辑·删除标签 / 计数筛选）
10. ✅ 工作区状态与提交：`git:status` / `git:diff` / `git:commit` / `git:revert-file`
11. ✅ Git 写操作只接受主进程派生的仓库 id（`git:repos`），渲染层无法指定任意磁盘路径；
    `diffForFile` 补上了与 `revertWorktreeFile` 一致的目录包含检查

**后续**
- ⬜ 真正的逐轮切分：在用户输入 / Agent turn 边界捕获基线（当前「本轮」= 会话基线）
- ⬜ 非 Git 内容快照与回滚（当前只有文件列表）
- ⬜ 归档会话 `file_edit` 汇入审阅队列
- 🟡 隐藏 ref / ChangeSet 的保留与回收策略：孤儿回收已实现，按时间 / 数量回收待补
- ⬜ 运行中自动刷新 ChangeSet

**验收**：一个会话产生的改动能在审阅队列里逐 hunk 接受或回滚，操作后 git 状态与预期一致。
已验证文件级与多 hunk 局部回滚均通过。

---

## M5 — 并行编排

**做**
1. 任务派发：同一 prompt 给 N 个 Agent
2. git worktree 自动创建 / 回收（含异常残留清理）
3. 结果对比视图（耗时 / token / 成本 / diff 大小 / 测试结果）
4. 失败重试与中断

**验收**：一个任务并行派给 3 个 Agent，各自独立 worktree，结束后可并排对比并拣选结果。

---

## M6 — 打磨与扩展

- 接入向导 UI 化（嗅探结果 → 字段映射 → 保存注册表）
- MCP 配置共享、AGENTS.md 统一注入
- 每 Agent 环境变量 / 模型档案
- 托盘、通知、开机自启、自动更新
- Aider / Cline 接入

---

## 依赖与环境

- Node 24.16 / pnpm 11.24 / git 2.47（已就绪）
- Electron 版本需与 node-pty、better-sqlite3 的 prebuild 对齐，安装后立即验证一次 rebuild
- `agent-bridge` 需要原生工具链，M3 开始前解决
