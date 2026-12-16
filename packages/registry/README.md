# packages/registry —— Agent 注册表

这里是 **Agent 的声明式数据层**：每个 Agent 一份 manifest（怎么探测、怎么跑），
外加**安装指引**（官方安装页链接 + 可复制命令）与**演示模式数据**。

| 文件 | 内容 | 谁在用 |
|---|---|---|
| `agents/<id>.json` | manifest：可执行文件、会话文件位置、窗口特征、探测路径 | 主进程探测与归档 |
| `src/index.ts` | manifest 的装载与 zod 校验 | 主进程 |
| `src/install-guides.ts` | **安装指引**：官方安装页链接 + 可复制安装命令 | 首次运行向导、Agent 体检页 |
| `src/demo.ts` | 演示模式的桩 Agent 与样例 diff | 首次运行向导 |

## 新增一个 Agent 要改哪里

1. **加 manifest**：在 `agents/` 下新建 `<id>.json`，写清 `executables` / `discover.globs` / `installHints` / `window` 等字段；
   然后在 `src/index.ts` 里 `import` 并登记进 `sources` 数组（漏登记不会编译失败，但也不会被探测到）。
2. **加安装指引**：在 `src/install-guides.ts` 的 `INSTALL_GUIDES` 里补一条，**必须**包含：
   - `officialUrl`：官方安装 / 下载说明页（只给官方域名，不要给教程站、镜像站）；
   - `commands`：可复制的安装命令（CLI 给安装命令，桌面应用给官方安装包直链或官方下载页）；
   - `verified` / `verifiedAt`：是否已对着官方文档核对过、核对日期；
   - `notes`：前置条件（Node 版本、是否要管理员权限、Windows 注意事项）。
3. **跑测试**：`pnpm test` 里有断言替你把关 —— `tests/install-guides.test.ts` 要求
   **manifest 里登记的 Agent 必须都有安装指引**，且每条指引都得有官方链接与至少一条可复制命令。

## 安装指引的硬规矩

- **不自动下载、不自动执行任何第三方软件**：这里存的只是给人看的文本 ——
  链接由用户自己点开，命令由用户自己复制到终端里跑（许可与供应链风险，已定的范围决策）。
- **以官方文档为准**：命令与链接要逐条核对；核对不到就只给官方链接并把 `verified` 标成 `false`，
  界面会显示「未验证」——**不要把没核对过的命令当成事实给用户**。
- **桌面应用通常没有命令行安装**：给官方下载页链接或官方安装包直链，并在 `notes` 里写清系统要求；
  直链带版本号时要注明版本并同时给官网首页（版本会过期）。
- **改动后要更新核对日期**：上游改了安装方式时，`verifiedAt` 与 `notes` 一起更新，别只改命令。
