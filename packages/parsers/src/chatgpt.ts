import { createCodexRolloutParser } from './codex'

/**
 * ChatGPT（桌面端 Codex 模式）与 Codex CLI / IDE 共用 ~/.codex 本地 rollout。
 * 这里只接压缩后的 .jsonl.zst（Codex CLI 的 manifest 覆盖未压缩 .jsonl，避免重复归属）；
 * 普通 ChatGPT 网页/桌面聊天在云端，本地浏览器缓存不属于可归档的会话正文。
 */
export const chatgptParser = createCodexRolloutParser({
  id: 'chatgpt',
  agentId: 'chatgpt',
  fallbackLabel: 'ChatGPT',
  acceptPath: (sourcePath) => /\.(?:jsonl|jsonl\.zst|jsonl\.zstd)$/i.test(sourcePath)
})
