import { archiveSourcePatterns, type ArchiveSourcePattern } from '@awp/core'
import { AGENT_MANIFESTS } from './manifests'

export type { ArchiveSourcePattern }

/**
 * 应用侧读取范围：直接取自本包的 manifest（AGENT_MANIFESTS）。
 *
 * 纯函数版本在 core（archiveSourcePatterns）—— 测试用从磁盘读到的 manifest
 * 调它，从而不需要在 node 里加载 JSON 导入。
 */
export function agentArchiveSourcePatterns(): ArchiveSourcePattern[] {
  return archiveSourcePatterns(AGENT_MANIFESTS)
}
