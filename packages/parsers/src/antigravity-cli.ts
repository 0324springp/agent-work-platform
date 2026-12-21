import { createAntigravityParser } from './antigravity-base'

/** Antigravity CLI：~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl */
export const antigravityCliParser = createAntigravityParser({
  id: 'antigravity-cli',
  agentId: 'antigravity-cli',
  fallbackLabel: 'Antigravity CLI'
})
