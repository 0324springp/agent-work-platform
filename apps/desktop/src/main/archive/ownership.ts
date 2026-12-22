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
