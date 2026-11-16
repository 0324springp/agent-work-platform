# Qoder — 适配器笔记

## 结论

GUI（Electron）。会话存储**尚未定位**，是 M2 里唯一需要靠嗅探器解决的未知格式。

## 验证记录

```
%USERPROFILE%\.qoder\
 ├─ settings.json
 └─ browser-connector\hosts\<hash>\Qoder Browser Connector.exe

%USERPROFILE%\.qoder-cli\ai-stats\
%USERPROFILE%\.qoder-cn\                    # 目录存在（未展开）

%APPDATA%\Qoder\                            # Electron userData，最可能有会话数据
%APPDATA%\com.qodercn.app.stable\           # 另一套 productName 的 userData
```

## 接入策略

1. 先用嗅探器扫 `%APPDATA%\Qoder` 与 `%APPDATA%\com.qodercn.app.stable`：
   - `User\globalStorage\**`（通常为 leveldb）
   - `User\workspaceStorage\<hash>\**`
   - 任何 `*.db` / `*.sqlite` / `*.json` / `*.log`
   - `IndexedDB\**`
2. 若对话在 leveldb（Chrome LevelDB），需要一个只读 leveldb 读取器；优先级低，
   可先只做"会话列表 + 时间 + 工作区"这类轻量事实。
3. `~/.qoder-cli/ai-stats` 可能存在 token/用量统计 → 直接吃进来做成本归一。

## 待验证

- 会话数据的真实落点与格式
- 是否有官方 CLI / 本地 API
- 账号体系（`.qoder-accounts.cn.json` 在 dsh 下出现过，说明可能有账号池概念）

## 任务

- [x] M2-1 嗅探定位：会话在 `~/.qoder-cn/projects/<workspace>/*.jsonl`
- [x] M2-2 `parsers/qoder.ts`（Claude Code 式 user / assistant / tool_use / tool_result）
- [ ] M3-1 安装探测（`%APPDATA%\Qoder` 存在即视为已安装）
