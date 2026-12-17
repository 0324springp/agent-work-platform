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

export const PRIVACY_COPY = {
  /** 向导第一步的标题 */
  title: '数据与隐私',
  /** 向导第一步的副标题 */
  goal: '先讲清楚本应用会读哪些本机文件、数据会不会离开这台电脑',
  /** 分块小标题 */
  readScopeTitle: '会读取哪些本机文件',
  networkTitle: '数据会不会离开这台电脑',
  thirdPartyTitle: '第三方 Agent 自己的行为',
  choiceTitle: '你来决定要不要开启',
  /** 两个选择按钮的文案 */
  acceptLabel: '开启归档读取',
  declineLabel: '关闭，继续使用',
  /** 说明正文 */
  what: '为了把历史会话聚进一个工作台，本应用会读取上述目录里的会话记录文件，解析后存进本机自己的数据库（%APPDATA%\\AgentWorkPlatform\\data\\）。它不修改、不移动、不删除这些源文件。',
  stays: '解析结果只存在你这台电脑的硬盘上。没有服务端、没有账号、没有遥测、没有崩溃上报；除了下面说的更新检查，本应用不主动发起任何网络请求。',
  network: '唯一的对外网络请求：正式版本的自动更新检查（启动约 15 秒后向更新源发一次普通 HTTPS GET，只取版本清单，不带任何本机数据）。可以在 设置 → 自动更新 里关掉；开发版和预发布版不做这件事。',
  thirdParty: '工作台会启动第三方 Agent 进程。这些工具自己可能联网、上传数据——那是它们的行为，本应用不代理也不拦截，请自行查看各工具的隐私说明。',
  onBehavior: '选择「开启」后：应用按上面的清单读取会话文件并存进本机数据库，供历史回放与全文搜索使用。随时可以在 设置 → 隐私 里关闭，关闭即清空已导入的数据。',
  offBehavior: '选择「关闭」后：应用不再读取任何第三方会话文件，已导入的归档会话与搜索索引会被清空；历史页只显示本应用自己创建的会话。工作区、终端、diff 审阅、Agent 拉起等其余功能全部正常。之后可以随时在 设置 → 隐私 里重新开启。'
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
      for (const pattern of source.globs) {
        const key = manifest.id + '|' + pattern
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ agentId: manifest.id, agentName: manifest.name, pattern })
      }
    }
  }
  return out
}
