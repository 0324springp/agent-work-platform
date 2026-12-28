import { agentManifestSchema, type AgentManifest } from '@awp/core'
import pi from '../agents/pi.json'
import codex from '../agents/codex.json'
import opencode from '../agents/opencode.json'
import workbuddy from '../agents/workbuddy.json'
import qoder from '../agents/qoder.json'
import dsh from '../agents/dsh.json'
import zcode from '../agents/zcode.json'
import claudeCode from '../agents/claude-code.json'
import gemini from '../agents/gemini.json'
import copilot from '../agents/copilot.json'
import antigravityCli from '../agents/antigravity-cli.json'
import kimiCodeCli from '../agents/kimi-code-cli.json'
import kimiCodeGui from '../agents/kimi-code-gui.json'
import antigravityGui from '../agents/antigravity-gui.json'
import minimaxCodeGui from '../agents/minimax-code-gui.json'
import chatgptGui from '../agents/chatgpt-gui.json'

const sources: Array<{ id: string; raw: unknown }> = [
  { id: 'pi', raw: pi },
  { id: 'codex', raw: codex },
  { id: 'opencode', raw: opencode },
  { id: 'workbuddy', raw: workbuddy },
  { id: 'qoder', raw: qoder },
  { id: 'dsh', raw: dsh },
  { id: 'zcode', raw: zcode },
  { id: 'claude-code', raw: claudeCode },
  { id: 'gemini', raw: gemini },
  { id: 'copilot', raw: copilot },
  { id: 'antigravity-cli', raw: antigravityCli },
  { id: 'kimi-code-cli', raw: kimiCodeCli },
  { id: 'kimi-code-gui', raw: kimiCodeGui },
  { id: 'antigravity-gui', raw: antigravityGui },
  { id: 'minimax-code-gui', raw: minimaxCodeGui },
  { id: 'chatgpt-gui', raw: chatgptGui }
]

function parseManifest(id: string, raw: unknown): AgentManifest {
  const result = agentManifestSchema.safeParse(raw)
  if (!result.success) {
    throw new Error(`Agent manifest "${id}" 校验失败：${result.error.message}`)
  }
  return result.data
}

export const AGENT_MANIFESTS: AgentManifest[] = sources.map(({ id, raw }) => parseManifest(id, raw))

export function getManifest(id: string): AgentManifest | undefined {
  return AGENT_MANIFESTS.find((m) => m.id === id)
}
