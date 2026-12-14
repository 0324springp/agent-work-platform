import {
  AUDIT_MAX_DAYS,
  AUDIT_MAX_FILE_BYTES,
  AUDIT_MAX_FILES_PER_DAY,
  AUDIT_FILE_PREFIX,
  auditDayKey,
  auditStatsIn,
  listAuditFiles as listAuditFilesIn,
  pruneAuditFiles as pruneAuditFilesIn,
  readAuditRecordsFrom,
  writeAuditRecordTo,
  type AuditStats
} from './audit-store'
import { join } from 'node:path'
import { getLogDir } from './env'
import type { AuditRecord } from '@awp/core'

/**
 * 审计日志 —— 能力闸门的判定留痕。
 *
 * 落在既有的应用数据目录体系里（%APPDATA%/AgentWorkPlatform/data/logs），
 * 不新造路径。文件名按天分片：audit-YYYY-MM-DD.log。
 *
 * 为什么要单独一个文件而不是复用 logger.ts：
 * 审计日志有两个特殊要求——一行一条 JSON（机器可读），以及明确的上限
 *（不能让应用数据目录无限膨胀）。这两点和通用日志的诉求不同。
 *
 * 存储与轮转的实现放在 audit-store.ts（不依赖 electron，可以直接单测）。
 */

export {
  AUDIT_MAX_DAYS,
  AUDIT_MAX_FILE_BYTES,
  AUDIT_MAX_FILES_PER_DAY,
  AUDIT_FILE_PREFIX
}
export type { AuditStats }

/** 当天的审计日志路径 */
export function auditLogPath(dayKey: string = auditDayKey()): string {
  return join(getLogDir(), AUDIT_FILE_PREFIX + dayKey + '.log')
}

/** 列出所有审计日志文件（含轮转） */
export function listAuditFiles(): string[] {
  return listAuditFilesIn(getLogDir())
}

/** 清理超过保留期的历史日志 */
export function pruneAuditFiles(now: Date = new Date()): void {
  pruneAuditFilesIn(getLogDir(), now, AUDIT_MAX_DAYS)
}

/** 写一条审计记录；写失败只返回 false，不抛给调用方 */
export function writeAuditRecord(record: AuditRecord): boolean {
  return writeAuditRecordTo(getLogDir(), record)
}

/** 读最近的若干条审计记录 */
export function readAuditRecords(limit = 200): AuditRecord[] {
  return readAuditRecordsFrom(getLogDir(), limit)
}

/** 审计日志概览 */
export function auditStats(): AuditStats {
  return auditStatsIn(getLogDir())
}
