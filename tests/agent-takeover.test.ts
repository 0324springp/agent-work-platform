import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { getParser, parseFile } from '../packages/parsers/src/index'
import { INSTALL_GUIDES, getInstallGuide, listInstallGuides } from '../packages/registry/src/install-guides'
import { archiveSourcePatterns } from '../packages/core/src/privacy'
import type { AgentManifest } from '../packages/core/src/types'
import {
  miniMaxSessionsRoot,
  resolveChatGptThreadOwner,
  resolveMiniMaxSessionOwner,
  rolloutThreadIdFromFileName
} from '../apps/desktop/src/main/archive/ownership'
import {
  parseMiniMaxGuiSession,
  type MiniMaxGuiMessageRow,
  type MiniMaxGuiSessionRow
} from '../packages/parsers/src/minimax-code-gui'

/**
 * minimax-code / chatgpt 两个 CLI 条目下线后的接管回归。
 *
 * 这组用例盯住三件事：
 *   1. 两个条目在注册表 / 安装指引 / 隐私读取范围表里彻底消失；
 *   2. 它们的来源没有跟着消失 —— 由对应的 GUI 条目接管并能真的解析出会话；
 *   3. 归属不重不漏：同一段历史只会归一个来源，归档 id 也不会撞成两条。
 */

const AGENTS_DIR = fileURLToPath(new URL('../packages/registry/agents/', import.meta.url))

/** registry 里登记的全部 manifest（直接从目录读，避免 JSON import 属性问题） */
const MANIFESTS: AgentManifest[] = readdirSync(AGENTS_DIR)
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map(
    (name) =>
      JSON.parse(readFileSync(join(AGENTS_DIR, name), 'utf8')) as AgentManifest
  )

function findManifest(id: string): AgentManifest | undefined {
  return MANIFESTS.find((manifest) => manifest.id === id)
}

function readJson(rel: string): any {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL('../' + rel, import.meta.url)), 'utf8')
  )
}

const PRIVACY_MD = readFileSync(
  fileURLToPath(new URL('../PRIVACY.md', import.meta.url)),
  'utf8'
)

/** 隐私读取范围表里的 Agent 列 */
function privacyAgentNames(): string[] {
  return PRIVACY_MD.split(/\r?\n/)
    .filter((line) => line.startsWith('| '))
    .map((line) => line.split('|')[1]?.trim() ?? '')
    .filter((name) => name && name !== 'Agent' && !name.startsWith('---'))
}

test('两个 CLI 条目在注册表、安装指引、隐私读取范围表里彻底消失', () => {
  for (const id of ['minimax-code', 'chatgpt']) {
    assert.equal(
      existsSync(join(AGENTS_DIR, id + '.json')),
      false,
      id + ' 的 manifest 必须删除'
    )
    assert.equal(findManifest(id), undefined, id + ' 必须不在注册表里')
    assert.equal(getInstallGuide(id), null, id + ' 必须不在安装指引里')
    assert.equal(id in INSTALL_GUIDES, false, id + ' 必须不在 INSTALL_GUIDES 里')
    assert.equal(
      archiveSourcePatterns(MANIFESTS).some((item) => item.agentId === id),
      false,
      id + ' 必须不在隐私读取范围表里'
    )
  }
  assert.equal(
    listInstallGuides().length,
    MANIFESTS.length,
    '安装指引必须与注册表条目一一对应'
  )
  const names = privacyAgentNames()
  // GUI 条目已去掉「GUI」后缀，确保没有重复条目（只出现一次）
  assert.equal(names.filter((n) => n === 'MiniMax Code').length, 1, 'PRIVACY.md 中 MiniMax Code 应有且只有一条')
  assert.equal(names.filter((n) => n === 'ChatGPT').length, 1, 'PRIVACY.md 中 ChatGPT 应有且只有一条')
  assert.ok(!names.includes('MiniMax Code GUI'), 'PRIVACY.md 不应再保留 MiniMax Code GUI 后缀')
  assert.ok(!names.includes('ChatGPT GUI'), 'PRIVACY.md 不应再保留 ChatGPT GUI 后缀')
})

test('GUI 条目接管原 CLI 条目的来源：discover、解析器与读取范围表三处对齐', () => {
  const minimax = findManifest('minimax-code-gui')
  assert.ok(minimax)
  const minimaxJsonl = minimax.discover.find(
    (source) => source.parser === 'minimax-code-gui-jsonl'
  )
  assert.ok(minimaxJsonl, 'MiniMax Code GUI 必须登记会话日志来源')
  assert.ok(
    minimaxJsonl.globs.includes('%USERPROFILE%/.minimax/v2/sessions/**/messages.jsonl'),
    'MiniMax Code GUI 接管的是原 minimax-code 条目的会话日志'
  )
  const minimaxParser = getParser('minimax-code-gui-jsonl')
  assert.ok(minimaxParser, '接管后的 MiniMax JSONL 解析器必须注册')
  assert.equal(minimaxParser.agentId, 'minimax-code-gui')

  const chatgpt = findManifest('chatgpt-gui')
  assert.ok(chatgpt)
  const chatgptRollout = chatgpt.discover.find(
    (source) => source.parser === 'chatgpt-gui-rollout'
  )
  assert.ok(chatgptRollout, 'ChatGPT GUI 必须登记压缩 rollout 来源')
  assert.ok(
    chatgptRollout.globs.includes('%USERPROFILE%/.codex/sessions/**/*.jsonl.zst'),
    'ChatGPT GUI 接管的是原 chatgpt 条目的压缩 rollout'
  )
  assert.ok(
    chatgptRollout.globs.includes(
      '%USERPROFILE%/.codex/archived_sessions/**/*.jsonl.zst'
    ),
    '归档目录下的压缩 rollout 也要有人读'
  )
  const chatgptParser = getParser('chatgpt-gui-rollout')
  assert.ok(chatgptParser, '接管后的 Codex rollout 解析器必须注册')
  assert.equal(chatgptParser.agentId, 'chatgpt-gui')

  // 读取范围表：这些模式必须挂在 GUI 条目名下
  const patterns = archiveSourcePatterns(MANIFESTS)
  const ownerOf = (pattern: string): string | undefined =>
    patterns.find((item) => item.pattern === pattern)?.agentId
  assert.equal(
    ownerOf('%USERPROFILE%/.minimax/v2/sessions/**/messages.jsonl'),
    'minimax-code-gui'
  )
  assert.equal(
    ownerOf('%USERPROFILE%/.codex/sessions/**/*.jsonl.zst'),
    'chatgpt-gui'
  )
  assert.equal(
    ownerOf('%USERPROFILE%/.codex/archived_sessions/**/*.jsonl.zst'),
    'chatgpt-gui'
  )
  assert.ok(PRIVACY_MD.includes('%USERPROFILE%/.minimax/v2/sessions/**/messages.jsonl'))
  assert.ok(PRIVACY_MD.includes('%USERPROFILE%/.codex/sessions/**/*.jsonl.zst'))
})

test('MiniMax 归属：同一会话只归一个来源（有 JSONL 归 JSONL，没有归 SQLite）', () => {
  const dbPath = 'C:\\Users\\demo\\.minimax\\v2\\sqlite\\runtime-state.sqlite'
  const relative = '2026/12/04/02-35-42-454-session_abc'
  assert.equal(
    miniMaxSessionsRoot(dbPath),
    'C:\\Users\\demo\\.minimax\\v2\\sessions',
    '会话日志根目录必须由数据库路径推出来'
  )

  const jsonlPath = join(
    miniMaxSessionsRoot(dbPath),
    relative,
    'messages.jsonl'
  )
  assert.ok(jsonlPath.endsWith(join('sessions', relative, 'messages.jsonl')))

  // 有 messages.jsonl → 归 JSONL 源（SQLite 侧会跳过这个会话）
  assert.equal(
    resolveMiniMaxSessionOwner(dbPath, relative, (path) => path === jsonlPath),
    'jsonl'
  )
  // 没有 JSONL → 归 SQLite 源
  assert.equal(
    resolveMiniMaxSessionOwner(dbPath, relative, () => false),
    'sqlite'
  )
  // 没有 history_relative_dir → 只能归 SQLite 源
  assert.equal(
    resolveMiniMaxSessionOwner(dbPath, null, () => true),
    'sqlite'
  )

  // 两种来源落在同一个归档 id 命名空间：同一个 session_id 不会变成两条归档
  const session: MiniMaxGuiSessionRow = {
    session_id: 'mvs_takeover_1',
    title: '接管验证'
  }
  const rows: MiniMaxGuiMessageRow[] = [
    {
      id: 1,
      session_id: 'mvs_takeover_1',
      role: 'user',
      data_json: JSON.stringify({
        role: 'user',
        msg_content: '验证接管',
        timestamp: 1797900000000
      })
    }
  ]
  const fromSqlite = parseMiniMaxGuiSession(session, rows)
  assert.ok(fromSqlite)
  assert.equal(fromSqlite.agentId, 'minimax-code-gui')
  const fromJsonl = parseFile(
    getParser('minimax-code-gui-jsonl')!,
    {
      text: readFileSync(
        fileURLToPath(
          new URL(
            '../tests/fixtures/parsers/minimax-code-gui-jsonl/normal.jsonl',
            import.meta.url
          )
        ),
        'utf8'
      ),
      sourcePath:
        'C:\\Users\\demo\\.minimax\\v2\\sessions\\2026\\12\\01\\10-00-00-000-session_' +
        Buffer.from('mvs_fixture0001', 'utf8').toString('base64url') +
        '\\messages.jsonl',
      agentId: 'minimax-code-gui'
    }
  )
  assert.equal(fromJsonl.ok, true)
  assert.equal(fromJsonl.session!.agentId, 'minimax-code-gui')
  assert.equal(
    `${fromJsonl.session!.agentId}:${fromJsonl.session!.sourceId}`,
    'minimax-code-gui:mvs_fixture0001',
    'JSONL 源的归档 id 必须落在 minimax-code-gui 命名空间里'
  )
  assert.notEqual(
    fromSqlite.sourceId,
    fromJsonl.session!.sourceId,
    '样本里的两个会话不是同一个，归档 id 自然不同'
  )
})

test('ChatGPT 归属：本地有 rollout 归 rollout 源，没有才归 SQLite', () => {
  const exists = (paths: string[]) => (path: string) => paths.includes(path)
  const threadId = '019f08f7-99c9-7863-94e4-612375fc1fa6'

  // 线程记的 rollout_path 指向未压缩 .jsonl（本地存在）→ 归 rollout 源
  assert.equal(
    resolveChatGptThreadOwner(
      { id: threadId, rollout_path: 'C:\\codex\\sessions\\rollout-x.jsonl' },
      exists(['C:\\codex\\sessions\\rollout-x.jsonl'])
    ),
    'rollout'
  )
  // 实际落盘是同名 .jsonl.zst → 同样归 rollout 源
  assert.equal(
    resolveChatGptThreadOwner(
      { id: threadId, rollout_path: 'C:\\codex\\sessions\\rollout-x.jsonl' },
      exists(['C:\\codex\\sessions\\rollout-x.jsonl.zst'])
    ),
    'rollout'
  )
  // rollout_path 为空，但 rollout 文件名里带这个线程 id → 仍然归 rollout 源
  assert.equal(
    resolveChatGptThreadOwner(
      { id: threadId, rollout_path: null },
      () => false,
      new Set([threadId])
    ),
    'rollout'
  )
  // 本地确实没有 rollout → 归 SQLite 源
  assert.equal(
    resolveChatGptThreadOwner({ id: threadId, rollout_path: null }, () => false),
    'sqlite'
  )

  assert.equal(
    rolloutThreadIdFromFileName(
      'rollout-2026-06-27T20-04-32-019f08f7-99c9-7863-94e4-612375fc1fa6.jsonl.zst'
    ),
    threadId
  )
  assert.equal(rolloutThreadIdFromFileName('thread_history_1.sqlite'), null)
})

test('接管后的两个来源都真的能解析出会话（仓库里的真实格式样本）', () => {
  const minimaxText = readFileSync(
    fileURLToPath(
      new URL(
        '../tests/fixtures/parsers/minimax-code-gui-jsonl/normal.jsonl',
        import.meta.url
      )
    ),
    'utf8'
  )
  const minimaxOutcome = parseFile(getParser('minimax-code-gui-jsonl')!, {
    text: minimaxText,
    sourcePath:
      'C:\\Users\\demo\\.minimax\\v2\\sessions\\2026\\12\\01\\10-00-00-000-session_' +
      Buffer.from('mvs_fixture0001', 'utf8').toString('base64url') +
      '\\messages.jsonl',
    agentId: 'minimax-code-gui'
  })
  assert.equal(minimaxOutcome.ok, true)
  assert.equal(minimaxOutcome.session!.sourceId, 'mvs_fixture0001')
  assert.ok(minimaxOutcome.session!.events.length > 0, '会话日志样本必须解析出事件')
  assert.equal(minimaxOutcome.session!.agentId, 'minimax-code-gui')

  const rolloutText = readFileSync(
    fileURLToPath(
      new URL(
        '../tests/fixtures/parsers/chatgpt-gui-rollout/normal.jsonl',
        import.meta.url
      )
    ),
    'utf8'
  )
  const rolloutOutcome = parseFile(getParser('chatgpt-gui-rollout')!, {
    text: rolloutText,
    sourcePath:
      'C:\\Users\\demo\\.codex\\sessions\\2026\\12\\06\\rollout-cg-fixture-1.jsonl.zst',
    agentId: 'chatgpt-gui'
  })
  assert.equal(rolloutOutcome.ok, true)
  assert.equal(rolloutOutcome.session!.sourceId, 'cg-fixture-1')
  assert.ok(rolloutOutcome.session!.events.length > 0, 'rollout 样本必须解析出事件')
  assert.equal(rolloutOutcome.session!.agentId, 'chatgpt-gui')
})

test('同一段历史不会被两个来源重复归档：来源清单不重叠', () => {
  // MiniMax 会话日志只有一个条目在读
  const minimaxReaders = MANIFESTS.filter((manifest) =>
    manifest.discover.some((source) =>
      source.globs.some((glob) => glob.includes('.minimax/v2/sessions'))
    )
  )
  assert.deepEqual(
    minimaxReaders.map((manifest) => manifest.id),
    ['minimax-code-gui']
  )

  // Codex 目录：未压缩 .jsonl 归 Codex CLI，压缩 .jsonl.zst 归 ChatGPT GUI，扩展名不重叠
  const codex = findManifest('codex')
  const chatgpt = findManifest('chatgpt-gui')
  assert.ok(codex)
  assert.ok(chatgpt)
  const codexGlobs = codex.discover.flatMap((source) => source.globs)
  const chatgptGlobs = chatgpt.discover.flatMap((source) => source.globs)
  assert.ok(codexGlobs.length > 0)
  assert.ok(chatgptGlobs.length > 0)
  for (const glob of codexGlobs) {
    assert.ok(glob.endsWith('.jsonl'), 'Codex CLI 只读未压缩的 .jsonl：' + glob)
    assert.ok(!glob.endsWith('.jsonl.zst'), 'Codex CLI 不该读压缩 rollout：' + glob)
  }
  for (const glob of chatgptGlobs) {
    if (glob.includes('.codex/sessions') || glob.includes('.codex/archived_sessions')) {
      assert.ok(
        glob.endsWith('.jsonl.zst'),
        'ChatGPT GUI 的 rollout 来源只接压缩扩展名：' + glob
      )
    }
  }
  // 同一个文件路径不会同时落进两个来源：扩展名后缀互斥
  const codexSuffixes = codexGlobs.map((glob) => glob.slice(glob.lastIndexOf('*') + 1))
  const chatgptSuffixes = chatgptGlobs
    .filter((glob) => glob.includes('.codex/sessions') || glob.includes('.codex/archived_sessions'))
    .map((glob) => glob.slice(glob.lastIndexOf('*') + 1))
  assert.deepEqual(codexSuffixes, ['.jsonl', '.jsonl'])
  assert.deepEqual(chatgptSuffixes, ['.jsonl.zst', '.jsonl.zst'])
  for (const codexSuffix of codexSuffixes) {
    for (const chatgptSuffix of chatgptSuffixes) {
      assert.notEqual(codexSuffix, chatgptSuffix)
    }
  }
})
