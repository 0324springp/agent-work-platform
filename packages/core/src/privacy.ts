/**
 * 隐私告知的规范文案（单一事实来源）。
 *
 * 为什么放在 core：产品内的首次运行告知、设置页的回看、PRIVACY.md 三处
 * 必须说同一句话。规范文案放在这里，三处都引用它，
 * 再由 tests/privacy-notice.test.ts 断言 PRIVACY.md 里逐字包含同样的话 ——
 * 「文档一套、产品一套」会被测试直接拦下来。
 *
 * 口径规则（开发计划 §5.3 的告知义务）：
 * - 只描述当前行为，不写承诺式 / 法律式表述；
 * - 联网事实按代码写：唯一的对外请求是自动更新检查（正式版才有，可关）；
 * - 不写「绝对安全」「完全离线」这类说法。
 */

import type { AgentManifest } from './types'

/** 偏好和授权分开。只有明确同意且开关开启，才允许接触第三方归档源。 */
export type ArchivePrivacy =
  | { enabled: true; decision: 'pending' }
  | { enabled: true; decision: 'accepted' }
  | { enabled: false; decision: 'declined' }

export function resolveArchivePrivacy(enabled: string | null, consent: string | null): ArchivePrivacy {
  // 旧版的显式关闭、拒绝或损坏的值始终优先于默认值。
  if ((enabled !== null && enabled !== '1') || (consent !== null && consent !== 'accepted')) {
    return { enabled: false, decision: 'declined' }
  }
  if (enabled === '1' && consent === 'accepted') return { enabled: true, decision: 'accepted' }
  // 老版可能只有开关 '1'，还须先核对向导有没有拒绝记录。
  return { enabled: true, decision: 'pending' }
}

export function canReadArchive(privacy: ArchivePrivacy): boolean {
  return privacy.enabled && privacy.decision === 'accepted'
}

/**
 * 将上版只保存在 localStorage 的明确决定迁进主进程设置。
 * 默认未决定不迁移；已有主进程决定也不会被旧缓存覆盖。
 */
export function migrateLegacyArchiveConsent(
  privacy: ArchivePrivacy,
  decided: boolean,
  accepted: boolean
): ArchivePrivacy | null {
  if (privacy.decision !== 'pending' || !decided) return null
  return accepted
    ? { enabled: true, decision: 'accepted' }
    : { enabled: false, decision: 'declined' }
}

export const PRIVACY_COPY = {
  /** 向导第一步的标题 */
  title: '数据与隐私',
  /** 向导第一步的副标题 */
  goal: '归档读取默认开启，首次使用需要你明确同意。',
  notice: '在你同意前，应用不会读取第三方 Agent 的会话文件。跳过向导或点 ✕ 不算同意，下次启动还会再问。',
  /** 分块小标题 */
  readScopeTitle: '会读取哪些本机文件',
  networkTitle: '数据会不会离开这台电脑',
  thirdPartyTitle: '第三方 Agent 自己的行为',
  choiceTitle: '是否允许读取这些文件？',
  /** 两个选择按钮的文案 */
  acceptLabel: '同意并开始读取',
  declineLabel: '拒绝并关闭归档',
  /** 说明正文 */
  what: '同意后，应用会读取上述目录里的会话文件，解析后存进本机数据库（%APPDATA%\\AgentWorkPlatform\\data\\），用于汇总历史会话、回放和全文搜索。应用不会修改、移动或删除源文件。',
  snapshots: '还会读取 %USERPROFILE%\\.workbuddy\\changes-index\\ 和 %USERPROFILE%\\.workbuddy\\changes-detail\\ 下的历史改动快照，供只读审阅。',
  stays: '解析结果只存在你这台电脑的硬盘上。没有服务端、没有账号、没有遥测、没有崩溃上报；除了下面说的更新检查，本应用不主动发起任何网络请求。',
  network: '唯一的对外网络请求：正式版本的自动更新检查（启动约 15 秒后向更新源发一次普通 HTTPS GET，只取版本清单，不带任何本机数据）。可以在 设置 → 自动更新 里关掉；开发版和预发布版不做这件事。',
  thirdParty: '工作台会启动第三方 Agent 进程。这些工具自己可能联网、上传数据——那是它们的行为，本应用不代理也不拦截，请自行查看各工具的隐私说明。',
  onBehavior: '选择「同意并开始读取」后，应用会立即导入历史会话，以后每次启动时自动读取。你可以随时在 设置 → 隐私 里关闭。',
  offBehavior: '选择「拒绝并关闭归档」后，应用不会读取这些文件，重启后仍保持关闭。只有你在 设置 → 隐私 里手动开启，才会恢复读取。关闭时，已导入的归档会话、搜索索引和只读改动记录会被清空，不影响工作区和终端记录。'
} as const

/** 一条读取范围：Agent id + 它会被读到的文件模式 */
export interface ArchiveSourcePattern {
  agentId: string
  /** Agent 显示名 */
  agentName: string
  /** 文件模式（与 manifest 里的一致，含 %USERPROFILE% 变量） */
  pattern: string
}

/**
 * 列出所有会被归档读取的文件模式。
 *
 * manifest 由调用方传入（应用里传 AGENT_MANIFESTS，测试里传从磁盘读到的
 * manifest），本模块因此不依赖 registry，测试可以直接用它校验 PRIVACY.md
 * 与 manifest 是否一致。
 *
 * 只收带 parser 的 discover 项：没有 parser 的条目不会被解析成会话。
 */
export function archiveSourcePatterns(manifests: AgentManifest[]): ArchiveSourcePattern[] {
  const out: ArchiveSourcePattern[] = []
  const seen = new Set<string>()
  for (const manifest of manifests) {
    for (const source of manifest.discover) {
      if (!source.parser) continue
      for (const pattern of [...source.globs, ...(source.companionGlobs ?? [])]) {
        const key = manifest.id + '|' + pattern
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ agentId: manifest.id, agentName: manifest.name, pattern })
      }
    }
  }
  return out
}
