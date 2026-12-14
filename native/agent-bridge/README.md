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

```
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
# 启动 bridge
.\target\debug\agent-bridge.exe

# 另开终端，用 Node 连命名管道，先发 ping
```

`ping`、`proc.launch` → `proc.state` → `proc.killTree`、`job.attach`、`window.find`、
`thumb.bind/update/unbind`、窗口嵌入 / 还原、`window.exists` 均已验证通过。
