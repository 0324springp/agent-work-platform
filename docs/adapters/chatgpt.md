# ChatGPT GUI — 适配器笔记

## 结论

ChatGPT 桌面端是 **Microsoft Store / MSIX 包**（`OpenAI.Codex`，Appx 显示名 `ChatGPT`），
按与 ZCode / Qoder 相同的 **`control: window`** 模式接入：L1 进程监护 / 窗口接管 / 聚焦，
L2 DWM 缩略图，L3 实验窗口嵌入。历史归档走 **SQLite 适配器**（`~/.codex/state_5.sqlite`）
加压缩 rollout（`.jsonl.zst`）。

## 与其它 GUI 条目的关键差异：应用执行别名不是可执行文件

Store 应用在 `%LOCALAPPDATA%\Microsoft\WindowsApps` 下只留**应用执行别名**：
一个 0 字节的 reparse point，指向受保护包目录里的真实 exe。

```
%LOCALAPPDATA%\Microsoft\WindowsApps\OpenAI.Codex_2p2nqsd0c76g0\chatgpt-desktop.exe
    -> C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe
```

把别名当普通 exe 会同时坏在三处（本机实测）：

| 环节 | 现象 |
|---|---|
| 探测 | `stat` 跟随 reparse 抛 **EACCES**，`existsSync` 直接返回 false → 按文件探测根本找不到 |
| 启动 | 已有实例时 `CreateProcess` 别名只拿到一个**秒退的转发壳** pid（`alive:false`、无窗口） |
| 窗口匹配 | `window.findByExe` 按完整路径、再按文件名匹配；真实进程叫 `ChatGPT.exe`，与别名 `chatgpt-desktop.exe` 对不上 |

## 接入方式

| 能力 | 实现 |
|---|---|
| 探测 | `apps/desktop/src/main/agents/msix.ts`：`Get-AppxPackage` 解析包信息；别名目录反查作为免 PowerShell 的快速路径 |
| 启动 | `bridge.proc.launch` 真实 exe；失败时回退 `explorer.exe shell:AppsFolder\<AUMID>` 包激活 |
| 接管 | `window.findByExe(<包内真实 exe>)` |
| 重绑定 | launcher 转发后按同一真实 exe 路径重绑定（`REBIND_GRACE` 20s 宽限期） |
| 缩略图 | `thumb.bind/update/unbind` |
| 嵌入（实验） | `window.embed/detach` |
| 历史归档 | `packages/parsers/src/chatgpt-gui.ts` 只读 `~/.codex/state_5.sqlite` 与压缩 rollout |

## manifest 约定

- `executables: ["ChatGPT.exe"]` —— 真实 exe 名，不再写别名
- `installHints.appPaths: []`，`registryNames: ["ChatGPT"]` —— Appx 显示名
- `msix.packageNames: ["OpenAI.Codex"]` + `msix.appId: "App"` + 
  `msix.packageFamilyNames: ["OpenAI.Codex_2p2nqsd0c76g0"]`（别名目录与 AUMID 都靠它）
- `window.processNames: ["ChatGPT"]` —— 真实进程名

## 实机验收

```
node scripts/smoke-chatgpt-gui.mjs --port 9231
```

脚本自己拉起真实 Electron（独立 `--user-data-dir` 与独立 bridge 管道），通过 CDP 驱动
渲染层走 preload → IPC → 主进程 → agent-bridge 的真实链路，验证：

1. 探测结果指向包目录里的真实 exe，并标注包形态；
2. 启动路径能拿到真实 pid / hwnd / 窗口标题，停止会话会收掉自己拉起的进程；
3. 接管路径能接管用户先打开的窗口，且停止会话**不**误杀用户进程。

## 待验证 / 后续

- 嵌入模式下 ChatGPT（Chromium 内核）的输入法 / 快捷键 / 模态框行为
- 包升级后包目录路径变化：探测缓存按「文件是否还在」自动失效重解析
- 其它 Store 应用（若将来接入）可复用同一套 `msix` 解析，但需各自的包名与 AppId