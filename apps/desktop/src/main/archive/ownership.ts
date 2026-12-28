/**
 * 归档归属规则（接管已下线的 minimax-code / chatgpt 条目后重算）。
 *
 * 背景：原先 minimax-code 与 chatgpt 两个条目各自读一份来源，GUI 条目按
 * 「对方已经覆盖就跳过」来避免重复。这套规则建立在「对方条目还在」的前提上；
 * 条目下线后必须重算，否则会落到两个极端：
 *   · 漏归档 —— 来源没人读，历史会话直接读不到；
 *   · 重复归档 —— 同一段历史在归档里进两次。
 *
 * 这里只放**纯判定**：不碰数据库、不自己读文件，「文件在不在」由调用方用
 * 注入的 exists 判定，方便测试直接验证规则本身。
 *
 * 最终依据（两个条目各自只有这一个归属者）：
 *
 * MiniMax Code GUI（minimax-code-gui）
 *   · 会话有 ~/.minimax/v2/sessions/<history_relative_dir>/messages.jsonl
 *     → 归 JSONL 源（minimax-code-gui-jsonl）。JSONL 里事件更全：工具结果、
 *       思考、用量与成本都在这里。
 *   · 没有 JSONL、只在桌面端会话库里 → 归 SQLite 源（minimax-code-gui）。
 *   · 两种源的归档 id 统一为 minimax-code-gui:<session_id>，本机实测
 *     JSONL 路径解码出的 session_id 与 SQLite 的 session_id 完全一致。
 *
 * Kimi（Kimi Code CLI / Kimi Code 桌面端）
 *   · CLI 与桌面端共用 %USERPROFILE%/.kimi-code，一个会话只有一份正文：
 *     sessions/<工作区slug>/<sessionId>/agents/main/wire.jsonl。
 *   · 归属按同目录上一层 state.json 的 clientKind 判定（cli → CLI 条目，
 *     desktop → 桌面端条目），判据缺失时兜底归 CLI 条目。
 *   · 桌面端条目接入历史源时必须按同一套判据过滤，否则同一会话进两份。
 *
 * ChatGPT GUI（chatgpt-gui）
 *   · 线程在本地有 rollout 文件 → 归 rollout 源。未压缩的 .jsonl 归 Codex CLI
 *     条目（codex），压缩的 .jsonl.zst 归 ChatGPT GUI 条目（chatgpt-gui-rollout）；
 *     两边按扩展名分流，不重叠。
 *   · 线程本地没有 rollout 文件 → 归 SQLite 源（chatgpt-gui 读 state_5.sqlite
 *     与伴随库 thread_history_1.sqlite）。
 *   · 判定 rollout 的依据有两层：线程自己记的 rollout_path（含 .jsonl / .jsonl.zst
 *     两种落盘形态），以及 ~/.codex 下 rollout 文件名里的线程 id（防 rollout_path
 *     过期或为空导致同一对话进两次）。
 */
import { dirname, join } from 'node:path'

/** 一段历史的归属来源 */
export type ArchiveOwner = 'jsonl' | 'sqlite' | 'rollout'

/**
 * MiniMax Code 的会话日志根目录。
 * runtime-state.sqlite 位于 <v2>/sqlite/，会话 JSONL 位于 <v2>/sessions/。
 */
export function miniMaxSessionsRoot(dbPath: string): string {
  return join(dirname(dirname(dbPath)), 'sessions')
}

/**
 * MiniMax Code 会话归属：已有 messages.jsonl 归 JSONL 源，否则归 SQLite 源。
 */
export function resolveMiniMaxSessionOwner(
  dbPath: string,
  historyRelativeDir: string | null | undefined,
  exists: (path: string) => boolean
): ArchiveOwner {
  const relative = historyRelativeDir?.trim()
  if (!relative) return 'sqlite'
  const jsonl = join(miniMaxSessionsRoot(dbPath), relative, 'messages.jsonl')
  return exists(jsonl) ? 'jsonl' : 'sqlite'
}

/** 去掉 Windows 长路径前缀 \\?\ */
export function stripLongPathPrefix(value: string): string {
  return value.replace(/^\\\\\?\\/, '')
}

/** rollout 文件名里带线程 uuid：rollout-<时间>-<uuid>.jsonl[.zst] */
const ROLLOUT_THREAD_ID =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i

/** 从 rollout 文件名里取线程 id（取不到返回 null） */
export function rolloutThreadIdFromFileName(fileName: string): string | null {
  const match = fileName.match(ROLLOUT_THREAD_ID)
  return match ? match[1].toLowerCase() : null
}

/**
 * ChatGPT / Codex 线程归属：本地有 rollout 文件归 rollout 源，否则归 SQLite 源。
 *
 * rolloutThreadIds 是 ~/.codex 下所有 rollout 文件名里的线程 id 集合，
 * 用来兜住「线程没记 rollout_path（或路径已过期）但 rollout 文件确实在」的情况。
 */
export function resolveChatGptThreadOwner(
  thread: { id: string; rollout_path?: string | null },
  exists: (path: string) => boolean,
  rolloutThreadIds: ReadonlySet<string> = new Set<string>()
): ArchiveOwner {
  const raw = thread.rollout_path?.trim()
  if (raw) {
    const path = stripLongPathPrefix(raw)
    if (exists(path)) return 'rollout'
    if (exists(`${path}.zst`)) return 'rollout'
    if (exists(path.replace(/\.jsonl$/i, '.jsonl.zst'))) return 'rollout'
  }
  if (rolloutThreadIds.has(thread.id.toLowerCase())) return 'rollout'
  return 'sqlite'
}

/**
 * Kimi（Kimi Code CLI / Kimi Code 桌面端）的归档归属。
 *
 * 本机实测（%USERPROFILE%/.kimi-code，CLI 与桌面端共用同一套数据目录）：
 *   · 一个会话只有一份正文：sessions/<工作区slug>/<sessionId>/agents/main/wire.jsonl，
 *     用户发言、助手正文、思考、工具调用与工具结果都在这一个文件里；
 *   · 桌面端**没有**另一份独立的历史文件 —— 桌面端建的会话正文同样落在 wire.jsonl；
 *   · 会话元数据在正文同目录的上一层 state.json：clientKind 记「谁建的会话」
 *     （cli / desktop），visibility 记「哪些客户端能看到这个会话」。
 *
 * 由此得出归属规则：一个 Kimi 会话在归档里只能有一条记录，只能有一个条目拥有。
 *
 *   · clientKind=desktop → 归属桌面端条目（kimi-code-gui）
 *   · clientKind=cli     → 归属 CLI 条目（kimi-code-cli）
 *   · 判据缺失 / 异常     → 兜底归 CLI 条目
 *
 * 为什么这么判：CLI 与桌面端写的是同一份正文，区分归属的唯一依据是
 * 「这个会话是谁建的」—— clientKind 是创建方，visibility 是可见方集合。
 * 本机三份样本里 CLI 建的会话 visibility 只含 cli、桌面端建的含 desktop，
 * 所以 clientKind 缺失时可以用 visibility 兜底；两个字段都不可用时宁可
 * 留在 CLI 条目这边（保持现状、不丢历史），也不能两边都当成自己的 ——
 * 那正是「同一段历史归档两次」。
 *
 * 桌面端条目以后接入历史源时必须遵守（写在这里，免得下次接的时候再撞车）：
 *   1. 只归档归属自己的会话（clientKind=desktop）；clientKind=cli 的一律跳过；
 *   2. 判据读不到（state.json 缺失 / 损坏）的会话一律跳过，不要当成自己的；
 *   3. 归档 id 落在 kimi-code-gui 命名空间（kimi-code-gui:<sessionId>），
 *      与 CLI 条目的 kimi-code-cli:<sessionId> 分开，两边才不会互相覆盖；
 *   4. 接管时要删掉 CLI 条目为同一会话留下的旧记录，否则同一会话在历史里出现两条；
 *   5. 归属交接会改变归档标识，配套递增归档版本号整批重导，旧记录才不会留在库里。
 *
 * 交接的前提：桌面端条目得**真能拿到**这些会话，否则让出去就等于
 * 这段历史两边都不归档（历史凭空消失，比归档两次更糟）。
 *   · 归档来源发现按**文件路径**去重：同一个文件只归先登记者。注册表里
 *     CLI 条目排在桌面端条目前面，所以桌面端条目再登记同一份 wire.jsonl
 *     也拿不到文件 —— 这种情况下 CLI 条目必须继续归档，归属不许交接。
 *   · 只有桌面端条目登记了**不指向正文**的历史源（例如桌面端会话索引库
 *     session-index-v5.sqlite）时，它才能独立枚举出这些会话并归档，
 *     这时归属才允许交接。判定见 ./kimi.ts。
 *   · 交接前 CLI 条目不会删自己留下的旧记录（宁可让会话暂时留在 CLI 名下，
 *     也不能让会话凭空消失），所以桌面端条目接管后必须做上面第 4 条。
 */

/** Kimi 会话的归属条目 */
export type KimiArchiveOwner = 'kimi-code-cli' | 'kimi-code-gui'

/** Kimi 两个条目的 id */
export const KIMI_CLI_AGENT_ID = 'kimi-code-cli'
export const KIMI_GUI_AGENT_ID = 'kimi-code-gui'

/** Kimi 会话正文的文件名（CLI 与桌面端共用的那一份） */
export const KIMI_BODY_FILE = 'wire.jsonl'

/** state.json 里与归属有关的字段（其余字段与归属无关，不看） */
export interface KimiSessionMeta {
  clientKind?: unknown
  visibility?: unknown
}

/**
 * Kimi 会话归属：clientKind 优先，visibility 兜底，都不可用则归 CLI 条目。
 *
 * clientKind 与 visibility 冲突时以 clientKind 为准：它记的是创建方，
 * 而 visibility 只是「谁能看到」（本机样本里桌面端会话是 desktop+cli，
 * CLI 会话只有 cli），用创建方判断归属才不会把 CLI 建的会话判给桌面端。
 */
export function resolveKimiSessionOwner(
  meta: KimiSessionMeta | null | undefined
): KimiArchiveOwner {
  const clientKind =
    typeof meta?.clientKind === 'string' ? meta.clientKind.trim().toLowerCase() : ''
  if (clientKind === 'desktop') return KIMI_GUI_AGENT_ID
  if (clientKind === 'cli') return KIMI_CLI_AGENT_ID
  const visibility = Array.isArray(meta?.visibility)
    ? meta.visibility
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().toLowerCase())
    : []
  if (visibility.includes('desktop')) return KIMI_GUI_AGENT_ID
  if (visibility.includes('cli')) return KIMI_CLI_AGENT_ID
  return KIMI_CLI_AGENT_ID
}

/** 归属判定的输入 */
export interface KimiArchiveDecision {
  /** 这个会话的归属条目 */
  owner: KimiArchiveOwner
  /** 现在在归档这一侧的条目 id */
  readerAgentId: string
  /**
   * 桌面端条目能不能真的接管这些会话：它有没有登记**不与 CLI 条目抢
   * 同一份正文**的历史源。抢同一份正文时它永远拿不到文件（发现层按
   * 文件路径去重），交接过去只会让这段历史两边都没有。
   */
  desktopEntryCanTakeOver: boolean
}

/**
 * 当前这一侧要不要归档这个 Kimi 会话。
 *
 * 读者就是归属方 → 归档。
 * 读者不是归属方 → 跳过（这是「同一段历史归档两次」的唯一防线）。
 *
 * 唯一的例外：会话归桌面端、但桌面端条目还拿不到这些会话时，跳过就等于
 * 这段历史凭空消失，所以先由 CLI 条目兜住；等桌面端条目真的能接管
 * （它有了自己的历史源），这条例外自动消失，CLI 条目把会话让出去。
 */
export function shouldArchiveKimiSession(input: KimiArchiveDecision): boolean {
  const { owner, readerAgentId, desktopEntryCanTakeOver } = input
  if (readerAgentId === owner) return true
  if (owner === KIMI_CLI_AGENT_ID) return false
  return !desktopEntryCanTakeOver
}

/** Kimi 正文文件：sessions/<工作区slug>/<sessionId>/agents/main/wire.jsonl */
const KIMI_WIRE_FILE =
  /[/\\]sessions[/\\][^/\\]+[/\\][^/\\]+[/\\]agents[/\\]main[/\\]wire\.jsonl$/i

/** 这个文件是不是 Kimi 的会话正文 */
export function isKimiWireSourcePath(sourcePath: string): boolean {
  return KIMI_WIRE_FILE.test(sourcePath)
}

/** 会话元数据 state.json（正文同目录的上一层） */
export function kimiSessionStatePath(wirePath: string): string {
  return join(dirname(dirname(dirname(wirePath))), 'state.json')
}

/**
 * 从正文路径取会话 id：
 * sessions/<工作区slug>/<sessionId>/agents/main/wire.jsonl → <sessionId>
 */
export function kimiSessionIdFromWirePath(wirePath: string): string | null {
  const match = wirePath
    .replace(/\\/g, '/')
    .match(/\/sessions\/[^/]+\/([^/]+)\/agents\/main\/wire\.jsonl$/)
  return match ? match[1] : null
}
