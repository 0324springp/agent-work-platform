# ZCode — 适配器笔记

## 结论

Electron 桌面应用（GUI），按与 Qoder / WorkBuddy 相同的 **`control: window`** 模式接入：
L1 进程监护 / 窗口接管 / 聚焦，L2 DWM 缩略图，L3 实验窗口嵌入。
历史归档走 **SQLite 适配器**（`~/.zcode/cli/db/db.sqlite`），不走文本 parser。

## 验证记录

```
<ZCode 安装目录>\ZCode.exe        # 示例安装路径
~/.zcode/                          # CLI / workspace / rollout 数据
%APPDATA%\ZCode\                   # Electron userData（session / rum）
```

- 注册表：`packages/registry/agents/zcode.json`
- 启动路径探测：manifest 只保留通用目录（`%LOCALAPPDATA%/Programs/ZCode`、
  `C:/Program Files/ZCode`）；实际安装位置由注册表 App Paths / 卸载项 / 开始菜单
  快捷方式扫描得到，换机器无需改配置
- 窗口匹配：`processNames: ["ZCode"]`，标题包含 `ZCode`

## 接入方式

| 能力 | 实现 |
|---|---|
| 启动 | `bridge.proc.launch` + Job Object |
| 接管 | `window.findByExe(ZCode.exe)` |
| 聚焦 | `window.focus` |
| 缩略图 | `thumb.bind/update/unbind` |
| 嵌入（实验） | `window.embed/detach` |
| 历史归档 | `archive/zcode.ts` 只读 `cli/db/db.sqlite` |

## 历史归档（M2）

数据源：`%USERPROFILE%/.zcode/cli/db/db.sqlite`（约 14 MB）。

结构与 OpenCode 同源：

| 表 | 用途 |
|---|---|
| `session` | 会话标题、`directory`、创建 / 更新时间 |
| `message` | `data` JSON：role、time、modelId / providerId、tokens、cost、semantics |
| `part` | `data` JSON：`text` / `reasoning` / `tool` / `timeline` / `step-*` |
| `model_usage` | 按请求累计 input / output tokens，按 session 汇总 |
| `session_entry` | 运行时事件，`runtime/workspace_checkpoint` 保留文件快照引用（留 M4） |

归一化规则：

- 跳过 `synthetic = true` 或 `semantics.transcriptVisibility = hidden` 的消息
  （环境注入、system reminder、插件引用等）
- `user` 消息合并可见的 `text` part；`assistant` 依次产出 text / reasoning / tool
- `tool` → `tool_call` + `tool_result`（`state.output` 或 `state.error`）；
  Write / Edit / MultiEdit / Patch 等额外产出 `file_edit`
- token 取 `model_usage` 汇总；model 取首条 assistant 消息的 `providerId/modelId`
- `cli/rollout/*.jsonl` 是原始 model IO（单文件最大约 44 MB），**不归档**；
  `cli/artifacts` 是工具输出附件，DB 内联文本已足够，附件暂不建索引

## 待验证 / 后续

- ZCode 的登录 / 首次启动引导窗口是否会被 `window.findByExe` 误选为主窗口
- 嵌入模式下的输入法 / 快捷键 / 模态框行为（键盘输入已修复）
- DB 内联工具输出被截断时，按 `metadata.serialization.artifact` 回读 `cli/artifacts`
