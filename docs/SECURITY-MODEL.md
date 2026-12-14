# 安全模型（P1 第一轮：模型与基础设施）

> 本文是 P1「安全与可信」的第一轮产出。**这一轮只把模型、分类、校验和测试做成可单测的纯逻辑，
> 运行时行为一个字都没改**：没有强制拦截、没有开 sandbox、没有改任何 UI 交互。
> 理由很直接：能力闸门一旦直接接管全部通道，最先爆出来的就是功能回归。
> 先把「模型 + 分类 + 校验 + 测试」钉死，下一轮再让它真正生效。

## 0. 本轮交付与边界

| 交付物 | 落点 | 说明 |
|---|---|---|
| 三档能力模型 | §1 | read / write / destructive 三档，语义写进代码注释与本文 |
| 通道能力登记表（单一数据源） | §2 | 79 条通道逐条登记，main 侧可按通道名查询 |
| 路径校验库 | §3 | Windows 感知的路径归一化与包含关系判定，纯函数 |
| 危险操作判定器 | §4 | 「通道名 + 参数」→ 结构化判定，纯函数 |
| 单测 | §5 | 38 条新用例（含 1 条防漏登记的完整性断言） |

**本轮明确没做**：不拦截任何 IPC 调用、不改 `apps/desktop/src/main/ipc.ts` 的注册逻辑、
不开 `sandbox`、不弹任何确认框、不写审计日志。
新增代码在主进程侧没有被任何地方 import（见 §7 的证明方式）。

## 1. 三档能力模型

档位描述的是「这条通道**能做什么**」，不是「要不要弹确认」。
确认策略（严格 / 平衡 / 宽松）是下一轮的事，见 §6。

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

第 6 条是本模型里最容易被质疑的一条，理由与取舍写在 §2.4「存疑清单」。

### 1.2 为什么「启动第三方进程」算 destructive

Agent 是用户自己装的第三方程序。一旦被拉起，它就是一个**以当前用户权限运行的普通进程**：
能读写整块硬盘、能联网、能再拉子进程。
应用层再怎么设闸门，也拦不住已经跑起来的 Agent —— 这是产品的固有边界，§6 有完整说明。
所以「启动它」这个动作本身就是一次权限授予，必须落在可确认、可留痕的档位上。

## 2. 通道能力登记表

### 2.1 单一数据源

数据源只有一个：`packages/core/src/capabilities.ts`（`CAPABILITY_REGISTRY`）。
其他任何地方都不允许另存一份通道 → 等级的映射。

| 位置 | 角色 |
|---|---|
| `packages/core/src/capabilities.ts` | **唯一数据源**：通道 → 等级 + 理由 + 路径参数声明 |
| `packages/core/src/operations.ts` | 判定器：读登记表 + 做参数级检查 |
| `packages/core/src/paths.ts` | 路径校验库 |
| `apps/desktop/src/main/permissions.ts` | main 侧适配层：把登记表接到本机事实上（工作区根、链接解析器） |

### 2.2 使用方式

` 渲染层 / 主进程通用（纯逻辑，无副作用）：

```ts
import {
  capabilityOf,          // 通道 → 登记对象（未登记返回 null）
  capabilityLevelOf,     // 通道 → 'read' | 'write' | 'destructive'
  isRegisteredChannel,   // 通道在 main 侧是否真的被注册 / 引用
  listChannelDefinitions,// 列出某档的全部通道
  capabilityDistribution // 各档通道数
} from '@awp/core'
```

` 主进程侧（本轮新增 `apps/desktop/src/main/permissions.ts`，**尚未接线**）：

```ts
import {
  channelCapability,       // 按通道名查登记
  channelCapabilityLevel,  // 按通道名查等级
  isChannelRegistered,
  buildOperationContext,   // 组装工作区根 / 应用数据根 / realpath
  evaluateChannelCall      // 判定一次调用要不要拦、要不要确认
} from './permissions'

const verdict = evaluateChannelCall(IPC.gitDiff, { repoId, path })
```

### 2.3 分布统计

按代码重数（`packages/core/src/ipc.ts` 为准）：**invoke 67 条 + 事件 12 条 = 79 条**。
计划文档 §3.5 里写的是「75 条 = invoke 64 + 事件 11」，那是上一轮的旧数字；
本轮以代码为准重新数过，并按 §5 的断言锁住。

| 档位 | 数量 | 占比 |
|---|---|---|
| `read` | 39 | 49.4% |
| `write` | 23 | 29.1% |
| `destructive` | 17 | 21.5% |
| **合计** | **79** | 100% |

**destructive（17 条）**：`workspaces:remove`、`sessions:start`、`sessions:stop`、`sessions:restart`、
`sessions:relaunch`、`sessions:remove`、`sessions:embed-start`、`archive:import`、`archive:remove`、
`archive:import-for-session`、`activity:clear`、`changes:accept-file`、`changes:revert-file`、
`changes:accept-hunk`、`changes:revert-hunk`、`git:commit`、`git:revert-file`

**write（23 条）**：`app:check-update`、`agents:refresh`、`workspaces:create`、`workspaces:pick`、
`sessions:create`、`sessions:rename`、`sessions:thumb-bind`、`sessions:thumb-update`、
`sessions:thumb-unbind`、`sessions:embed-update`、`sessions:embed-detach`、`sessions:embed-visible`、
`sessions:save-transcript`、`pty:write`、`pty:resize`、`settings:set-terminal`、`settings:set-appearance`、
`settings:set-launch-at-login`、`settings:set-notifications`、`settings:set-auto-update`、
`archive:link-session`、`archive:unlink-session`、`changes:refresh`

**read（39 条）**：`app:ping`、`app:info`、`agents:list`、`workspaces:list`、`workspaces:reveal`、
`sessions:list`、`sessions:get`、`sessions:focus-window`、`sessions:scrollback`、
`settings:get-*`（5 条）、`archive:status`、`archive:sessions`、`archive:events`、`archive:search`、
`archive:stats`、`history:list`、`history:events`、`activity:list`、`changes:list`、`changes:get`、
`git:repos`、`git:status`、`git:diff`，以及 12 条 `evt:*` 事件。

### 2.4 存疑清单（需要人工确认）

下面这些是我按上面的判据判出来的，但**存在合理的另一种判法**，
影响的是下一轮闸门的覆盖范围与确认弹窗的密度，建议人工过一遍再接线。

| 通道 | 当前判定 | 存疑点 | 建议的人工确认方式 |
|---|---|---|---|
| `sessions:start` / `sessions:restart` / `sessions:relaunch` | destructive | 计划 §3.5 的首批清单里没有它们（首批是 `git:commit`、`git:revert-file`、`changes:revert-*`、`changes:accept-*`、`sessions:remove`、`sessions:stop`）。若按「用户点一下就该能跑」的体验标准，这三条更接近 `write` | 问产品：拉起第三方 Agent 需不需要确认？需要的话，会话启动路径上会多一个弹窗 |
| `sessions:embed-start` | destructive | 嵌入第三方 GUI 窗口算「启动/嵌入第三方窗口」；但 `embed-update` / `embed-detach` / `embed-visible` 我判成了 `write` | 确认「嵌入」与「调整已有嵌入」的界线 |
| `pty:write` | write | 严格讲它能让已在运行的 Agent 执行任意命令；但终端输入是用户的显式意图，逐字弹确认不可接受 | 确认「严格档」下是否单独管住 `pty:write` |
| `activity:clear` | destructive | 清空活动记录不可恢复，但它是「一键清空」，弹确认会很烦 | 确认是否降为 `write`（只在严格档下确认） |
| `workspaces:reveal` | read | 它会启动 `explorer.exe`。按第 6 条字面理解可以算 destructive | 确认「打开资源管理器」是否算启动外部程序 |
| `sessions:focus-window` / `sessions:thumb-*` | read / write | 对第三方窗口置焦、绑定缩略图，不注入输入 | 确认与 `embed-start` 的界线 |
| `changes:accept-file` / `changes:accept-hunk` | destructive | 代码上 accept **不写盘**（只写审阅状态），语义后果是「让 Agent 已经写下的改动留在磁盘上」。为了和计划首批清单一致，我按破坏性处理 | 确认「accept」是否需要二次确认 |
| `app:check-update` | write | 它会下载并落盘更新包到 `%LOCALAPPDATA%`，按第 4 条字面理解可以算 destructive | 确认应用自身的数据目录写权限是否单独开一档 |
| `settings:set-launch-at-login` | write | 它改注册表启动项，算系统设置变更 | 确认是否需要单独提示 |
| `archive:import-for-session` | destructive（`registered: false`） | 常量已定义但 main 从未注册，是已知死通道。本轮只登记不修 | 决定是删常量还是接上实现 |

## 3. 路径校验库

落点：`packages/core/src/paths.ts`。纯函数，不 import `node:path` / `node:fs` / `electron`
（renderer 也会引用 `@awp/core`，引入 node 内建模块会直接破坏 web 侧构建）。

### 3.1 API

```ts
canonicalPath(input, options)      // 归一化：路径、比较键、根、盘符/UNC、短名/数据流/设备名标记
pathKey(input, options)            // 规范键：同一路径的不同写法 → 同一个键
resolveRelativePath(root, rel)     // 相对路径按 win32 语义拼到根上并归一
checkPathInside(child, root, opts) // 结构化包含关系判定（ok + reason + message + 解析后路径）
isPathInside(child, root, opts)    // 布尔版
assertInsideRoot(child, root, opts)// 越界抛错，文案沿用既有的「路径越界」
```

`options` 里可以传 `flavor`（'win32' / 'posix'）、`caseSensitive`、以及 `realpath` 解析器。
**不传 `realpath` 时只做词法判定**，结果里 `linkVerified=false`，表示「链接没验证过」。

### 3.2 覆盖的 Windows 陷阱

| 陷阱 | 判定行为 | 对应测试（`tests/workspace-paths.test.ts`） |
|---|---|---|
| 大小写不敏感 | 比较键一律小写，`C:\Work\Demo` ≡ `c:\work\demo` | 大小写不敏感：同一路径的不同大小写视为同一个路径 |
| `..` 逃逸 | 归一化时上跳，逃出根即判 `outside-root` | `..` 逃逸：工作区内部的 `..` 会被归一，向上逃出根目录直接判越界 |
| UNC 路径 | 同一 server+share 才算根内；换 share / 换服务器 / 与盘符混用 → `unc-mismatch` | UNC 路径：同一个 share 内算工作区内，换 share / 换服务器 / 与盘符混用都判越界 |
| junction / symlink 指向工作区外 | 注入 `realpath` 后按真实路径判定 → `link-escape`；没注入时不假装知道 | junction / symlink 指向工作区外：解析真实路径后判为 link-escape ／ 没有 realpath 时不做链接判定，但结果会标注「链接未验证」 |
| 盘符不同 | `different-volume` | 盘符不同：判定为 different-volume |
| 尾部分隔符 | 归一化时去掉（`C:\ws\` ≡ `C:\ws`） | 分隔符与末尾分隔符归一：同一目录的几种写法等价 |
| 前缀陷阱 | `C:\ws-evil` 不算在 `C:\ws` 内 | 前缀陷阱：ws-evil 不算在 ws 内 |
| 短路径 / 8.3 名 | 检出 `PROGRA~1` 这类名字；没有 `realpath` 时 **fail-closed**（`short-name-unresolved`），解析长名后才放行 | 8.3 短名：解析长名之前 fail-closed，解析之后按真实路径判定 |
| 同一路径不同写法 | `\?\C:\ws\b`、`C:/ws/b`、`C:\ws\.\b`、`C:\ws\a\..\b`、末尾的点与空格 → 同一个键 | 同一路径的不同写法归一到同一个键 |
| NTFS 备用数据流 | `file.txt:stream` 直接拒绝 | NTFS 备用数据流：直接拒绝 |
| Win32 保留设备名 | `NUL` / `CON` / `COM1` 直接拒绝 | Win32 保留设备名：直接拒绝 |
| 相对路径 / 盘符相对路径 | `src\a.ts`、`C:src\a.ts` 都不是绝对路径 → `not-absolute` | 相对路径与盘符相对路径都不算绝对路径 |
| POSIX 语义 | 同一套代码在 posix 下 `/home/ws` 与 `/home/ws2` 也分得开 | posix 语义：`/home/ws` 与 `/home/ws2` 要分得开 |

### 3.3 与仓库既有归一化的关系

没有另写一套：新库的语义是既有实现的**超集**，并把三处重复实现收敛到一处。

| 既有实现 | 新库的对应物 | 本轮处理 |
|---|---|---|
| `apps/desktop/src/main/changes/repos.ts:13` `normalize()` | `pathKey()` | 未改（下一轮随闸门一起收敛） |
| `apps/desktop/src/main/changes/service.ts:245` `assertInside()` | `checkPathInside()` | 未改（同上） |
| `apps/desktop/src/main/changes/worktree.ts:110,163` 越界检查 | `checkPathInside()` | 未改（同上） |
| `packages/core/src/waiting.ts:31` `normalizeWorkspacePath()` | `slashNormalizedKey()` | **已收敛**：实现搬到 `paths.ts`，`waiting.ts` 改为调用，语义逐字不变（有回归测试锁住） |

### 3.4 已知限制（Windows 上防不住 / 会误拒的情况）

如实写清楚，不假装能解决：

1. **硬链接**：工作区里一个硬链接指向工作区外的同一个 inode。词法判定认为它在工作区内，实际写的是工作区外那个文件。**要防住必须逐个查 hardlink 数量**，代价与跨卷语义都不划算，本轮不做。
2. **TOCTOU**：检查通过之后、真正写入之前，攻击者（或另一个进程）把目录换成 junction。注入 `realpath` 能把窗口缩小，但消不掉。
3. **8.3 短名的判定是启发式的**：按「主名以 `~数字` 结尾」识别，可能把 `note~1.txt` 这类普通文件名误判成短名 —— 方向是误拒（安全），不是误放。
4. **SUBST / 驱动器映射**：`subst X: C:\ws` 之后 `X:` 与 `C:` 在系统里其实是同一个目录，我们的「不同盘符 → 越界」会误拒。方向是误拒。
5. **UNC 与本地盘符不互认**：`\\localhost\c$\ws` 和 `C:\ws` 指向同一目录，但属于不同命名空间，判定按不同根处理（误拒）。
6. **卷影副本 / 挂载点 / ReFS 卷内目录**同 4、5，误拒。
7. **超过 260 字符的路径**：应用层按字符串判定，真实文件系统行为取决于系统长路径策略与具体 API。
8. **保留设备名只覆盖常见集合**（CON/PRN/AUX/NUL/COM1-9/LPT1-9/CONIN$/CONOUT$）。
   其它 Win32 特殊命名空间（`\\.\` 设备路径）我们按「去掉前缀后判定」处理，不做真正的设备语义解析。

## 4. 危险操作判定器

落点：`packages/core/src/operations.ts`。纯函数、不依赖 Electron、不读数据库、不看全局状态。

### 4.1 接口形态

```ts
export interface OperationContext {
  workspaceRoot?: string | null   // 当前工作区根
  appDataRoot?: string | null     // 应用数据目录（默认可写根）
  repoRoot?: string | null        // git 仓库根
  extraRoots?: string[]           // 额外允许根
  realpath?: (path: string) => string // junction/symlink 解析器
  flavor?: 'win32' | 'posix'
  caseSensitive?: boolean
}

export interface OperationVerdict {
  channel: string
  known: boolean                  // 通道是否已登记
  baseCapability: CapabilityLevel // 登记表给的档
  capability: CapabilityLevel     // 综合判定后的档（越界会升到 destructive）
  requiresConfirmation: boolean   // 是否需要二次确认
  outsideRoots: boolean           // 是否触及允许根之外的路径
  reasons: OperationReason[]      // 结构化原因：code / severity / message / path
  paths: OperationPath[]          // 涉及的路径：参数名、原始值、归一化后的绝对路径、是否在根内
}

export function classifyOperation(
  channel: string,
  args: unknown,
  context: OperationContext = {}
): OperationVerdict
```

### 4.2 真实调用示例

```ts
// 渲染层要读某个文件的 diff，但路径参数是从渲染层来的
const verdict = classifyOperation(
  IPC.gitDiff,
  { repoId: 'a1b2c3', path: '..\\..\\Windows\\System32\\config' },
  { repoRoot: 'C:\\work\\repo', realpath: (p) => realpathSync.native(p) }
)

verdict.baseCapability     // 'read'      ← 登记表里这条通道本来是只读
verdict.capability         // 'destructive'← 路径逃出仓库根，升级
verdict.requiresConfirmation // true
verdict.outsideRoots       // true
verdict.reasons            // [{ code: 'capability-read', severity: 'info', ... },
                          //  { code: 'path-escape',   severity: 'block',
                          //    message: '路径越界：C:\\Windows\\System32\\config 不在 C:\\work\\repo 内',
                          //    path: 'C:\\Windows\\System32\\config' }]
verdict.paths              // [{ argument: 'path', raw: '..\\..\\Windows\\System32\\config',
                          //   resolved: 'C:\\Windows\\System32\\config',
                          //   scope: 'repo-relative', access: 'read', inside: false }]
```

### 4.3 判定规则

1. **查登记表**拿这条通道的基线档；查不到 → fail-closed，直接按 `destructive` 处理并给 `unknown-channel` 原因。
2. **按通道声明的 `pathArgs`** 做参数级检查：`workspace-root`（建立根，不与既有根比）、
   `workspace-relative` / `repo-relative`（拼到对应根上再判定）、`absolute`（必须落在允许根内）。
3. 任何一条路径检查不是「在根内」，就把结果升到 `destructive`；
   找不到根、路径不是绝对路径、8.3 短名没解析长名 —— 一律按「无法确认」升档，不放行。

结论码：`path-inside`、`path-escape`、`path-outside-root`、`different-volume`、`unc-mismatch`、
`not-absolute`、`alternate-data-stream`、`reserved-device-name`、`short-name-unresolved`、
`link-escape`、`root-unknown`、`unknown-channel`，以及 `capability-read` / `capability-write` /
`capability-destructive` 三条基线说明。

## 5. 单测

新增 38 条用例（`pnpm test` 从 56 → 94，全绿）：

| 文件 | 条数 | 覆盖 |
|---|---|---|
| `tests/workspace-paths.test.ts` | 18 | §3.2 的每一类 Windows 路径陷阱 |
| `tests/operation-risk.test.ts` | 13 | 判定器：三档判定、路径越界升级、junction 逃逸、绝对路径、找不到根、fail-closed |
| `tests/capabilities.test.ts` | 7 | 登记表完整性、注册状态一致性、查询 API、分布统计 |

**防漏登记的完整性断言**在 `tests/capabilities.test.ts`：

- `packages/core/src/ipc.ts` 里每一条通道常量都必须有登记（漏一条直接测试失败）；
- 登记表里不允许出现 IPC 常量表之外的通道；
- 每条登记的 `registered` 标记必须与**主进程源码里实际引用到的通道**一致
  （测试会扫描 `apps/desktop/src/main/**/*.ts` 里的 `IPC.xxx` 引用做交叉验证）。

## 6. 下一轮：怎么让它真正生效

### 6.1 启用 Electron sandbox —— 先查证，不要假设

现状：`apps/desktop/src/main/index.ts:47` 是 `sandbox: false`，
同处 `contextIsolation: true`（第 48 行）、`nodeIntegration: false`（第 49 行）。

已核实的事实：

- preload（`apps/desktop/src/preload/index.ts`）只 import 了 `electron` 的 `contextBridge` / `ipcRenderer`
  和 `@awp/core` 的类型与常量，**没有任何 `require` / `process` / `__dirname`** → 理论上不需要改 preload；
- `node-pty` 只在主进程用（`apps/desktop/src/main/pty/manager.ts`），Rust bridge 也是主进程 spawn 的子进程
  （`apps/desktop/src/main/bridge/client.ts`），两者都不在渲染进程里 → 不受 sandbox 直接影响。

**仍然需要实机验证的点**（不能假设）：

1. 预编译后的 preload 在 `sandbox: true` 下是否只能使用受限的 Electron API（`contextBridge` / `ipcRenderer`），
   我们的 `@awp/core` 常量 import 是否会让打包器产出不受支持的 require；
2. `window.open` / 外链、通知、托盘、剪贴板、系统通知在 sandbox 下是否行为一致；
3. 4 类 Agent（CLI ×2 + GUI ×2）会话的创建与停止是否正常；
4. 窗口嵌入（DirectComposition / SetParent 路径）是否受影响。

验证顺序建议：先在 `sandbox: true` 下跑一遍「建会话 → 终端输出 → 窗口嵌入可见 → 审阅 → hunk 回滚」冒烟，
再决定是否默认开启；出问题就退回 `sandbox: false` 并在 `SECURITY.md` 里显式记录这个风险。

### 6.2 把能力闸门接到 main 的 IPC 注册处

接入点：`apps/desktop/src/main/ipc.ts:123` 的 `handle()` —— **zod `safeParse` 之后**（第 129 行），
这样闸门拿到的是已经校验过的参数。

```ts
// 示意（下一轮才接线）
handle(IPC.gitDiff, gitDiffSchema, async (input, event) => {
  const verdict = evaluateChannelCall(IPC.gitDiff, input)
  if (verdict.requiresConfirmation && !(await confirmOnce(event, verdict))) {
    throw new Error('已取消')
  }
  ...原逻辑
})
```

**必须提供一键关闭的开关**（避免上线即崩）：设置里给「严格 / 平衡（默认）/ 宽松」三档 + 一个总开关，
关掉时闸门完全旁路，只记日志。开关状态放在应用设置里，启动时读取。

### 6.3 破坏性操作的二次确认

- 渲染层弹确认面板（显示受影响文件数 / 行数 / 具体路径）；
- **主进程执行前再校验一次上下文**（会话是否还在、文件是否还是当初那个），不允许只在 renderer 拦；
- 批量操作合并为一次确认（例如一次回滚 12 个文件只弹一次）。

### 6.4 审计留痕

权限判定与危险操作写入本地日志（`apps/desktop/src/main/logger.ts` 已有通道）：
时间、通道、等级、原因、涉及的路径、是否放行。日志落在应用数据目录，不上传。

### 6.5 建议的推进顺序

1. 先只对**计划首批的 8 条**上闸门（`git:commit`、`git:revert-file`、`changes:revert-file`、
   `changes:revert-hunk`、`changes:accept-file`、`changes:accept-hunk`、`sessions:remove`、`sessions:stop`），
   观察一周无回归再扩；
2. 再加路径白名单（§3 的库 + 允许根清单）；
3. 再加二次确认；
4. 最后开 sandbox。

## 7. 本轮没有改变任何运行时行为（证明方式）

- `apps/desktop/src/main/ipc.ts` **未被修改**（闸门没有接进去）；
- 新增的主进程文件 `apps/desktop/src/main/permissions.ts` **没有被任何文件 import**
  （`git grep -n "from './permissions'" apps/desktop/src` 无结果）→ 它是纯新增的死代码，
  运行时不会被加载；
- `packages/core/src/waiting.ts` 只是把 `normalizeWorkspacePath` 的实现挪到 `paths.ts`，
  语义逐字不变（有回归测试：§3.3 最后一行）；
- `packages/core/src/index.ts` 只是多导出三个模块，没有调用点；
- 其余新增文件都是新模块，不参与任何既有调用链。

## 8. 本轮发现但未修的问题（只记录）

1. **`archive:import-for-session` 是死通道**：常量已定义（`packages/core/src/ipc.ts`），
   main 从未注册、preload 也没暴露。已登记为 destructive 并在测试里锁定「未注册」状态。
2. **`packages/core/src/api.ts`（preload 契约）与 `packages/core/src/ipc.ts`（通道常量）分开维护**：
   `api.ts` 里没有 `archive:import-for-session`，两边容易漂移。
3. **`changes:accept-*` 的语义与档位不直观**：代码上 accept 不写盘，只写审阅状态，
   但档位按「保留 Agent 改动」的最终效果判为 destructive。
4. **`apps/desktop/src/main/changes/{service,worktree}.ts` 里的越界检查与新库重复**：
   语义相同但实现不同（前者不做 `..` 归一、不区分 UNC）。下一轮随闸门一起收敛。
5. **`git.ts` 的路径解析（`unquotePath` / diff 头解析）对带引号的非 ASCII 路径处理不完整**，
   与新库的归一化语义也没有对齐。
6. **计划文档 §3.5 的通道数已过时**（写的是 75 = 64 + 11，实际 79 = 67 + 12）。本轮只记录，未改文档。

## 9. 需要人决定的事项

1. **§2.4 存疑清单的 10 条通道**：尤其是 `sessions:start` 系列要不要 destructive
   （直接决定「启动会话」要不要弹确认）。
2. **确认粒度**：三档设置（严格 / 平衡 / 宽松）之外，是否还要「信任此工作区」的会话级豁免。
3. **闸门默认档位**：建议默认「平衡」，但要不要给公开发行版本单独一个更严的默认？
4. **`archive:import-for-session`：删常量，还是接上实现？**
5. **是否把 `apps/desktop/src/main/permissions.ts` 的闸门默认做成「只记日志不拦截」**：
   我建议先这样上线一轮，收集误拦日志再开拦截。