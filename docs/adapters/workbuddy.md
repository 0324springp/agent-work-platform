# WorkBuddy — 适配器笔记

## 结论

腾讯系 Electron 桌面应用（GUI）。**不能 PTY**。接入方式 = L1 监护 + 历史只读。
好消息：它把改动快照、产物索引、审计日志都落成了独立目录，是 M4 Diff 的优质数据源。

## 验证记录

```
%USERPROFILE%\.workbuddy\
 ├─ app\                     # Electron 程序本体（含 Crashpad）
 ├─ binaries\                # 自带 node 22.22 / python 环境
 ├─ workspace\sessions\<uuid>\
 │   ├─ modify_backup\       # 文件改动备份 ★
 │   ├─ .modify_backup_meta
 │   ├─ snapfile
 │   ├─ center.backup.lock
 │   └─ excluded_backup_roots.json
 ├─ changes-index\           # 改动索引 ★
 ├─ changes-detail\          # 改动明细 ★
 ├─ file-history\            # 文件历史 ★
 ├─ file-tree-manifests\
 ├─ artifact-index\          # 产物索引 ★
 ├─ audit-log\               # 审计日志
 ├─ .workbuddy-sqlite-migrations\   # → 主库是 SQLite
 ├─ blobs\ local_storage\
 ├─ connectors\ connectors-marketplace\
 ├─ extension-registry\ external-packages\ editor-sdk-sandbox-ws\
 ├─ claw-state\ automation-backups\
 ├─ clipboard-images\ inspiration\ logs\ cache\
 ├─ security\threat-database\*.db
 └─ appearance-resources\
```

（目录里出现的 `@tencent/slidep`、`skia-canvas` 说明内置了 canvas/渲染能力。）

## 接入策略

| 能力 | 方案 |
|---|---|
| 交互 | **无**，仅启动 / 聚焦 / 关闭 |
| 状态 | 进程存活 + `workspace/sessions` 目录 mtime 变化 |
| 历史 | 优先读 `audit-log` / `changes-index`；对话内容待定位（可能在 `local_storage` 或 sqlite 主库） |
| Diff | `modify_backup` + `changes-detail` + `file-history` |
| 窗口 | L2 DWM 缩略图 |

## 硬约束

- **只读**。其 SQLite 与 `local_storage` 在运行时有 WAL 锁，必须 `immutable=1` 或快照后读。
- `binaries/` 下是自带运行时（含 `node.exe`、Python、pymupdf 等），扫描/索引时必须排除。

## 待验证

- 主 SQLite 库的实际路径与表结构
- 对话内容存储位置（`local_storage` leveldb / sqlite / 单独 json）
- `audit-log` 的格式与时间粒度
- 是否有受支持的"导出"能力（若有则优先走官方导出）

## 任务

- [x] M2-1 定位对话存储：`~/.workbuddy/projects/<workspace>/<session>.jsonl`
- [x] M2-2 `parsers/workbuddy.ts`（从 system-reminder 提取 `<user_query>`）
- [ ] M3-1 安装探测（`%APPDATA%\WorkBuddy` + 注册表）
- [ ] M4-1 `modify_backup` → ChangeSet
