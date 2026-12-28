/**
 * Kimi 归档归属的调用方（判定规则在 ./ownership.ts）。
 *
 * 这里只负责把判定需要的输入准备好，判定本身一行都不在这里做：
 *   · 读会话元数据 state.json（正文同目录的上一层，伴随文件，只读不改）；
 *   · 看注册表里桌面端条目是不是已经在读 Kimi 历史源、能不能真的拿到这些会话。
 * 规则要改就改 ownership.ts，这里跟着调用即可。
 */
import { readFileSync } from 'node:fs'
import type { AgentManifest } from '@awp/core'
import {
  KIMI_BODY_FILE,
  KIMI_GUI_AGENT_ID,
  isKimiWireSourcePath,
  kimiSessionIdFromWirePath,
  kimiSessionStatePath,
  resolveKimiSessionOwner,
  shouldArchiveKimiSession,
  type KimiArchiveOwner,
  type KimiSessionMeta
} from './ownership'

/** 同一个 id 的条目（正常只有一条，但注册表是数据，不能假设唯一） */
function manifestsWithId(
  manifests: readonly AgentManifest[],
  id: string
): AgentManifest[] {
  return manifests.filter((manifest) => manifest.id === id)
}

/** 这个来源是不是 Kimi 的历史源（指向 .kimi-code 目录、带解析器） */
function isKimiHistorySource(source: {
  globs: string[]
  parser?: string
}): boolean {
  if (!source.parser) return false
  return source.globs.some((glob) => glob.toLowerCase().includes('.kimi-code'))
}

/**
 * 桌面端条目（kimi-code-gui）有没有登记 Kimi 历史源。
 *
 * 同 id 的条目取并集：注册表是数据，不能假设同一个 id 只有一条，
 * 也不能只看第一条 —— 否则后面那条登记的来源会被悄悄忽略。
 */
export function kimiDesktopEntryReadsHistory(
  manifests: readonly AgentManifest[]
): boolean {
  return manifestsWithId(manifests, KIMI_GUI_AGENT_ID).some((manifest) =>
    manifest.discover.some(isKimiHistorySource)
  )
}

/**
 * 桌面端条目能不能真的接管这些会话。
 *
 * 归档来源发现按**文件路径**去重：同一个文件只归先登记者。注册表里 CLI 条目
 * 排在桌面端条目前面，所以桌面端条目再登记同一份 wire.jsonl 也拿不到文件 ——
 * 它就永远归档不出这些会话，CLI 条目必须继续归档（否则这段历史两边都没有，
 * 历史会凭空消失，比归档两次更糟）。
 *
 * 所以只有桌面端条目登记了**不指向正文**的历史源（例如桌面端会话索引库
 * session-index-v5.sqlite）时，它才能独立枚举出这些会话并归档，
 * 归属才允许交接。
 */
export function kimiDesktopEntryCanTakeOver(
  manifests: readonly AgentManifest[]
): boolean {
  return manifestsWithId(manifests, KIMI_GUI_AGENT_ID).some((manifest) =>
    manifest.discover.some(
      (source) =>
        isKimiHistorySource(source) &&
        source.globs.some(
          (glob) => !glob.toLowerCase().includes(KIMI_BODY_FILE)
        )
    )
  )
}

/** 读会话元数据；读不到 / 不是对象 → null（判据按「没有依据」处理） */
function readKimiSessionMeta(statePath: string): KimiSessionMeta | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(statePath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as KimiSessionMeta
  } catch {
    return null
  }
}

/** 一个 Kimi 会话的归属判定结果 */
export interface KimiOwnershipVerdict {
  /** 归属条目 */
  owner: KimiArchiveOwner
  /** 当前这一侧要不要归档 */
  archive: boolean
  /** 会话 id（wire.jsonl 所在目录名） */
  sessionId: string | null
}

/**
 * 判定一个 Kimi 正文文件该不该由 readerAgentId 这一侧归档。
 * 不是 Kimi 正文（isKimiWireSourcePath 为 false）时返回 null。
 */
export function evaluateKimiOwnership(
  wirePath: string,
  readerAgentId: string,
  desktopEntryCanTakeOver: boolean
): KimiOwnershipVerdict | null {
  if (!isKimiWireSourcePath(wirePath)) return null
  const owner = resolveKimiSessionOwner(
    readKimiSessionMeta(kimiSessionStatePath(wirePath))
  )
  return {
    owner,
    archive: shouldArchiveKimiSession({
      owner,
      readerAgentId,
      desktopEntryCanTakeOver
    }),
    sessionId: kimiSessionIdFromWirePath(wirePath)
  }
}
