import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync
} from 'node:fs'
import { join } from 'node:path'
import type { AuditRecord } from '@awp/core'

/**
 * 审计日志的存储逻辑（不依赖 electron，可直接单测）。
 *
 * 与 audit.ts 的分工：本文件只管「怎么写、怎么轮转、怎么清理」，
 * 目录由调用方传进来；audit.ts 负责把目录指向应用数据目录。
 *
 * 轮转策略（三条规则叠加，日志总量有硬上限）：
 * 1. 单文件上限 maxFileBytes，超了就轮转：当前文件 → .1，原 .1 → .2 ……
 * 2. 每天最多留 maxFilesPerDay 个轮转文件（.1 ~ .N）
 * 3. 只保留最近 maxDays 天的日志，更早的连同轮转文件一起删除
 */

/** 单个审计日志文件的上限（2 MiB） */
export const AUDIT_MAX_FILE_BYTES = 2 * 1024 * 1024
/** 每天最多保留的轮转文件数 */
export const AUDIT_MAX_FILES_PER_DAY = 5
/** 日志保留天数 */
export const AUDIT_MAX_DAYS = 14
/** 文件名前缀 */
export const AUDIT_FILE_PREFIX = 'audit-'

/** 日期分片键（UTC） */
export function auditDayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10)
}

/** 某天的审计日志路径 */
export function auditLogPath(dir: string, dayKey: string): string {
  return join(dir, AUDIT_FILE_PREFIX + dayKey + '.log')
}

/** 轮转文件路径（index 从 1 开始，1 是最新） */
export function rotatedAuditPath(dir: string, dayKey: string, index: number): string {
  return join(dir, AUDIT_FILE_PREFIX + dayKey + '.log.' + index)
}

/** 列出目录下所有审计日志文件（含轮转），按文件名排序 */
export function listAuditFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.startsWith(AUDIT_FILE_PREFIX))
      .sort()
      .map((name) => join(dir, name))
  } catch {
    return []
  }
}

function dayKeyFromName(name: string): string | null {
  const match = /^audit-(\d{4}-\d{2}-\d{2})\.log(?:\.\d+)?$/.exec(name)
  return match ? match[1] : null
}

/** 轮转：把当前文件挪到 .1，更早的往后排，删掉超出上限的那个 */
export function rotateAuditFile(
  dir: string,
  dayKey: string,
  maxFilesPerDay: number = AUDIT_MAX_FILES_PER_DAY
): void {
  const current = auditLogPath(dir, dayKey)
  if (!existsSync(current)) return

  const oldest = rotatedAuditPath(dir, dayKey, maxFilesPerDay)
  if (existsSync(oldest)) {
    try {
      unlinkSync(oldest)
    } catch {
      /* 忽略：删不掉就少留一个 */
    }
  }
  for (let index = maxFilesPerDay - 1; index >= 1; index -= 1) {
    const source = rotatedAuditPath(dir, dayKey, index)
    if (!existsSync(source)) continue
    try {
      renameSync(source, rotatedAuditPath(dir, dayKey, index + 1))
    } catch {
      /* 忽略 */
    }
  }
  try {
    renameSync(current, rotatedAuditPath(dir, dayKey, 1))
  } catch {
    /* 忽略 */
  }
}

/** 清理超过保留期的历史日志（含轮转文件） */
export function pruneAuditFiles(
  dir: string,
  now: Date = new Date(),
  maxDays: number = AUDIT_MAX_DAYS
): void {
  const cutoff = now.getTime() - maxDays * 24 * 60 * 60 * 1000
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(AUDIT_FILE_PREFIX)) continue
    const dayKey = dayKeyFromName(name)
    if (!dayKey) continue
    const stamp = Date.parse(dayKey + 'T00:00:00.000Z')
    if (Number.isNaN(stamp) || stamp >= cutoff) continue
    try {
      unlinkSync(join(dir, name))
    } catch {
      /* 忽略 */
    }
  }
}

/**
 * 写一条审计记录。
 *
 * 返回是否真的写进去了（写失败返回 false，绝不抛给调用方）。
 */
export function writeAuditRecordTo(
  dir: string,
  record: AuditRecord,
  options: { maxFileBytes?: number; maxFilesPerDay?: number } = {},
): boolean {
  const maxFileBytes = options.maxFileBytes ?? AUDIT_MAX_FILE_BYTES
  const maxFilesPerDay = options.maxFilesPerDay ?? AUDIT_MAX_FILES_PER_DAY
  const dayKey = record.ts.slice(0, 10) || auditDayKey()
  const path = auditLogPath(dir, dayKey)
  const line = JSON.stringify(record) + '\n'

  try {
    let size = 0
    if (existsSync(path)) size = statSync(path).size
    if (size > 0 && size + Buffer.byteLength(line) > maxFileBytes) {
      rotateAuditFile(dir, dayKey, maxFilesPerDay)
    }
    appendFileSync(path, line, 'utf8')
  } catch {
    // 审计写失败不能影响主流程
    return false
  }
  return true
}

/** 读最近的若干条审计记录（按时间正序返回） */
export function readAuditRecordsFrom(dir: string, limit = 200): AuditRecord[] {
  const records: AuditRecord[] = []
  for (const file of listAuditFiles(dir)) {
    let content: string
    try {
      content = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const line of content.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        records.push(JSON.parse(trimmed) as AuditRecord)
      } catch {
        /* 跳过坏行 */
      }
    }
  }
  return records.slice(-limit)
}

/** 审计日志概览（诊断包与设置页用） */
export interface AuditStats {
  files: number
  records: number
  bytes: number
  /** 最早的日期分片 */
  oldestDay: string | null
  /** 最新的日期分片 */
  newestDay: string | null
}

export function auditStatsIn(dir: string): AuditStats {
  const files = listAuditFiles(dir)
  let bytes = 0
  let records = 0
  let oldestDay: string | null = null
  let newestDay: string | null = null
  for (const file of files) {
    try {
      bytes += statSync(file).size
    } catch {
      /* 忽略 */
    }
    const name = file.split(/[\\/]/).pop() ?? ''
    const dayKey = dayKeyFromName(name)
    if (!dayKey) continue
    if (oldestDay === null || dayKey < oldestDay) oldestDay = dayKey
    if (newestDay === null || dayKey > newestDay) newestDay = dayKey
    try {
      const content = readFileSync(file, 'utf8')
      for (const line of content.split('\n')) {
        if (line.trim()) records += 1
      }
    } catch {
      /* 忽略 */
    }
  }
  return { files: files.length, records, bytes, oldestDay, newestDay }
}
