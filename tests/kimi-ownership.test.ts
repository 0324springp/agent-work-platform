import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentManifest } from '../packages/core/src/types'
import {
  KIMI_CLI_AGENT_ID,
  KIMI_GUI_AGENT_ID,
  isKimiWireSourcePath,
  kimiSessionIdFromWirePath,
  kimiSessionStatePath,
  resolveKimiSessionOwner,
  shouldArchiveKimiSession
} from '../apps/desktop/src/main/archive/ownership'
import {
  evaluateKimiOwnership,
  kimiDesktopEntryCanTakeOver,
  kimiDesktopEntryReadsHistory
} from '../apps/desktop/src/main/archive/kimi'

/**
 * Kimi 归档归属回归。
 *
 * 本机实测的三个会话（clientKind 分别是 cli / desktop / desktop）说明：
 * CLI 与桌面端共用 %USERPROFILE%/.kimi-code，一个会话只有一份正文 wire.jsonl，
 * 创建方记在同目录 state.json 的 clientKind 里。这组用例盯住三件事：
 *   1. 归属判据每个分支都判对（CLI 会话 / 桌面端会话 / 字段缺失或异常时的兜底）；
 *   2. 读者不是归属方就跳过，同一段历史不会归档两次；
 *   3. 交接的前提钉死：桌面端条目**真能拿到**这些会话时才让出去，
 *      拿不到就继续归档（否则这段历史两边都没有，凭空消失）。
 *
 * 夹具是合成的，字段结构照抄本机样本，不含任何真实会话内容。
 */

const AGENTS_DIR = fileURLToPath(new URL('../packages/registry/agents/', import.meta.url))
const MANIFESTS: AgentManifest[] = readdirSync(AGENTS_DIR)
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map(
    (name) =>
      JSON.parse(readFileSync(join(AGENTS_DIR, name), 'utf8')) as AgentManifest
  )
const PRIVACY_MD = readFileSync(
  fileURLToPath(new URL('../PRIVACY.md', import.meta.url)),
  'utf8'
)

/** 本机样本的字段结构（值是编的，不含真实会话内容） */
const CLI_SESSION_META = { clientKind: 'cli', visibility: ['cli'] }
const DESKTOP_SESSION_META = { clientKind: 'desktop', visibility: ['desktop', 'cli'] }

/** Kimi 正文文件（CLI 与桌面端共用的那一份） */
const WIRE_GLOB = '%USERPROFILE%/.kimi-code/sessions/*/*/agents/main/wire.jsonl'
/** 桌面端自己的历史源（会话索引库） */
const GUI_INDEX_GLOB = '%USERPROFILE%/.kimi-code/database/session-index-v5.sqlite'

/** 造一个桌面端条目（discover 由用例指定） */
function guiManifest(sources: AgentManifest['discover']): AgentManifest {
  return {
    id: KIMI_GUI_AGENT_ID,
    name: 'Kimi Code',
    kind: 'gui',
    control: 'window',
    executables: [],
    versionArgs: [],
    spawn: { args: [], env: {} },
    capabilities: [],
    discover: sources,
    home: [],
    installHints: { appDataDirs: [], registryNames: [], appPaths: [] }
  }
}

test('归属判据：CLI 会话归 CLI 条目，桌面端会话归桌面端条目', () => {
  assert.equal(resolveKimiSessionOwner(CLI_SESSION_META), KIMI_CLI_AGENT_ID)
  assert.equal(resolveKimiSessionOwner(DESKTOP_SESSION_META), KIMI_GUI_AGENT_ID)
  // 大小写与空白归一化后再判
  assert.equal(
    resolveKimiSessionOwner({ clientKind: ' Desktop ' }),
    KIMI_GUI_AGENT_ID
  )
  assert.equal(resolveKimiSessionOwner({ clientKind: 'CLI' }), KIMI_CLI_AGENT_ID)
})

test('归属判据：clientKind 缺失时用 visibility 兜底', () => {
  assert.equal(
    resolveKimiSessionOwner({ visibility: ['desktop', 'cli'] }),
    KIMI_GUI_AGENT_ID
  )
  assert.equal(resolveKimiSessionOwner({ visibility: ['cli'] }), KIMI_CLI_AGENT_ID)
  // clientKind 与 visibility 冲突时以 clientKind 为准（它是创建方）
  assert.equal(
    resolveKimiSessionOwner({ clientKind: 'cli', visibility: ['desktop', 'cli'] }),
    KIMI_CLI_AGENT_ID
  )
})

test('归属判据：字段缺失或异常时兜底归 CLI 条目（不丢历史、也不两边都认领）', () => {
  assert.equal(resolveKimiSessionOwner(null), KIMI_CLI_AGENT_ID)
  assert.equal(resolveKimiSessionOwner(undefined), KIMI_CLI_AGENT_ID)
  assert.equal(resolveKimiSessionOwner({}), KIMI_CLI_AGENT_ID)
  assert.equal(resolveKimiSessionOwner({ clientKind: '' }), KIMI_CLI_AGENT_ID)
  assert.equal(resolveKimiSessionOwner({ clientKind: 'web' }), KIMI_CLI_AGENT_ID)
  // 类型不对的字段按「没有依据」处理，不抛错也不误判
  assert.equal(resolveKimiSessionOwner({ clientKind: 42 }), KIMI_CLI_AGENT_ID)
  assert.equal(resolveKimiSessionOwner({ clientKind: {} }), KIMI_CLI_AGENT_ID)
  assert.equal(
    resolveKimiSessionOwner({ visibility: 'desktop' }),
    KIMI_CLI_AGENT_ID
  )
  assert.equal(
    resolveKimiSessionOwner({ clientKind: 42, visibility: ['desktop'] }),
    KIMI_GUI_AGENT_ID,
    'clientKind 异常时仍能用 visibility 兜底'
  )
})

test('跳过判定：读者不是归属方就跳过，同一段历史不会归档两次', () => {
  // 读者就是归属方 → 归档
  assert.equal(
    shouldArchiveKimiSession({
      owner: KIMI_CLI_AGENT_ID,
      readerAgentId: KIMI_CLI_AGENT_ID,
      desktopEntryCanTakeOver: false
    }),
    true
  )
  assert.equal(
    shouldArchiveKimiSession({
      owner: KIMI_GUI_AGENT_ID,
      readerAgentId: KIMI_GUI_AGENT_ID,
      desktopEntryCanTakeOver: true
    }),
    true
  )
  // 桌面端条目读 CLI 的会话 → 跳过
  assert.equal(
    shouldArchiveKimiSession({
      owner: KIMI_CLI_AGENT_ID,
      readerAgentId: KIMI_GUI_AGENT_ID,
      desktopEntryCanTakeOver: true
    }),
    false
  )
  // 归属桌面端、但桌面端条目还拿不到这些会话 → CLI 继续归档（跳过会让历史凭空消失）
  assert.equal(
    shouldArchiveKimiSession({
      owner: KIMI_GUI_AGENT_ID,
      readerAgentId: KIMI_CLI_AGENT_ID,
      desktopEntryCanTakeOver: false
    }),
    true
  )
  // 桌面端条目真能接管 → 归属交接，CLI 让出去
  assert.equal(
    shouldArchiveKimiSession({
      owner: KIMI_GUI_AGENT_ID,
      readerAgentId: KIMI_CLI_AGENT_ID,
      desktopEntryCanTakeOver: true
    }),
    false
  )
})

test('正文路径识别与 state.json 定位', () => {
  const wire =
    'C:\\Users\\demo\\.kimi-code\\sessions\\wd_demo_0000\\session_demo_0001\\agents\\main\\wire.jsonl'
  assert.equal(isKimiWireSourcePath(wire), true)
  assert.equal(
    isKimiWireSourcePath(
      'C:\\Users\\demo\\.kimi-code\\sessions\\wd_demo_0000\\session_demo_0001\\agents\\main\\tasks\\bash-1\\output.log'
    ),
    false
  )
  assert.equal(
    isKimiWireSourcePath('C:\\Users\\demo\\.claude\\projects\\a\\b.jsonl'),
    false
  )
  assert.equal(
    kimiSessionStatePath(wire),
    'C:\\Users\\demo\\.kimi-code\\sessions\\wd_demo_0000\\session_demo_0001\\state.json'
  )
  assert.equal(kimiSessionIdFromWirePath(wire), 'session_demo_0001')
  assert.equal(kimiSessionIdFromWirePath('C:\\tmp\\wire.jsonl'), null)
})

/** 造一个合成的 Kimi 会话目录（正文 + 元数据），返回正文路径 */
function makeKimiSession(
  root: string,
  sessionId: string,
  meta: Record<string, unknown> | null
): string {
  const sessionDir = join(root, 'sessions', 'wd_demo_0000', sessionId)
  const mainDir = join(sessionDir, 'agents', 'main')
  mkdirSync(mainDir, { recursive: true })
  writeFileSync(join(mainDir, 'wire.jsonl'), '{}\n')
  if (meta) {
    writeFileSync(join(sessionDir, 'state.json'), JSON.stringify(meta))
  }
  return join(mainDir, 'wire.jsonl')
}

test('端到端：按会话元数据判定归属，桌面端条目不认领 CLI 的会话', () => {
  const root = mkdtempSync(join(tmpdir(), 'awp-kimi-ownership-'))
  try {
    const cliWire = makeKimiSession(root, 'session_cli_0001', CLI_SESSION_META)
    const desktopWire = makeKimiSession(root, 'session_desktop_0001', DESKTOP_SESSION_META)
    const brokenWire = makeKimiSession(root, 'session_broken_0001', null)

    // CLI 会话：CLI 条目归档，桌面端条目跳过
    const cliByCli = evaluateKimiOwnership(cliWire, KIMI_CLI_AGENT_ID, true)
    assert.equal(cliByCli!.owner, KIMI_CLI_AGENT_ID)
    assert.equal(cliByCli!.archive, true)
    assert.equal(cliByCli!.sessionId, 'session_cli_0001')
    const cliByGui = evaluateKimiOwnership(cliWire, KIMI_GUI_AGENT_ID, true)
    assert.equal(cliByGui!.archive, false, '桌面端条目不得认领 CLI 建的会话')

    // 桌面端会话：桌面端条目还没接管时由 CLI 兜住，接管后交给桌面端
    const desktopByCli = evaluateKimiOwnership(desktopWire, KIMI_CLI_AGENT_ID, false)
    assert.equal(desktopByCli!.owner, KIMI_GUI_AGENT_ID)
    assert.equal(desktopByCli!.archive, true, '桌面端还拿不到时不能丢历史')
    const desktopByCliAfter = evaluateKimiOwnership(desktopWire, KIMI_CLI_AGENT_ID, true)
    assert.equal(desktopByCliAfter!.archive, false, '交接后 CLI 必须让出去')
    const desktopByGui = evaluateKimiOwnership(desktopWire, KIMI_GUI_AGENT_ID, true)
    assert.equal(desktopByGui!.archive, true)

    // 元数据缺失：兜底归 CLI 条目，桌面端条目不认领
    const brokenByCli = evaluateKimiOwnership(brokenWire, KIMI_CLI_AGENT_ID, true)
    assert.equal(brokenByCli!.owner, KIMI_CLI_AGENT_ID)
    assert.equal(brokenByCli!.archive, true)
    const brokenByGui = evaluateKimiOwnership(brokenWire, KIMI_GUI_AGENT_ID, true)
    assert.equal(brokenByGui!.archive, false)

    // 不是 Kimi 正文的文件不参与判定
    assert.equal(
      evaluateKimiOwnership(join(root, 'other.jsonl'), KIMI_CLI_AGENT_ID, true),
      null
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('注册表不变量：Kimi 正文只有一个条目在读，桌面端条目不重复登记同一份正文', () => {
  const kimiReaders = MANIFESTS.filter((manifest) =>
    manifest.discover.some((source) =>
      source.globs.some((glob) =>
        glob.includes('.kimi-code/sessions') && glob.includes('wire.jsonl')
      )
    )
  )
  assert.deepEqual(
    kimiReaders.map((manifest) => manifest.id),
    [KIMI_CLI_AGENT_ID],
    '同一份 wire.jsonl 只能由一个条目读，否则同一会话会进两份归档'
  )

  // 归属判定要读的 state.json 必须登记为伴随文件（这样才会进读取范围披露）
  const cli = MANIFESTS.find((manifest) => manifest.id === KIMI_CLI_AGENT_ID)
  assert.ok(cli)
  const source = cli.discover.find((item) =>
    item.globs.some((glob) => glob.includes('wire.jsonl'))
  )
  assert.ok(source)
  assert.ok(
    (source.companionGlobs ?? []).includes(
      '%USERPROFILE%/.kimi-code/sessions/*/*/state.json'
    ),
    'state.json 是归属判定的输入，必须登记为伴随文件'
  )
})

test('桌面端条目有没有在读 Kimi 历史源：同 id 的条目取并集，不只看第一条', () => {
  // 真实注册表里桌面端条目要么没登记、要么 discover 为空 → 没在读
  assert.equal(kimiDesktopEntryReadsHistory(MANIFESTS), false)
  assert.equal(kimiDesktopEntryCanTakeOver(MANIFESTS), false)

  // 只登记了同一份正文：登记了来源，但拿不到文件 → 不能接管
  const sameBody = guiManifest([{ globs: [WIRE_GLOB], parser: 'kimi-code-gui' }])
  const withSameBody = [...MANIFESTS, sameBody]
  assert.equal(kimiDesktopEntryReadsHistory(withSameBody), true)
  assert.equal(
    kimiDesktopEntryCanTakeOver(withSameBody),
    false,
    '桌面端条目再登记同一份 wire.jsonl 也拿不到文件（发现层按路径去重）'
  )

  // 登记了自己的历史源（会话索引库）→ 能独立枚举会话，可以接管
  const ownSource = guiManifest([
    { globs: [GUI_INDEX_GLOB], parser: 'kimi-code-gui-sqlite' }
  ])
  const withOwnSource = [...MANIFESTS, ownSource]
  assert.equal(kimiDesktopEntryReadsHistory(withOwnSource), true)
  assert.equal(kimiDesktopEntryCanTakeOver(withOwnSource), true)

  // 正文与自己的历史源都登记了 → 以能接管的那条为准
  const both = guiManifest([
    { globs: [WIRE_GLOB], parser: 'kimi-code-gui' },
    { globs: [GUI_INDEX_GLOB], parser: 'kimi-code-gui-sqlite' }
  ])
  assert.equal(kimiDesktopEntryCanTakeOver([...MANIFESTS, both]), true)

  // 同 id 出现多条时取并集：只看第一条会把后面那条的来源悄悄忽略
  const duplicated = [...MANIFESTS, sameBody, ownSource]
  assert.equal(kimiDesktopEntryReadsHistory(duplicated), true)
  assert.equal(kimiDesktopEntryCanTakeOver(duplicated), true)

  // 没登记来源（只有条目）→ 不算在读
  assert.equal(
    kimiDesktopEntryReadsHistory([...MANIFESTS, guiManifest([])]),
    false
  )
})

test('交接条件钉死：桌面端条目拿不到会话时 CLI 继续归档，拿得到才让出去', () => {
  const root = mkdtempSync(join(tmpdir(), 'awp-kimi-handover-'))
  try {
    const desktopWire = makeKimiSession(root, 'session_desktop_0001', DESKTOP_SESSION_META)
    const sameBody = guiManifest([{ globs: [WIRE_GLOB], parser: 'kimi-code-gui' }])
    const ownSource = guiManifest([
      { globs: [GUI_INDEX_GLOB], parser: 'kimi-code-gui-sqlite' }
    ])

    // GUI 登记同一份 wire.jsonl：文件只会归 CLI 一边，GUI 永远拿不到
    // → CLI 必须继续归档，否则这段历史两边都没有
    const keep = evaluateKimiOwnership(
      desktopWire,
      KIMI_CLI_AGENT_ID,
      kimiDesktopEntryCanTakeOver([...MANIFESTS, sameBody])
    )
    assert.equal(keep!.owner, KIMI_GUI_AGENT_ID)
    assert.equal(
      keep!.archive,
      true,
      'GUI 拿不到文件时 CLI 不能让出去（历史会凭空消失）'
    )

    // GUI 有自己的历史源：能独立枚举会话 → 归属交接，CLI 让出去
    const handover = evaluateKimiOwnership(
      desktopWire,
      KIMI_CLI_AGENT_ID,
      kimiDesktopEntryCanTakeOver([...MANIFESTS, ownSource])
    )
    assert.equal(handover!.archive, false, 'GUI 真能接管时 CLI 必须让出去')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('PRIVACY.md 的读取范围表与实际读取行为一致：state.json 已披露', () => {
  assert.ok(
    PRIVACY_MD.includes('%USERPROFILE%/.kimi-code/sessions/*/*/agents/main/wire.jsonl'),
    'Kimi 正文路径必须在读取范围表里'
  )
  assert.ok(
    PRIVACY_MD.includes('%USERPROFILE%/.kimi-code/sessions/*/*/state.json'),
    '归属判定要读的 state.json 必须在读取范围表里'
  )
})
