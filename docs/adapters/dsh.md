# deepseekHarness (dsh) — 适配器笔记

## 结论

Electron 桌面应用（`~/.dsh/profiles/desktop` 下有完整 `node_modules` 与插件）。
会话目录结构与 **pi 完全同源**（同样的 workspace-slug 约定），因此 normalizer 大概率可以复用。

⚠️ 注意：`~/.dsh` 顶层出现 `settings.yaml`、`.credentials.yaml`、`.qoder-accounts.cn.json`、
`.workbuddy-pool.cn.json`、`.workbuddy-roster-seen.cn.json` —— 说明 dsh 自身可能是**多 Agent
聚合客户端**，与本项目定位存在重叠。接入前需确认它是否是"另一个工作台"，避免重复造轮子。

## 验证记录

```
%USERPROFILE%\.dsh\
 ├─ sessions\<workspace-slug>\      # 与 pi 同格式 slug 目录 ★
 ├─ storages\
 │   ├─ session_projcache\
 │   ├─ session_projcache - <...>.json   (≈3.4 KB)
 │   └─ workspace.json                   (≈1.9 KB)
 ├─ profiles\desktop\node_modules\  # Electron + dsh-better-sidebar 等插件
 ├─ .agent-presets\
 ├─ cache\
 ├─ workbuddy-vault\
 ├─ .anonymous-user-id
 ├─ .credentials.yaml
 ├─ settings.yaml
 ├─ .qoder-accounts.cn.json
 ├─ .qoder-auto-checkin.cn.json
 ├─ .qoder-pool.cn.json
 ├─ .workbuddy-*.json
 └─ .workbuddy-device*.json
```

已观察到的 slug 示例：

```
--D-Backup-Documents-deepseek-harness-default-workspace--
--D-code-dandan_01--
--D-work-code-my-project-my-project--
```

## 接入策略

- 交互：L1 监护 + L2 缩略图（GUI）
- 历史：`sessions/**` 按 pi 的 normalizer 处理，先验证文件格式是否一致
- 额外：`storages/workspace.json` 可能直接给出工作区清单，可省去 slug 反解

## 待验证

- `sessions/<slug>/` 下文件名与内容是否与 `~/.pi` 同构
- `storages/session_projcache` 是缓存还是索引（若是索引可加速导入）
- `.credentials.yaml` 等含敏感凭据 → **永不读取、永不展示**

## 任务

- [x] M2-1 对比 dsh 与 pi 的会话文件头（v4 已改用多帧 zstd）
- [x] M2-2 独立实现 `parsers/dsh.ts`（解压逻辑在 `archive/zstd.ts`）
- [ ] M3-1 安装探测
- [ ] 确认与本品重叠度，必要时调整定位
