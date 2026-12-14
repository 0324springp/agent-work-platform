import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import type { DiagnosticsBundleResult } from '@awp/core'
import { getDataDir, getLogDir } from './env'
import { createLogger } from './logger'
import { auditStats } from './audit'
import { createZip, type ZipEntry } from './zip'
import { detectAgents } from './agents/detect'
import { getDb } from './db'
import { listSessions, listWorkspaces } from './db/repositories'
import { readGateSettings } from './gate'

const log = createLogger('diagnostics')

/** 诊断包目录（在自己的数据目录下，不新造顶层目录） */
export function diagnosticsDir(): string {
  const dir = join(getDataDir(), 'diagnostics')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 最多保留几个历史诊断包 */
export const DIAGNOSTICS_MAX_BUNDLES = 5

/**
 * 脱敏规则：
 * 1. 用户目录 → %USERPROFILE%（日志里全是本机路径，这一条最要紧）
 * 2. 形如 key/token/secret/password 的赋值 → <redacted>
 * 不做「删掉所有路径」这种粗暴处理——路径是排查问题时最有用的信息。
 */
export function redactText(text: string): string {
  let out = text
  const profile = homedir()
  if (profile) out = out.split(profile).join('%USERPROFILE%')
  out = out.replace(/[A-Za-z]:\\Users\\[^\\\s\"'<>|]+/g, '%USERPROFILE%')
  out = out.replace(
    /((?:api[_-]?key|access[_-]?token|token|secret|password|passwd|authorization)\s*[:=]\s*)(\"?)([^\s\"',;}\]]+)\2/gi,
    '$1$2<redacted>$2'
  )
  return out
}

/** 组装清单（诊断包的核心内容） */
function buildManifest(): Record<string, unknown> {
  let schemaVersion: number | null = null
  try {
    schemaVersion = getDb().pragma('user_version', { simple: true }) as number
  } catch {
    schemaVersion = null
  }

  let agents: unknown[] = []
  try {
    agents = detectAgents().map((agent) => ({
      id: agent.id,
      name: agent.name,
      kind: agent.kind,
      control: agent.control,
      available: agent.available,
      resolvedVersion: agent.resolvedVersion ?? null,
      detectedVia: agent.detectedVia
    }))
  } catch (error) {
    agents = [{ error: String(error) }]
  }

  let workspaces = 0
  let sessions = 0
  try {
    workspaces = listWorkspaces().length
    sessions = listSessions().length
  } catch {
    /* 数据库没开就算了 */
  }

  return {
    generatedAt: new Date().toISOString(),
    app: {
      name: app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron ?? null,
      node: process.versions.node,
      chrome: process.versions.chrome ?? null
    },
    platform: { platform: process.platform, arch: process.arch },
    gate: readGateSettings(),
    audit: auditStats(),
    database: { schemaVersion, workspaces, sessions },
    agents,
    notes: [
      '本包只含日志、清单与统计，不含数据库内容、会话记录与终端回滚。',
      '所有路径中的用户目录已替换为 %USERPROFILE%。',
      '诊断包不会自动上传，是否发送由你自己决定。'
    ]
  }
}

/** 收集日志文件（审计日志 + 应用日志） */
function collectLogEntries(): ZipEntry[] {
  const entries: ZipEntry[] = []
  let names: string[]
  try {
    names = readdirSync(getLogDir())
  } catch {
    return entries
  }
  for (const name of names.sort()) {
    if (!name.startsWith('audit-') && !name.startsWith('app-')) continue
    const full = join(getLogDir(), name)
    try {
      const data = readFileSync(full)
      entries.push({
        name: 'logs/' + name,
        data: Buffer.from(redactText(data.toString('utf8')), 'utf8')
      })
    } catch {
      /* 单个文件读不到就跳过 */
    }
  }
  return entries
}

/** 清掉超出数量上限的历史诊断包 */
function pruneBundles(): void {
  try {
    const names = readdirSync(diagnosticsDir())
      .filter((name) => name.startsWith('awp-diagnostics-') && name.endsWith('.zip'))
      .sort()
    while (names.length > DIAGNOSTICS_MAX_BUNDLES) {
      const oldest = names.shift()
      if (!oldest) break
      try {
        unlinkSync(join(diagnosticsDir(), oldest))
      } catch {
        /* 忽略 */
      }
    }
  } catch {
    /* 忽略 */
  }
}

/**
 * 生成诊断包（本地 zip）。
 *
 * 只写应用自己的数据目录，不上传、不外发。
 */
export function exportDiagnosticsBundle(): DiagnosticsBundleResult {
  const createdAt = new Date()
  const stamp = createdAt
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .slice(0, 15)
  const target = join(diagnosticsDir(), 'awp-diagnostics-' + stamp + '.zip')

  const manifest = buildManifest()
  const entries: ZipEntry[] = [
    {
      name: 'manifest.json',
      data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8')
    },
    ...collectLogEntries()
  ]

  const zip = createZip(entries, createdAt)
  writeFileSync(target, zip)
  pruneBundles()
  log.info('导出诊断包', { target, files: entries.length, bytes: zip.length })

  return {
    path: target,
    files: entries.length,
    bytes: zip.length,
    createdAt: createdAt.toISOString()
  }
}

/** 诊断包是否还在（设置页展示用） */
export function latestDiagnosticsBundle(): string | null {
  try {
    const names = readdirSync(diagnosticsDir())
      .filter((name) => name.startsWith('awp-diagnostics-') && name.endsWith('.zip'))
      .sort()
    const last = names[names.length - 1]
    if (!last) return null
    const full = join(diagnosticsDir(), last)
    return existsSync(full) ? full : null
  } catch {
    return null
  }
}
