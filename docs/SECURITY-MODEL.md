# 安全模型（P1 第三轮：解析失败边界与回归样本集）

> 本文在第一轮（P1 第一轮：模型与基础设施）之上续写。
>
> 第一轮只把模型、分类、校验和测试做成可单测的纯逻辑，运行时行为一个字都没改。
> **本轮把闸门接进了主进程，但默认只记录不拦截**：所有判定结果写进本地审计日志，
> 不阻断任何现有操作。理由很直接——直接接管全部通道最容易出的就是功能回归，
> 先用真实使用数据看哪些操作被误判，再决定开拦截。
>
> 拦截与二次确认的逻辑是**完整实现**的，只是开关默认关着：下一轮可以直接打开，不用重写。

## 0. 本轮交付与边界

| 交付物 | 落点 | 说明 |
|---|---|---|
| 闸门接入 | §5 | 挂在 `apps/desktop/src/main/ipc.ts` 的 `handle()` / `handleVoid()` 两个包装函数上 |
| 审计留痕 | §6 | 本地 JSONL 日志，按天分片 + 轮转上限；一键导出诊断包 |
| sandbox 实机结论 | §7 | **已开启** `sandbox: true`；查证中发现并修掉了一个会让应用直接变白的破坏点 |
| 破坏性二次确认 | §8 | 渲染层弹框 + 主进程强制校验挑战令牌；默认关闭 |
| 越界检查收敛 | §9 | `main/changes/{service,worktree}.ts` 改用 `packages/core/src/paths.ts` |
| 开关与设置 | §5.3 | 设置页「安全」区 + 三个环境变量；默认值写在 core 里 |
| 解析失败边界 | §11 | 10 类 Agent 统一入口；文件级失败不致命，错误可定位到 Agent / 文件 / 行 |
| 回归样本集 | §11.6 | 20 份脱敏样本 + 1 个基线文件；基线只能显式更新 |
| 单测 | §10 | 新增 27 条（115 → 142，全绿） |

**本轮明确没做**：不开沙箱之外的额外内核隔离、不做 Agent 进程自身的权限收敛
（见 §12，那是产品固有边界）、不碰 `archive:import-for-session` 死通道
（见 §13）、不删任何测试、不放宽任何断言。

## 1. 三档能力模型

档位描述的是「这条通道**能做什么**」，不是「要不要弹确认」。

| 档位 | 语义 | 判据 |
|---|---|---|
| `read` | 只读取状态 | 无副作用：不改磁盘、不改数据库、不动进程、不写外部程序 |
| `write` | 改变应用自身状态，或在工作区里产生增量内容 | 副作用局部且可恢复：写设置、写会话记录、写终端输入、写审阅状态。**不覆盖既有文件、不终止进程、不拉起外部程序** |
| `destructive` | 可能造成不可逆后果，或把本机控制权交给外部程序 | 满足下面任意一条 |

### 1.1 destructive 的六条判定标准

1. **删除或覆盖工作区内的文件**（含把基线内容写回磁盘、删掉会话期间新增的文件）；
2. **终止进程 / 进程树**；
3. **git 写操作**（commit / revert / reset / checkout 等）；
4. **向任意路径写文件**（含工作区之外的路径）；
5. **读取工作区之外的路径**（尤其是别的 App 的私有数据目录）；
6. **启动或嵌入第三方进程 / 窗口**（等于交出本机执行权）。

### 1.2 本轮调整的四条通道（产品决定）

| 通道 | 第一轮 | 本轮 | 理由 |
|---|---|---|---|
| `sessions:start` | destructive | **write** | 用户显式点击启动，视为明确意图 |
| `sessions:restart` | destructive | **write** | 用户显式点击重启，视为明确意图 |
| `sessions:relaunch` | destructive | **write** | 用户显式点击「重启应用」，视为明确意图 |
| `activity:clear` | destructive | **write** | 用户显式点击清空，视为明确意图 |

这四条放宽了 §1.1 第 6 条（启动第三方进程）的适用面——**这是产品决定，不是模型推导**，
所以在 `packages/core/src/capabilities.ts` 的登记理由里逐条写明了。
改动集中在登记表这一处，后续要改回去也是改这一处。

影响：destructive 通道从 17 条降到 13 条；`sessions:start` 这类高频路径不会再触发确认弹窗。

## 2. 通道能力登记表

### 2.1 单一数据源

数据源只有一个：`packages/core/src/capabilities.ts`（`CAPABILITY_REGISTRY`）。

| 位置 | 角色 |
|---|---|
| `packages/core/src/channels.ts` | 通道名常量（**零依赖**，preload 专用，见 §7） |
| `packages/core/src/capabilities.ts` | 通道 → 等级 + 理由 + 路径参数声明 |
| `packages/core/src/operations.ts` | 判定器：读登记表 + 做参数级检查 |
| `packages/core/src/gate.ts` | 闸门开关语义、判定结论、确认协议（纯函数） |
| `packages/core/src/paths.ts` | 路径校验库 |
| `apps/desktop/src/main/gate.ts` | main 侧闸门：读设置、判定、留痕、发挑战 |
| `apps/desktop/src/main/permissions.ts` | main 侧适配层：把登记表接到本机事实上 |

### 2.2 通道数（已订正）

**84 条 = invoke 72 + 事件 12**（第一轮是 79 = invoke 67 + 事件 12，
本轮新增 5 条 `security:*` 治理通道）。preload 暴露其中 **71 条 invoke**，
唯一没暴露的是已知死通道 `archive:import-for-session`（见 §13）。

| 档位 | 数量 | 占比 |
|---|---|---|
| `read` | 40 | 47.6% |
| `write` | 31 | 36.9% |
| `destructive` | 13 | 15.5% |
| **合计** | **84** | 100% |

**destructive（13 条）**：`workspaces:remove`、`sessions:stop`、`sessions:remove`、
`sessions:embed-start`、`archive:import`、`archive:remove`、`archive:import-for-session`、
`changes:accept-file`、`changes:revert-file`、`changes:accept-hunk`、`changes:revert-hunk`、
`git:commit`、`git:revert-file`

**write（31 条）**：`app:check-update`、`agents:refresh`、`workspaces:create`、`workspaces:pick`、
`sessions:create`、`sessions:start`、`sessions:restart`、`sessions:relaunch`、`sessions:rename`、
`sessions:thumb-bind`、`sessions:thumb-update`、`sessions:thumb-unbind`、`sessions:embed-update`、
`sessions:embed-detach`、`sessions:embed-visible`、`sessions:save-transcript`、`pty:write`、`pty:resize`、
`settings:set-terminal`、`settings:set-appearance`、`settings:set-launch-at-login`、
`settings:set-notifications`、`settings:set-auto-update`、`archive:link-session`、`archive:unlink-session`、
`activity:clear`、`changes:refresh`、`security:set-settings`、`security:export-diagnostics`、
`security:reveal-diagnostics`、`security:approve`

**read（40 条）**：`app:ping`、`app:info`、`agents:list`、`workspaces:list`、`workspaces:reveal`、
`sessions:list`、`sessions:get`、`sessions:focus-window`、`sessions:scrollback`、
`settings:get-*`（5 条）、`archive:status`、`archive:sessions`、`archive:events`、`archive:search`、
`archive:stats`、`history:list`、`history:events`、`activity:list`、`changes:list`、`changes:get`、
`git:repos`、`git:status`、`git:diff`、`security:get-settings`，以及 12 条 `evt:*` 事件。

### 2.3 本轮新增的 5 条治理通道

| 通道 | 档位 | 用途 |
|---|---|---|
| `security:get-settings` | read | 读取闸门开关（已合并环境变量覆盖） |
| `security:set-settings` | write | 修改闸门开关 |
| `security:export-diagnostics` | write | 在应用数据目录下生成本地诊断包 zip |
| `security:reveal-diagnostics` | write | 在文件管理器里定位诊断包（限诊断包目录内） |
| `security:approve` | write | 确认一次破坏性操作（主进程校验挑战令牌） |

## 3. 路径校验库

落点：`packages/core/src/paths.ts`。纯函数，不 import `node:path` / `node:fs` / `electron`。

### 3.1 API

```ts
canonicalPath(input, options)      // 归一化：路径、比较键、根、盘符/UNC、短名/数据流/设备名标记
pathKey(input, options)            // 规范键：同一路径的不同写法 → 同一个键
resolveRelativePath(root, rel)     // 相对路径按 win32 语义拼到根上并归一
checkPathInside(child, root, opts) // 结构化包含关系判定（ok + reason + message + 解析后路径）
isPathInside(child, root, opts)    // 布尔版
assertInsideRoot(child, root, opts)// 越界抛错，文案沿用既有的「路径越界」
```

### 3.2 覆盖的 Windows 陷阱

| 陷阱 | 判定行为 |
|---|---|
| 大小写不敏感 | 比较键一律小写，`C:\Work\Demo` ≡ `c:\work\demo` |
| `..` 逃逸 | 归一化时上跳，逃出根即判 `outside-root` |
| UNC 路径 | 同一 server+share 才算根内；换 share / 换服务器 / 与盘符混用 → `unc-mismatch` |
| junction / symlink 指向工作区外 | 注入 `realpath` 后按真实路径判定 → `link-escape`；没注入时不假装知道 |
| 盘符不同 | `different-volume` |
| 尾部分隔符 | 归一化时去掉（`C:\ws\` ≡ `C:\ws`） |
| 前缀陷阱 | `C:\ws-evil` 不算在 `C:\ws` 内 |
| 短路径 / 8.3 名 | 检出 `PROGRA~1` 这类名字；没有 `realpath` 时 **fail-closed** |
| 同一路径不同写法 | `\\?\C:\ws\b`、`C:/ws/b`、`C:\ws\.\b`、`C:\ws\a\..\b` → 同一个键 |
| NTFS 备用数据流 | `file.txt:stream` 直接拒绝 |
| Win32 保留设备名 | `NUL` / `CON` / `COM1` 直接拒绝 |
| 相对路径 / 盘符相对路径 | `src\a.ts`、`C:src\a.ts` 都不是绝对路径 → `not-absolute` |
| POSIX 语义 | 同一套代码在 posix 下 `/home/ws` 与 `/home/ws2` 也分得开 |

### 3.3 已知限制（Windows 上防不住 / 会误拒的情况）

1. **硬链接**：工作区里一个硬链接指向工作区外的同一个 inode。词法判定认为它在工作区内，
   实际写的是工作区外那个文件。要防住必须逐个查 hardlink 数量，代价与跨卷语义都不划算。
2. **TOCTOU**：检查通过之后、真正写入之前，目录被换成 junction。注入 `realpath` 能把窗口缩小，但消不掉。
3. **8.3 短名的判定是启发式的**：按「主名以 `~数字` 结尾」识别，可能把 `note~1.txt` 误判成短名——
   方向是误拒（安全），不是误放。
4. **SUBST / 驱动器映射**：`subst X: C:\ws` 之后 `X:` 与 `C:\` 其实是同一个目录，
   「不同盘符 → 越界」会误拒。
5. **UNC 与本地盘符不互认**：`\\localhost\c$\ws` 和 `C:\ws` 指向同一目录，但属于不同命名空间。
6. **卷影副本 / 挂载点 / ReFS 卷内目录**同 4、5，误拒。
7. **超过 260 字符的路径**：应用层按字符串判定，真实行为取决于系统长路径策略。
8. **保留设备名只覆盖常见集合**（CON/PRN/AUX/NUL/COM1-9/LPT1-9/CONIN$/CONOUT$）。

## 4. 危险操作判定器

落点：`packages/core/src/operations.ts`。纯函数、不依赖 Electron、不读数据库、不看全局状态。

```ts
export interface OperationVerdict {
  channel: string
  known: boolean
  baseCapability: CapabilityLevel
  capability: CapabilityLevel
  requiresConfirmation: boolean
  outsideRoots: boolean
  reasons: OperationReason[]
  paths: OperationPath[]
}

export function classifyOperation(channel, args, context = {}): OperationVerdict
```

判定规则：

1. **查登记表**拿基线档；查不到 → fail-closed，直接按 `destructive` 处理并给 `unknown-channel`。
2. **按通道声明的 `pathArgs`** 做参数级检查：`workspace-root`（建立根，不与既有根比）、
   `workspace-relative` / `repo-relative`（拼到对应根上再判定）、`absolute`（必须落在允许根内）。
3. 任何一条路径检查不是「在根内」，就把结果升到 `destructive`；
   找不到根、路径不是绝对路径、8.3 短名没解析长名——一律按「无法确认」升档，不放行。

## 5. 闸门接入方式

### 5.1 挂在哪一层

接入点是 `apps/desktop/src/main/ipc.ts` 的两个包装函数——`handle()` 与 `handleVoid()`。
**没有在 84 个 handler 里各写一遍**。

```ts
function handle<S extends z.ZodType>(channel, schema, handler): void {
  ipcMain.handle(channel, async (event, raw) => {
    const parsed = schema.safeParse(raw)
    if (!parsed.success) throw new Error(`参数校验失败 (${channel}): ${parsed.error.message}`)
    // 能力闸门：所有通道统一在这里过一次判定
    const guard = guardChannelCall(channel, parsed.data)
    if (guard.errorMessage) { log.warn('闸门拒绝调用', {...}); throw new Error(guard.errorMessage) }
    try { return await handler(parsed.data, event) } catch (error) { ... }
  })
}
```

判定顺序：**zod 参数校验 → 闸门判定 → 业务 handler**。
闸门拿到的永远是校验过的参数；参数不合法时不会产生审计记录（那不是一次「能力判定」）。

主进程侧的实现分布在：

| 文件 | 职责 |
|---|---|
| `apps/desktop/src/main/gate.ts` | 读开关、组装上下文、判定、写审计、签发/校验确认挑战 |
| `apps/desktop/src/main/audit.ts` | 审计日志的目录绑定（落在应用数据目录） |
| `apps/desktop/src/main/audit-store.ts` | 存储与轮转逻辑（不依赖 electron，可直接单测） |

### 5.2 判定结果怎么用

| 判定动作 | 含义 | 默认（observe）下 | enforce 打开后 |
|---|---|---|---|
| `allow` | 放行 | 放行 | 放行 |
| `block` | 主进程直接拒绝 | 放行（只记录） | 拒绝 |
| `require-confirmation` | 需要用户确认 | 放行（只记录） | 需要有效确认令牌 |

「拦截」的实现是完整的：`block` 会抛错并让 IPC 调用失败；
`require-confirmation` 会签发一个一次性挑战，没有令牌的一律拒绝（见 §8）。

### 5.3 开关语义与默认值

开关定义在 `packages/core/src/gate.ts`（单一数据源），持久化在应用设置表 `security.gate`。

| 开关 | 默认值 | 作用 | 环境变量 |
|---|---|---|---|
| `audit` | **开** | 每次能力判定都写审计日志 | `AWP_GATE_AUDIT=0\|1` |
| `enforce` | **关** | 路径越界 / 未登记通道的调用被主进程直接拒绝 | `AWP_GATE_ENFORCE=0\|1` |
| `requireConfirmation` | **关** | 破坏性档的调用必须带有效确认令牌 | `AWP_GATE_REQUIRE_CONFIRMATION=0\|1` |

优先级：**环境变量 > 持久化设置 > 默认值**。环境变量用于「临时强制开启一次」，
不污染用户保存的设置。

开关组合出的档位（写进审计日志的 `mode` 字段）：

| mode | audit | enforce | requireConfirmation |
|---|---|---|---|
| `observe` | 开 | 关 | 关（**默认**） |
| `enforce` | 开 | 开 | 关 |
| `confirm` | 开 | 关 | 开 |
| `enforce+confirm` | 开 | 开 | 开 |

设置页「安全」区可以直接调三个开关（`apps/desktop/src/renderer/src/components/SettingsPanel.tsx`），
并在同一区域一键导出诊断包。

## 6. 审计留痕

### 6.1 位置与格式

落在**既有的应用数据目录体系**下，不新造路径：

```
%APPDATA%/AgentWorkPlatform/data/logs/audit-YYYY-MM-DD.log
```

一行一条 JSON（JSONL），字段如下：

| 字段 | 含义 |
|---|---|
| `ts` | ISO 时间（UTC） |
| `channel` | 通道名 |
| `capability` | 综合判定后的等级 |
| `baseCapability` | 登记表里的基线等级 |
| `action` | `allow` / `block` / `require-confirmation` |
| `mode` | 当时的闸门档位（observe / enforce / confirm / enforce+confirm） |
| `reasons` | 原因码数组（如 `["capability-read","path-escape"]`） |
| `messages` | 面向人的说明 |
| `paths[]` | 涉及的路径：参数名、原始值、归一化后的绝对路径、**是否在根内**（`inside`）、判定用的根 |
| `outsideRoots` | 是否触及允许根之外的路径 |
| `confirmed` | 本次调用是否带着有效确认 |
| `switches` | 当时的三个开关状态 |

真实样例（实机跑出来的，未经改写）：

```json
{"ts":"2026-12-14T03:54:04.977Z","channel":"security:get-settings","capability":"read","baseCapability":"read","action":"allow","mode":"observe","reasons":["capability-read"],"messages":["读取能力闸门的开关状态"],"paths":[],"outsideRoots":false,"confirmed":false,"switches":{"audit":true,"enforce":false,"requireConfirmation":false}}
{"ts":"2026-12-14T03:54:06.743Z","channel":"git:diff","capability":"destructive","baseCapability":"read","action":"allow","mode":"observe","reasons":["capability-read","path-escape"],"messages":["读取单个文件的 diff；路径相对仓库根，必须落在仓库内","路径越界：D:\work\Windows\System32\config 不在 D:\work\code\AgentWorkPlatform 内"],"paths":[{"argument":"path","raw":"..\..\Windows\System32\config","resolved":"D:\work\Windows\System32\config","scope":"repo-relative","access":"read","inside":false,"root":"D:\work\code\AgentWorkPlatform"}],"outsideRoots":true,"confirmed":false,"switches":{"audit":true,"enforce":false,"requireConfirmation":false}}
{"ts":"2026-12-14T03:54:07.180Z","channel":"git:diff","capability":"destructive","baseCapability":"read","action":"block","mode":"enforce","reasons":["capability-read","path-escape"],"messages":["读取单个文件的 diff；路径相对仓库根，必须落在仓库内","路径越界：D:\work\Windows\System32\config 不在 D:\work\code\AgentWorkPlatform 内"],"paths":[{"argument":"path","raw":"..\..\Windows\System32\config","resolved":"D:\work\Windows\System32\config","scope":"repo-relative","access":"read","inside":false,"root":"D:\work\code\AgentWorkPlatform"}],"outsideRoots":true,"confirmed":false,"switches":{"audit":true,"enforce":true,"requireConfirmation":false}}
{"ts":"2026-12-14T03:54:07.232Z","channel":"sessions:stop","capability":"destructive","baseCapability":"destructive","action":"require-confirmation","mode":"enforce+confirm","reasons":["capability-destructive"],"messages":["强制结束会话进程树"],"paths":[],"outsideRoots":false,"confirmed":false,"switches":{"audit":true,"enforce":true,"requireConfirmation":true}}
```

### 6.2 轮转与上限

三条规则叠加，**日志总量有硬上限**（`apps/desktop/src/main/audit-store.ts`）：

1. 单文件上限 **2 MiB**，超了轮转：当前文件 → `.1`，原 `.1` → `.2`……
2. 每天最多留 **5 个**轮转文件（`.1` ~ `.5`），超出的直接删。
3. 只保留最近 **14 天**的日志，更早的连同轮转文件一起删。

单文件上限、单日文件数、保留天数都可以调（`writeAuditRecordTo(dir, record, { maxFileBytes, maxFilesPerDay })`），
单测里就是用小上限验证轮转行为的（`tests/audit-log.test.ts`）。

### 6.3 一键导出诊断包

设置页「安全 → 诊断包 → 导出」，对应 `security:export-diagnostics` 通道。

- 产物：`%APPDATA%/AgentWorkPlatform/data/diagnostics/awp-diagnostics-YYYYMMDD-HHMMSS.zip`
- 内容：`manifest.json`（版本、Electron/Node/Chrome 版本、平台、闸门开关、审计统计、
  数据库 schema 版本、工作区/会话计数、Agent 体检结果）+ `logs/app-*.log` + `logs/audit-*.log`
- **不含**：数据库内容、会话记录、终端回滚
- 脱敏：用户目录替换成 `%USERPROFILE%`；形如 `key/token/secret/password` 的赋值替换成 `<redacted>`
- **不自动上传**：生成在本地，是否发送由用户自己决定
- 历史上限：最多保留 5 个诊断包，超出删最旧的

zip 由 `apps/desktop/src/main/zip.ts` 自己写（只用 `node:zlib`，不引第三方库——
electron-builder / archiver 是打包期依赖，不会进发布产物，运行时不能用）。
`tests/zip.test.ts` 校验了 CRC-32 与标准校验值一致、zip 结构正确且能还原原始内容。

## 7. sandbox 实机结论

### 7.1 结论

**已开启**：`apps/desktop/src/main/index.ts` 从 `sandbox: false` 改为 `sandbox: true`。

### 7.2 查证方式（不假设）

用真实运行的 Electron 应用验证，驱动方式是 CDP（`scripts/smoke-gate.mjs`）：
应用带 `--remote-debugging-port` 启动，脚本连上渲染进程直接调 `window.awp.*`，
走的是真实的 preload → IPC → 主进程链路。

### 7.3 查出来的破坏点（唯一一个，但致命）

**预编译 preload 在 sandbox 下不能 `require` 非内置模块。**
Electron 的 sandbox preload 只提供 `electron` / `events` / `timers` / `url` 这几个可 require 的模块。

而第一轮结束时，打包产物的 preload 是这样的：

```js
let electron = require("electron");
let zod = require("zod");        // ← sandbox 下直接抛错
```

原因：preload 从 `@awp/core` 根入口取通道常量 `IPC`，而根入口依赖 `zod`。
**后果不是「某个功能坏了」，而是整个应用是坏的**：preload 在加载时抛错，
`contextBridge.exposeInMainWorld` 根本没机会执行，`window.awp` 是 undefined，渲染层一片空白。

**反证实验**（实机）：把构建产物的 preload 改成带 `require("zod")` 的版本，
用 `sandbox: true` 启动应用，CDP 读到的结果是：

```json
{ "typeofAwp": "undefined", "invokeError": "Cannot read properties of undefined (reading 'app')", "bodyText": "" }
```

同一份代码在 `sandbox: false` 下完全正常——主进程日志照常打印「IPC 已注册」「托盘已创建」，
坏掉的只有渲染进程。这个反证实验就是「为什么必须改 preload」的判据。

### 7.4 修法

把通道常量拆成一个**零依赖**的模块：

- 新增 `packages/core/src/channels.ts`：只放通道名常量，**不 import 任何东西**（连 zod 都没有）
- `packages/core/src/ipc.ts` 改为 `export { IPC } from './channels'`——主进程侧的 import 路径不变
- `packages/core/package.json` 增加子路径导出 `"./channels"`
- `apps/desktop/src/preload/index.ts` 改为从 `@awp/core/channels` 取通道名，
  对 `@awp/core` 根入口只保留 `import type`（编译后完全擦除，不产生运行时依赖）

打包产物从 27.72 kB 降到 10.72 kB，`require` 只剩一行：

```js
let electron = require("electron");
```

`tests/sandbox-preload.test.ts` 把这条约束锁死（通道常量模块不得出现 import / require；
preload 不得对 `@awp/core` 根入口做运行时 import；preload 不得引入 node 内建模块）。

### 7.5 实机验证结果

在 `sandbox: true` 下跑完整冒烟（`scripts/smoke-gate.mjs`，全绿）：

| 验证项 | 方式 | 结果 |
|---|---|---|
| preload 暴露 `window.awp` | CDP 求值 `typeof window.awp` | `object` ✓ |
| preload → IPC 往返 | `window.awp.app.info()` | 返回版本、Electron/Node/Chrome 版本 ✓ |
| 工作区 | `workspaces:create` → `workspaces:list` | ✓ |
| 新建会话（CLI Agent，走 node-pty） | `sessions:create` + `sessions:start` | 会话进入 running ✓ |
| 终端输出落盘 | 检查 `data/scrollback/*.log` | 3.9 KB / 11.2 KB 真实 PTY 输出 ✓ |
| 停止会话 | `sessions:stop` | ✓ |
| 审阅 diff 路径 | `changes:list`、`git:repos`、`git:status` | ✓ |
| node-pty | 主进程 spawn + scrollback 落盘 | ✓ 不受影响（主进程不沙箱化） |
| Rust bridge | 应用日志 | 「启动 agent-bridge」「agent-bridge 0.1.0 listening on pipe」✓ |
| GUI（window 模式）会话 | `sessions:create` + `sessions:start`（workbuddy） | 会话 running，pid 23656 ✓ |
| 通知 / 托盘 | 应用日志 | 「托盘已创建」✓ |
| 窗口嵌入 / 缩略图 | `sessions:embedStart` / `sessions:thumbBind` | 调用成功返回 false / null——因为 Agent 窗口 8 秒内还没出 hwnd，**不是 sandbox 问题**；这两条路径的实现在主进程（`window/embed.ts`、`window/thumbnail.ts`），不受渲染进程沙箱影响 |
| 应用日志里的错误 | 过滤 `"level":"error"` | 只有冒烟脚本故意触发的越界/确认挑战，没有 sandbox 造成的错误 ✓ |

### 7.6 仍然要注意的地方

- sandbox **只管渲染进程**。主进程仍然拥有当前用户的全部权限（读写任意文件、spawn 任意进程）。
- 沙箱下的 preload 只能用自己的那点能力，别再往 preload 里塞 Node API。
- 上面 `embedStart` 返回 false 的原因是「Agent 窗口还没出现」，
  要验证嵌入本身，得等 Agent 的窗口真的出来（可能需要几十秒）——这一项**本轮没有拿到硬证据**。

## 8. 破坏性操作的二次确认

### 8.1 链路

```
renderer                      main
   │  window.awp.git.commit()
   ├──────────────────────────►  闸门判定 → action = require-confirmation
   │                             签发挑战（id + 一次性 token，60 秒有效）
   │  ✗ 调用被拒（错误消息带挑战载荷）
   │  弹确认框（ConfirmDialog）
   │  window.awp.security.approve(challengeId, token)
   ├──────────────────────────►  主进程校验：挑战存在？令牌匹配？未过期？
   │                             通过 → 标记为已批准
   │  window.awp.git.commit()   ← 重试
   ├──────────────────────────►  闸门发现「有匹配的已批准挑战」→ 消费掉 → 放行
```

### 8.2 为什么必须是主进程校验

渲染层的确认框只是「用户同意」的表达，**真正的拒绝权在主进程**：

- 挑战令牌由主进程用 `crypto.randomBytes` 签发，渲染层拿不到、伪造不了；
- 挑战绑定「通道 + 参数指纹 + 60 秒有效期 + 只能用一次」；
  参数变了、令牌重放、超时，主进程都拒绝；
- 渲染层不经过确认流程直接调破坏性通道 → 主进程直接拒绝。

实机验证（`scripts/smoke-gate.mjs` 的阶段二）：

```
2026-12-14T03:54:07.232Z  sessions:stop       destructive  require-confirmation  mode=enforce+confirm confirmed=false
2026-12-14T03:54:07.300Z  security:approve  write        allow                 mode=enforce+confirm confirmed=false
2026-12-14T03:54:07.352Z  sessions:stop       destructive  allow                 mode=enforce+confirm confirmed=true
```

第一行：未确认 → 拒绝；第二行：带令牌确认；第三行：重试 → 放行（`confirmed=true`）。

### 8.3 开关状态

**默认关闭**（`requireConfirmation = false`）。第一版只验证链路通不通，不默认对用户弹窗。
开关打开后，13 条 destructive 通道都会要求确认；`sessions:start` 这类已降为 write 的通道不受影响。

界面上：`apps/desktop/src/renderer/src/components/ConfirmDialog.tsx`，
渲染层统一走 `runConfirmed()`（`apps/desktop/src/renderer/src/store.ts`），
破坏性调用点已全部改走这条链路（store 的工作区/会话删除与停止、审阅页的 accept/revert/git commit、
历史页的归档删除）。

## 9. 越界检查收敛

### 9.1 改了什么

| 位置 | 原实现 | 现在 |
|---|---|---|
| `main/changes/service.ts` `assertInside()` | `startsWith(root + '/')` 前缀比较 | `checkPathInside()`（core） |
| `main/changes/worktree.ts` `diffForFile()` | 同上（内联一份） | `resolveInsideRepo()` → `checkPathInside()` |
| `main/changes/worktree.ts` `revertWorktreeFile()` | 同上（再内联一份） | 同上 |

对外错误文案保持不变：service 仍是「路径越界: <相对路径>」，worktree 仍是「路径越界」。

### 9.2 「对外行为不变」的证据与一处**故意的**变化

不变的部分：

- 合法路径：判定结果、返回的绝对路径、错误文案，都与之前一致；
  `service.ts` 的 `assertInside()` 返回的是归一化后的路径（`..` 会被折叠），
  指向的是同一个文件，`unlink` 的对象没变。
- `worktree.ts` 的两条路径都走同一个 helper，判定语义与旧的前缀比较在合法路径上完全一致。

**故意变化的一处**：旧实现不做 `..` 归一，`join(root, '../../evil')` 拼出来仍然以 root 开头，
所以能绕过检查。收敛之后这类路径会被判为越界并拒绝。

这是收敛的目的，不是回归——但确实改变了「旧实现放行、新实现拒绝」的行为，所以写在这里。
同类变化：旧实现不区分 UNC 与盘符，新实现会区分。

## 10. 单测

新增 21 条（`pnpm test` 从 94 → 115，全绿）：

| 文件 | 条数 | 覆盖 |
|---|---|---|
| `tests/gate.test.ts` | 11 | 默认开关、档位计算、环境变量覆盖、observe/enforce/confirm 三种模式的判定、参数指纹、确认载荷编解码、审计记录字段 |
| `tests/audit-log.test.ts` | 4 | 写入读回、单文件超限轮转、轮转文件数硬上限、超期清理、概览统计 |
| `tests/sandbox-preload.test.ts` | 3 | 通道常量零依赖、preload 只从零依赖模块取常量、preload 不引入 node 内建模块 |
| `tests/zip.test.ts` | 2 | CRC-32 标准校验值、zip 结构与内容还原 |
| `tests/capabilities.test.ts` | +1 | 本轮调整的四条通道落在 write 档 |

第三轮新增 27 条（`pnpm test` 从 115 → 142，全绿）：

| 文件 | 条数 | 覆盖 |
|---|---|---|
| `tests/parser-boundary.test.ts` | 7 | 空文件 / 超体积 / 解析器抛异常 / 时间预算 / 坏行定位到行号 / 文件级失败不连累下次 / 事件数上限 |
| `tests/parser-malformed.test.ts` | 5 | 10 类 Agent × {正常, 畸形} 全跑一遍 + 6 组跨 Agent 极端输入 |
| `tests/parser-fixtures.test.ts` | 3 | 样本集与基线逐字段比对；新增样本必须登记；解析结果确定性 |
| `tests/parser-limits.test.ts` | 7 | 默认上限值、上限覆盖、超大文件、超长行、行数超限、事件数超限、12.9 MiB 压力样本 |

另外两处既有断言按事实更新（不是放宽）：通道总数 79 → 84（新增 5 条 security 通道）。

## 11. 解析失败边界与回归样本集

这一轮处理的是另一类不可信输入：**别人 App 的私有会话文件**。

Claude Code / Codex / Gemini CLI / Copilot CLI / OpenCode / pi / WorkBuddy / Qoder /
deepseekHarness / ZCode 这 10 类 Agent 的会话文件，格式随时会变，也可能是畸形、截断、
超大或非 UTF-8 的内容。`SECURITY.md` 里「畸形输入导致解析失败、崩溃或资源占用属于健壮性
问题」那条免责，在面向陌生用户分发之后不再成立。

### 11.1 失败分两层，不要混

| 层级 | 含义 | 处理 |
|---|---|---|
| **文件级失败** | 这一个文件没读出来（太大 / 畸形 / 解压失败 / 解析器崩了） | 记一条结构化错误，**跳过这个文件**，其它文件照常导入 |
| **任务级失败** | 扫描本身出了问题（目录读不了、设置读写不了） | 整次导入作废，记 `status.lastError` |

判断口径只有一条：**能不能定位到一个具体文件**。能定位到就是文件级，定位不到才是任务级。

### 11.2 边界拦在哪一层

所有解析都从同一个入口过：`packages/parsers/src/safe.ts` 的 `parseFile()`。
它**永远不抛异常**，只返回结构化结果：

```ts
interface ParseOutcome {
  ok: boolean          // 是否产出了会话
  session: ParsedSession | null
  failure: ParseFailure | null   // 文件级失败原因
  issues: ParseIssue[]           // 过程中的问题（坏行、超长行……）
  elapsedMs: number
}
```

| 层 | 位置 | 职责 |
|---|---|---|
| 入口边界 | `packages/parsers/src/safe.ts` | 体积 / 行数 / 行长 / 时间预算四道护栏；接住解析器抛出的任何异常 |
| 解析器 | `packages/parsers/src/*.ts` | 只报「哪一行有问题」，不决定怎么处理 |
| 导入器 | `apps/desktop/src/main/archive/importer.ts` | 把文件级失败记进 `status.errors` 与日志，然后继续下一个文件 |
| 库类 Agent | `packages/parsers/src/{opencode,zcode}.ts` | OpenCode / ZCode 的「行 → 事件」从主进程搬到这里，和另外 8 类共用同一套失败语义 |

**10 类 Agent 现在走的是同一条路**：8 类 JSONL 走 `parseFile()`；
OpenCode / ZCode 原来是主进程里的特例（`main/archive/sources.ts` 的 `SQLITE_PARSERS`），
本轮把它们的行级解析逻辑抽到 `packages/parsers`，主进程那边只剩「读库 + 落库」。
这样单条消息坏 JSON、单条分片坏 JSON 也只是跳过那一条，不再牵动整库。

### 11.3 错误怎么上报

文件级失败会写进 `ArchiveStatus.errors`（`packages/core/src/archive.ts` 的 `ArchiveFileError`，
最多保留最近 50 条），同时写应用日志。每条都带：

| 字段 | 含义 |
|---|---|
| `agentId` | 哪个 Agent（`claude-code` / `opencode` / …） |
| `parserId` | 用的哪个 parser |
| `sourcePath` / `fileName` | 哪个文件 |
| `kind` | 失败类别（`too-large` / `empty` / `timeout` / `crash` / `no-session` / `zstd-decompress-failed` / `malformed-row` …） |
| `line` | 定位到第几行；定位不到为 `null` |
| `message` | 人话描述 |

行级问题的定位来自解析器本身：每个 JSONL parser 在 `JSON.parse` 失败时
调 `onIssue({ kind: 'malformed-line', line: n })`，边界层把它转成 issue。
所以「哪个 Agent 的哪个文件的第几行坏了」是能查出来的，不是「解析失败」四个字。

### 11.4 护栏与上限

护栏定义在 `packages/parsers/src/limits.ts`：

| 护栏 | 默认值 | 超限时的行为 |
|---|---|---|
| `maxFileBytes` | 32 MiB | 整个文件跳过，连解码都不做 |
| `maxLineChars` | 1 MiB | 该行截断；截断后多半解析不了，于是跳过该行 |
| `maxLines` | 20 万行 | 尾部行全部丢弃 |
| `maxEvents` | 5 万条 | 停止产出事件（内存占用有界） |
| `timeBudgetMs` | 5 秒 | 丢弃该文件的结果 |

**终止性保证来自前四道，不是来自时间预算。** 输入有界（体积 × 行长 × 行数都有上限），
解析器的循环次数就有界，因此解析必然在有界时间内结束；时间预算只是额外的软护栏。
上限值本身有断言（`tests/parser-limits.test.ts`），改上限要连基线一起改。

### 11.5 畸形输入的实际表现

下表是 `tests/parser-malformed.test.ts` 跑出来的真实结果（不是设计意图，是实际输出）：

| 样本 | 结果 |
|---|---|
| `claude-code/normal.jsonl` | 解析出 5 条事件 |
| `claude-code/malformed.jsonl` | 解析出 5 条事件（坏行跳过，好行保留） |
| `codex/normal.jsonl` | 解析出 5 条事件 |
| `codex/malformed.jsonl` | 解析出 3 条事件 |
| `gemini/normal.jsonl` | 解析出 3 条事件 |
| `gemini/malformed.jsonl` | 解析出 3 条事件 |
| `copilot/normal.jsonl` | 解析出 3 条事件 |
| `copilot/malformed.jsonl` | 解析出 1 条事件 |
| `pi/normal.jsonl` | 解析出 4 条事件 |
| `pi/malformed.jsonl` | 解析出 3 条事件 |
| `dsh/normal.jsonl` | 解析出 6 条事件 |
| `dsh/malformed.jsonl` | 解析出 1 条事件 |
| `workbuddy/normal.jsonl` | 解析出 5 条事件 |
| `workbuddy/malformed.jsonl` | 解析出 2 条事件 |
| `qoder/normal.jsonl` | 解析出 5 条事件 |
| `qoder/malformed.jsonl` | 解析出 1 条事件 |
| `opencode/normal.json` | 解析出 5 条事件 |
| `opencode/malformed.json` | 解析出 2 条事件 |
| `zcode/normal.json` | 解析出 5 条事件 |
| `zcode/malformed.json` | 解析出 1 条事件 |

另有一组跨 Agent 的极端输入（`_edge/`），每个文本 parser 都要过一遍：

| 输入 | 覆盖的类别 |
|---|---|
| `empty.jsonl` | 空文件 |
| `truncated.jsonl` | 截断的 JSONL |
| `invalid-utf8.jsonl` | 非 UTF-8 字节（替换成 U+FFFD，不抛错） |
| `deep-nesting.jsonl` | 深层嵌套（400 层） |
| `garbage.jsonl` | 完全不是 JSON 的垃圾内容 |
| `field-chaos.jsonl` | 字段类型错乱 / 缺字段 / 多余字段 / 时间戳异常 / 路径含非法字符 |

**超大单行与超大文件不进样本集**（会占仓库体积），改为在测试里现造：
`tests/parser-limits.test.ts` 造 12.9 MiB 文本 + 4 MiB 单行，实测解析耗时 39 ms、
产出 8192 条事件、内存增长有界。

### 11.6 回归样本集与基线

样本集在 `tests/fixtures/parsers/`，**全部是我们自己构造的脱敏假数据**：
没有真实用户会话内容，也没有从网上下载的别人的会话文件。

```
tests/fixtures/parsers/
├── baseline.json          # 样本 → 期望解析结果（基线）
├── README.md              # 怎么用、怎么给新 Agent 补样本
├── _edge/                 # 跨 Agent 的极端输入
│   ├── empty.jsonl
│   ├── truncated.jsonl
│   ├── invalid-utf8.jsonl
│   ├── deep-nesting.jsonl
│   ├── garbage.jsonl
│   └── field-chaos.jsonl
├── claude-code/           # 每类 Agent：normal.* + malformed.*
│   ├── normal.jsonl
│   └── malformed.jsonl
├── codex/  gemini/  copilot/  pi/  dsh/  workbuddy/  qoder/
├── opencode/              # 库类：行快照（JSON）
│   ├── normal.json
│   └── malformed.json
└── zcode/
    ├── normal.json
    └── malformed.json
```

基线里记的是**确定性摘要**：会话 id / 标题 / 工作区 / 模型 / 时间戳 / token /
事件条数 / 事件类型序列 / 工具名序列 / 失败类别 / 问题类别。
刻意不放绝对路径、耗时和带本地化日期的回退标题（后者归一成 `<fallback>`），
否则基线会随机器和语言变。

**基线只能显式更新**：

```powershell
pnpm test              # 只比对，不写基线；不一致时打印逐字段差异
pnpm test:baselines    # 显式重新生成基线（改 parser 后确认差异是预期的再跑）
pnpm test:baselines -- --check   # 只比对不写入（CI 可用）
```

测试里**不会**自动接受新结果——否则基线永远追不上代码，等于没有基线。
新增样本却没更新基线，测试会直接失败（防止新样本悄悄不被回归覆盖）。

### 11.7 怎么给一个新 Agent 补样本

1. 在 `packages/registry/agents/<agentId>.json` 里登记 manifest（`discover[].parser` 指向 parser id）；
2. 写 parser（`packages/parsers/src/<agentId>.ts`），实现 `sniff` 与 `parse`；
3. 在 `packages/parsers/src/index.ts` 注册；
4. 造样本：`tests/fixtures/parsers/<agentId>/normal.<ext>`（正常）与 `malformed.<ext>`（畸形）；
   库类 Agent 用行快照 JSON（字段名对齐 `OpenCodeSessionRow` / `ZCodeSessionRow`）；
5. 把新 Agent 加进 `tests/parser-fixtures.ts` 的 `TEXT_AGENTS` 或 `ROWS_AGENTS`；
6. 跑 `pnpm test:baselines` 生成基线，**人工看一遍 diff** 再提交；
7. 如果是库类 Agent，顺手在 `apps/desktop/src/main/archive/sources.ts` 的 `SQLITE_PARSERS` 里登记。

样本内容必须脱敏：假的路径、假的名字、假的时间戳；不要放任何真实会话正文。

### 11.8 这一轮没做

- 没有做「格式版本探测 + 降级提示」：上游 Agent 的文件里没有版本字段可依赖，
  现在只能靠 `sniff` 的置信度判断归属。
- 没有把解析失败暴露到 UI：失败明细在 `status.errors` 与日志里，界面暂时看不到。
- 样本集只覆盖「我们自己造的格式」：真实世界里的格式漂移只能等用户报障再补样本。

## 12. 应用层拦不住的部分

这一节必须写清楚，否则容易给人「开了闸门就安全了」的错觉。

1. **Agent 进程自身的系统权限**。Agent 是用户自己装的第三方程序，一旦被拉起，
   它就是一个**以当前用户权限运行的普通进程**：能读写整块硬盘、能联网、能再拉子进程。
   应用层再怎么设闸门，也拦不住已经跑起来的 Agent。
   **这是产品的固有边界，不是本轮能解决的问题。** 真要收敛，得靠操作系统层面的隔离
   （容器 / 虚拟机 / 受限令牌），那是另一个量级的工程量。
2. **用户自己装的东西**。用户在应用之外用别的工具改工作区，闸门管不到。
3. **硬链接与 TOCTOU**（§3.3）：词法判定挡不住指向工作区外的硬链接；
   检查与真正写入之间存在窗口。
4. **主进程本身**。sandbox 只沙箱化渲染进程；主进程仍然拥有当前用户的全部权限。
   能改主进程代码的，等于能改应用本身。
5. **归档导入读别的 App 的私有数据目录**。`archive:import` 是 destructive，
   闸门能确认、留痕，但**读得到就是读得到**——它读的是用户自己机器上其他 Agent 的历史。

## 13. 本轮发现但未修的问题

1. **`archive:import-for-session` 仍是死通道**。常量已定义、主进程未注册、preload 未暴露，
   登记为 destructive。本轮**没有顺手接上**（该删还是该接还没定）。
2. **`packages/core/src/api.ts`（preload 契约）与 `packages/core/src/ipc.ts`（通道常量）分开维护**，
   `api.ts` 里没有 `archive:import-for-session`，两边容易漂移。本轮把通道常量拆到
   `channels.ts` 后，这个漂移面反而更清晰了，但没有根治。
3. **`changes:accept-*` 的语义与档位不直观**：代码上 accept 不写盘，只写审阅状态，
   但档位按「保留 Agent 改动」的最终效果判为 destructive。
4. **8.3 短名 fail-closed 会误拒**：`note~1.txt` 这类普通文件名会被当成短名。
   方向是误拒（安全），但确实是误拒。
5. **窗口嵌入 / 缩略图没有拿到硬证据**：本轮实测里 `embedStart` / `thumbBind` 返回
   false / null，因为 Agent 的窗口在 8 秒内没出现（`hwnd` 为 null）。
   这两条路径的实现都在主进程，理论上不受渲染进程沙箱影响，但「真的能把窗口嵌进去」这一条
   **本轮没有验证**。
6. **审计日志写的是绝对路径**。诊断包做了 `%USERPROFILE%` 脱敏，
   但应用本地的审计日志里是完整路径——这是有意的（排查问题需要完整路径），
   用户自己发日志出去前需要注意。
7. **闸门的判定上下文对 git 通道用的是 repoId 反查出来的仓库根**，
   不是「当前打开的工作区根」。两者不是一回事——如果将来有「一个工作区里有多个仓库」的场景，
   这里要重新审一遍。

## 14. 需要人决定的事项

1. **什么时候打开 `enforce`？** 现在是只记录。建议的门槛是：审计日志里连续一段时间
   没有出现「本该拦却没拦」的误判模式，再在设置页打开。
   需要产品给一个观察期（比如一周或 N 次真实使用）。
2. **打开 `enforce` 之后，`requireConfirmation` 要不要一起开？**
   一起开的话，13 条 destructive 通道都会弹确认框（含 `git:commit`、`sessions:stop`）。
3. **确认粒度**：批量回滚 12 个文件现在会弹 12 次框（每条通道一次），
   要不要合并成一次？本轮没做。
4. **档位默认值是否要改**：`sessions:start` 这类按了「明确意图」降到 write，
   那 `sessions:stop`（终止进程树）算不算同一种「明确意图」？现在它还是 destructive。
5. **`archive:import-for-session`：删常量，还是接上实现？**（本轮继续只记录）
6. **闸门要不要在公开发行版换一套更严的默认值？**（例如默认 `enforce: true`）
7. **审计日志的保留策略合不合适**：2 MiB / 天、5 个轮转、14 天。
   本地开发者可能想要更长。

## 15. 附：实机验证怎么复现

```powershell
# 1. 构建
pnpm build

# 2. 用独立 profile 启动应用（开 CDP）
apps\desktop\node_modules\.bin\electron.cmd apps\desktop --user-data-dir=<临时目录> --remote-debugging-port=9222

# 3. 跑冒烟脚本（主要路径 + 开关对比 + 诊断包导出）
node scripts/smoke-gate.mjs --port 9222 --data-dir <临时目录> --out report.json
```

脚本输出两类证据：**每个步骤的成败**、以及**开关切换前后同一操作在审计日志里的对照**。
