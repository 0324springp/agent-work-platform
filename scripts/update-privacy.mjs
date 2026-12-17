#!/usr/bin/env node
/** node scripts/update-privacy.mjs 只更新标记间的四节，其余章节由维护者编辑。 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PRIVACY_COPY as copy, archiveSourcePatterns } from '../packages/core/src/privacy.ts'

export function renderPrivacyNotice(manifests) {
  const byAgent = new Map()
  for (const { agentName, pattern } of archiveSourcePatterns(manifests)) {
    if (!byAgent.has(agentName)) byAgent.set(agentName, [])
    byAgent.get(agentName).push('`' + pattern + '`')
  }
  const table = ['| Agent | 会话文件模式 |', '|---|---|']
  for (const [name, patterns] of byAgent) {
    table.push('| ' + name + ' | ' + patterns.join('<br>') + ' |')
  }
  return [
    '## ' + copy.readScopeTitle,
    copy.goal,
    copy.notice,
    table.join('\n'),
    copy.what,
    copy.snapshots,
    '## ' + copy.networkTitle,
    copy.stays,
    copy.network,
    '## ' + copy.thirdPartyTitle,
    copy.thirdParty,
    '## ' + copy.title + '：首次运行的告知与开关',
    '首次运行时，向导会显示这份告知。选择会被记住，你可以在 **设置 → 隐私** 里回看或修改。',
    '### ' + copy.choiceTitle,
    '- **' + copy.acceptLabel + '**',
    copy.onBehavior,
    '- **' + copy.declineLabel + '**',
    copy.offBehavior
  ].join('\n\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const agents = new URL('../packages/registry/agents/', import.meta.url)
  const manifests = readdirSync(agents).filter((name) => name.endsWith('.json')).sort()
    .map((name) => JSON.parse(readFileSync(new URL(name, agents), 'utf8')))
  const path = new URL('../PRIVACY.md', import.meta.url)
  const source = readFileSync(path, 'utf8')
  const start = '<!-- privacy-notice:start -->'
  const end = '<!-- privacy-notice:end -->'
  const from = source.indexOf(start)
  const to = source.indexOf(end)
  if (from < 0 || to <= from) throw new Error('PRIVACY.md 缺少生成区标记')
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const body = renderPrivacyNotice(manifests).replaceAll('\n', eol)
  writeFileSync(path, source.slice(0, from + start.length) + eol + body + eol + source.slice(to))
  console.log('已生成 PRIVACY.md 四节，读取模式 ' + archiveSourcePatterns(manifests).length + ' 条')
}
