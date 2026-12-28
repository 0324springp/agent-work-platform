import type { SessionParser } from './types'
import { piParser } from './pi'
import { codexParser } from './codex'
import { dshParser } from './dsh'
import { workbuddyParser } from './workbuddy'
import { qoderParser } from './qoder'
import { claudeCodeParser } from './claude-code'
import { geminiParser } from './gemini'
import { copilotParser } from './copilot'
import { antigravityCliParser } from './antigravity-cli'
import { minimaxCodeGuiJsonlParser } from './minimax-code-gui'
import { chatGptGuiRolloutParser } from './chatgpt-gui'
import { kimiCodeCliParser } from './kimi-code-cli'

export * from './types'
export * from './limits'
export * from './safe'
export * from './opencode'
export * from './zcode'
export * from './antigravity-gui'
export * from './minimax-code-gui'
export * from './chatgpt-gui'
export * from './kimi-code-cli'
export {
  piParser,
  codexParser,
  dshParser,
  workbuddyParser,
  qoderParser,
  claudeCodeParser,
  geminiParser,
  copilotParser,
  antigravityCliParser,
  minimaxCodeGuiJsonlParser,
  chatGptGuiRolloutParser,
  kimiCodeCliParser
}

const registry = new Map<string, SessionParser>()

export function registerParser(parser: SessionParser): void {
  registry.set(parser.id, parser)
}

export function getParser(id: string): SessionParser | undefined {
  return registry.get(id)
}

export function listParsers(): SessionParser[] {
  return [...registry.values()]
}

/** 按文件内容自动嗅探（manifest 没写 parser 或新格式出现时使用） */
export function sniffParser(
  text: string,
  sourcePath: string
): { parser: SessionParser; confidence: number } | null {
  let best: { parser: SessionParser; confidence: number } | null = null
  for (const parser of registry.values()) {
    const confidence = parser.sniff({ text, sourcePath })
    if (confidence > 0 && (!best || confidence > best.confidence)) {
      best = { parser, confidence }
    }
  }
  return best
}

for (const parser of [
  piParser,
  codexParser,
  dshParser,
  workbuddyParser,
  qoderParser,
  claudeCodeParser,
  geminiParser,
  copilotParser,
  antigravityCliParser,
  minimaxCodeGuiJsonlParser,
  chatGptGuiRolloutParser,
  kimiCodeCliParser
]) {
  registerParser(parser)
}
