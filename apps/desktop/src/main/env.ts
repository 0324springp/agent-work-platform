import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

let dataDirCache: string | null = null

/** 应用私有数据目录：%APPDATA%/AgentWorkPlatform/data */
export function getDataDir(): string {
  if (dataDirCache) return dataDirCache
  const dir = join(app.getPath('userData'), 'data')
  mkdirSync(dir, { recursive: true })
  dataDirCache = dir
  return dir
}

export function getDbPath(): string {
  return join(getDataDir(), 'app.db')
}

export function getScrollbackDir(): string {
  const dir = join(getDataDir(), 'scrollback')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function getLogDir(): string {
  const dir = join(getDataDir(), 'logs')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function getScrollbackPath(sessionId: string): string {
  return join(getScrollbackDir(), `${sessionId}.log`)
}

export function getMetaPath(sessionId: string): string {
  return join(getScrollbackDir(), `${sessionId}.meta.json`)
}

export function getTranscriptPath(sessionId: string): string {
  return join(getScrollbackDir(), `${sessionId}.txt`)
}
