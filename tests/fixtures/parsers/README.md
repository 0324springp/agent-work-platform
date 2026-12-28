# 解析回归样本集

这里放的是**我们自己构造的脱敏假数据**，不是任何真实用户的会话内容，也没有从网上
下载别人的会话文件。目的只有一个：上游 Agent 改格式时，能第一时间看出「我们的解析结果变了」。

## 目录

```
baseline.json        样本 → 期望解析结果（基线）
_edge/               跨 Agent 的极端输入（每个文本 parser 都要过一遍）
<agentId>/normal.*   该 Agent 的正常样本
<agentId>/malformed.* 该 Agent 的畸形样本
```

| Agent | 来源 | 样本格式 |
|---|---|---|
| claude-code / codex / gemini / copilot / pi / dsh / workbuddy / qoder / antigravity-cli / minimax-code-gui-jsonl / chatgpt-gui-rollout / kimi-code-cli | 文本 | JSONL |
| opencode / zcode | SQLite | 行快照 JSON（字段名对齐 `OpenCodeSessionRow` / `ZCodeSessionRow`） |
| antigravity-gui | SQLite | 行快照 JSON（`sessions` + `steps`，`metadata` / `step_payload` 是 protobuf blob 的 base64） |

## 怎么用

```powershell
pnpm test              # 跑全部用例；样本与基线不一致时打印逐字段差异
pnpm test:baselines    # 显式重新生成基线（改 parser 后先看 diff 再跑）
pnpm test:baselines -- --check   # 只比对不写入
```

基线**不会**在测试里被自动更新。改了 parser 之后测试会变红并打印差异，
确认差异是预期行为，再显式跑 `pnpm test:baselines`，把基线 diff 一起提交。

## 怎么给一个新 Agent 补样本

1. `packages/registry/agents/<agentId>.json` 登记 manifest（`discover[].parser` 指向 parser id）；
2. 写 parser（`packages/parsers/src/<agentId>.ts`），实现 `sniff` 与 `parse`；
3. 在 `packages/parsers/src/index.ts` 注册；
4. 在本目录下建 `<agentId>/` ，放 `normal.<ext>` 与 `malformed.<ext>` 两份样本；
5. 把新 Agent 加进 `tests/parser-fixtures.ts` 的 `TEXT_AGENTS` 或 `ROWS_AGENTS`；
6. 跑 `pnpm test:baselines` 生成基线，**人工看一遍 diff** 再提交；
7. 库类 Agent 还要在 `apps/desktop/src/main/archive/sources.ts` 的 `SQLITE_PARSERS` 登记。

## 写样本的规矩

- **脱敏**：假的路径（`D:/work/demo`）、假的名字、假的时间戳；不放任何真实会话正文。
- **畸形样本要覆盖这些类别**：截断的 JSON / 字段类型错乱 / 缺字段 / 多余字段 /
  时间戳异常 / 路径含非法字符 / 深层嵌套。
- **第一条必须是正常行**：否则解析器拿不到确定的时间戳，基线会变得不可复现。
- 样本里出现的时间戳必须是固定值（不要用「现在」）。
- **超大样本不进仓库**：超大文件与超大单行由 `tests/parser-limits.test.ts` 现造。

## 基线里记了什么

确定性摘要：会话 id / 标题 / 工作区 / 模型 / 起止时间 / token / 成本 / 事件条数 /
事件类型序列 / 工具名序列 / 失败类别 / 问题类别。

刻意**不记**：绝对路径、耗时、带本地化日期的回退标题（归一成 `<fallback>`）。
这三样会随机器或语言变，记进去基线就会一直飘。
