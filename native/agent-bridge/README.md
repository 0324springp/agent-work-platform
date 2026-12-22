# native/agent-bridge

M3 交付物：Windows 原生助手进程，负责 JS 无法直接完成的窗口级能力。
技术栈已定为 **Rust**（`windows` crate + MSVC）。

## 职责

| 能力 | Win32 / DWM API |
|---|---|
| 进程树强杀 | Job Object（`CreateJobObjectW` + `AssignProcessToJobObject` + `TerminateJobObject`） |
| 窗口发现 | `EnumWindows` + `GetWindowThreadProcessId` + `GetClassNameW` |
| 前台聚焦 | `SetForegroundWindow` + `AttachThreadInput` + `BringWindowToTop` |
| 只读缩略图 | `DwmRegisterThumbnail` / `DwmUpdateThumbnailProperties`（顶层浮层窗口） |

## 为什么不在 Electron 里做

- Node N-API addon 与 Electron ABI 绑定，每次升级都要重编
- 原生崩溃会带走整个渲染进程；独立进程可重启
- Win32 与 DWM 的调用密度高，放在独立进程里也便于调试

## 协议

JSON-RPC over named pipe，**NDJSON**（一行一条消息）。

管道名：`\\.\pipe\awp-agent-bridge`

启动参数：

```
--pipe <name>      自定义管道名
--parent <pid>     监视父进程；父进程退出时 bridge 自动退出并关闭 Job Object
```

### 版本协商与进程恢复（P2-4）

每条管道都从 JSON-RPC 2.0 的 `hello` 开始，握手专用 `id=0`，业务请求从 1 起。以下各行分别是请求、成功应答和另一条连接上的拒绝示例。

```jsonl
{"jsonrpc":"2.0","id":0,"method":"hello","params":{"protocol":{"major":1,"minor":1}}}
{"jsonrpc":"2.0","id":0,"result":{"ok":true,"protocol":{"major":1,"minor":1},"version":"0.1.0","pid":1234}}
{"jsonrpc":"2.0","id":0,"result":{"ok":false,"code":"protocol_mismatch","protocol":{"major":1,"minor":1},"message":"客户端协议 v2.3 与 bridge 协议 v1.1 主版本不同，不兼容。请使用配套版本的应用与 agent-bridge。"}}
```

- 当前协议为 **1.1**（1.1 新增 `window.overlayDemote`），与应用版本及 Cargo 包版本 `version` 独立。`major` 和 `minor` 都必须是无符号 32 位整数。更新协议时同步修改 `packages/core/src/bridge-protocol.ts`、`native/agent-bridge/src/main.rs`、双方测试和本文。
- 同主版本双向兼容。次版本只添加可选字段和方法，调用新方法前检查对端次版本，未知方法按功能降级。删除字段、改变已有语义、新增必填项必须升主版本。
- 跨主版本、非法字段、旧桥不认识 `hello` 时拒绝连接，显示双方协议版本或缺失原因并停止自动重试。客户端也校验成功应答。服务端在本管道握手通过前拒绝业务请求，包括 `ping`。应用和桥须一起更新，开发时注意优先加载的 release 二进制是否已重新构建。
- 首次按需拉起。子进程退出或管道关闭后，客户端合并并发请求，每轮等待 **300、600、1200、2000 ms**，到顶后维持 2000 ms。只有进程已退出才重新拉起，保留仍存活的桥持有的 Job。新进程最多探测 4 次管道（每次最多 300 ms，间隔 100、200、400 ms），连上后 `hello` 限时 1500 ms。成功即清零，应用退出取消重连。
- 健康桥被强杀后，首轮的定时预算最多 3700 ms（300 + 4 × 300 + 700 + 1500）。30 秒目标以新进程能正常启动、管道可用并及时应答为前提。首启找不到可执行文件时显示不可用，30 秒后允许按需再试。已连接后的重试不受该冷却限制。
- 只恢复通信。断线时拒绝未完成的请求，不重放、不重启 Agent、不恢复 CLI 会话。Job 关闭可能终止托管进程。窗口面板回到 L2 只读预览，旧缩略图 ID 失效。对仍属于原 PID 和宿主的窗口只还原独立窗口样式，不重新嵌入。L3 须手动点击「嵌入窗口」。侧栏「Agent 体检」显示连接状态，窗口面板和现有错误提示展示故障原因。

### 方法

```
hello            {protocol:{major,minor}}    → {ok, protocol, version?, pid?, code?, message?}
ping                                        → {ok, version, pid}
proc.launch      {exe,args,cwd,env}          → {pid}
job.attach       {pid}                       → {ok, alreadyAttached?}
proc.killTree    {pid}                       → {ok, via: "job"|"process"}
proc.release     {pid}                       → {ok, closed}
proc.state       {pid}                       → {alive, exitCode, memBytes, cpuSeconds}
proc.wait        {pid, timeoutMs?}           → 同上（超时返回 timedOut）
window.find      {pid}                       → {found, window:{hwnd,pid,title,rect,minimized}}
window.list      {pid}                       → {found, windows:[...]}
window.findByExe {exe}                       → 按可执行文件路径查找已运行窗口
window.dump                                  → 调试用：当前桌面可见窗口
window.focus     {hwnd}                      → {ok}
window.clientSize {hwnd}                     → {width, height}
window.embed     {parentHwnd,targetHwnd,x,y,width,height} → {ok, state:{originalParent,style,exstyle,rect}}
window.embedSetBounds  {targetHwnd,x,y,width,height} → {ok}
window.embedSetVisible {targetHwnd,visible}  → {ok}
window.detach    {targetHwnd}                → {ok}
window.restoreEmbed {targetHwnd,originalParent,style,exstyle,left,top,right,bottom} → {ok}
window.exists    {hwnd}                      → {exists}
window.overlayAttach {parentHwnd,targetHwnd,x,y,width,height} → {ok, state:{originalOwner,style,exstyle,rect}}
window.overlaySetBounds {targetHwnd,x,y,width,height} → {ok}
window.overlaySetVisible {targetHwnd,visible} → {ok}
window.overlayRaise {targetHwnd,topmost}  → {ok}
window.overlayDemote {targetHwnd,parentHwnd} → {ok}   （1.1：退出 TOPMOST 并压到 parentHwnd 之下）
window.overlayDetach {targetHwnd}         → {ok}
window.overlayRestore {targetHwnd,originalOwner,style,exstyle,left,top,right,bottom} → {ok}
thumb.bind       {parentHwnd,targetHwnd,x,y,width,height} → {id}
thumb.update     {id,x,y,width,height}       → {ok}
thumb.unbind     {id}                        → {ok}
```

### 缩略图实现

`DwmRegisterThumbnail` 要求目标窗口由调用进程拥有，因此 bridge 不能直接注册到 Electron
窗口上。bridge 创建自己的顶层浮层窗口（`WS_POPUP | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
| WS_EX_TRANSPARENT`），把缩略图投到浮层，再把浮层压在 parent 窗口上方。
坐标按 parent 客户区 → 屏幕坐标换算；parent 移动 / 缩放时由 Electron 调用 `thumb.update`。

## 构建

```bash
# 需要 Rust 1.100+ 与 VS2019 C++ 工具链
pnpm build:bridge
# 产物：native/agent-bridge/target/release/agent-bridge.exe
```

默认走官方 crates.io 源（`cargo build --release --locked`），所以干净的 CI runner 也能复现。
国内网络拉不动 crate 时，脚本会识别「网络不可达」并自动改用 rsproxy 镜像重试一次；
也可以显式指定：

```powershell
$env:AWP_CARGO_MIRROR = 'rsproxy'   # 或 'crates.io' 强制只用官方源
pnpm build:bridge
```

镜像的源替换写在 `.cargo/config.rsproxy.toml`（默认不启用），由 `scripts/build-bridge.mjs`
用 `--config` 按需注入。

开发时 Electron 会优先找 release，其次找 debug；两者都不存在时自动降级为
`taskkill /T /F` + 进程树快照（M1 的兜底逻辑）。

## 测试

```powershell
# 从仓库根目录运行。Node 使用替身，不依赖本地二进制。
pnpm test
cargo test --manifest-path native/agent-bridge/Cargo.toml --locked

# Windows 自动强杀实测，使用独占测试管道，仅终止脚本自己启动的子进程。
pnpm build:bridge
node --import ./tests/register.mjs scripts/smoke-bridge.mjs
```

冒烟脚本在强杀后不主动发 RPC，等待客户端自己重连，再验证新 PID、`ping` 和 `proc.state`。
GUI 回归另测子窗口与浮层两种模式，断线后切换会话、拖动主窗口均不得重新嵌入。
