import { safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  ByokModelDef,
  ByokProviderConfig,
  ByokProviderSaveInput
} from '@awp/core'
import { getDataDir } from '../env'

interface StoredProviderRecord {
  id: string
  name: string
  baseUrl: string
  /** Electron safeStorage 加密后的 Base64 字符串；若系统不支持加密则为空 */
  apiKeyEncrypted: string
  /** safeStorage 不可用时的兜底提示标记（仅在 Linux 无 keyring 等极端场景） */
  apiKeyPlainFallback?: string
  models: ByokModelDef[]
  createdAt: number
  updatedAt: number
}

interface VaultFile {
  version: 1
  providers: StoredProviderRecord[]
}

function getVaultPath(): string {
  return join(getDataDir(), 'native-agent', 'vault.enc.json')
}

function readVault(): VaultFile {
  const file = getVaultPath()
  if (!existsSync(file)) return { version: 1, providers: [] }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<VaultFile>
    if (Array.isArray(raw.providers)) {
      return { version: 1, providers: raw.providers }
    }
  } catch {
    // 损坏时退回空列表，避免阻塞启动
  }
  return { version: 1, providers: [] }
}

function writeVault(vault: VaultFile): void {
  const file = getVaultPath()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(vault, null, 2), 'utf8')
}

function encryptSecret(secret: string): { encrypted: string; plainFallback?: string } {
  const trimmed = secret.trim()
  if (!trimmed) return { encrypted: '' }
  if (safeStorage.isEncryptionAvailable()) {
    return { encrypted: safeStorage.encryptString(trimmed).toString('base64') }
  }
  return { encrypted: '', plainFallback: trimmed }
}

function decryptSecret(record: StoredProviderRecord): string {
  if (record.apiKeyEncrypted) {
    if (!safeStorage.isEncryptionAvailable()) return ''
    try {
      return safeStorage.decryptString(Buffer.from(record.apiKeyEncrypted, 'base64'))
    } catch {
      return ''
    }
  }
  return record.apiKeyPlainFallback ?? ''
}

function maskKey(key: string): string | undefined {
  if (!key) return undefined
  if (key.length <= 8) return '****'
  return `${key.slice(0, 4)}…${key.slice(-4)}`
}

function toPublicConfig(record: StoredProviderRecord): ByokProviderConfig {
  const key = decryptSecret(record)
  return {
    id: record.id,
    name: record.name,
    baseUrl: record.baseUrl,
    hasApiKey: Boolean(key),
    apiKeyPreview: maskKey(key),
    models: record.models,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  }
}

export function listByokProviderConfigs(): ByokProviderConfig[] {
  return readVault().providers.map(toPublicConfig)
}

export function getByokProviderWithSecret(
  id: string
): { config: ByokProviderConfig; apiKey: string } | null {
  const record = readVault().providers.find((p) => p.id === id)
  if (!record) return null
  return {
    config: toPublicConfig(record),
    apiKey: decryptSecret(record)
  }
}

export function saveByokProviderConfig(input: ByokProviderSaveInput): ByokProviderConfig {
  const vault = readVault()
  const now = Date.now()
  const normalizedBaseUrl = input.baseUrl.trim().replace(/\/+$/, '')

  if (input.id) {
    const idx = vault.providers.findIndex((p) => p.id === input.id)
    if (idx !== -1) {
      const prev = vault.providers[idx]
      const nextSecret =
        input.apiKey !== undefined && input.apiKey.trim().length > 0
          ? encryptSecret(input.apiKey)
          : { encrypted: prev.apiKeyEncrypted, plainFallback: prev.apiKeyPlainFallback }
      const updated: StoredProviderRecord = {
        ...prev,
        name: input.name.trim(),
        baseUrl: normalizedBaseUrl,
        apiKeyEncrypted: nextSecret.encrypted,
        apiKeyPlainFallback: nextSecret.plainFallback,
        models: input.models,
        updatedAt: now
      }
      vault.providers[idx] = updated
      writeVault(vault)
      return toPublicConfig(updated)
    }
  }

  const secret = encryptSecret(input.apiKey ?? '')
  const created: StoredProviderRecord = {
    id: input.id?.trim() || `byok-${randomUUID().slice(0, 8)}`,
    name: input.name.trim(),
    baseUrl: normalizedBaseUrl,
    apiKeyEncrypted: secret.encrypted,
    apiKeyPlainFallback: secret.plainFallback,
    models: input.models,
    createdAt: now,
    updatedAt: now
  }
  vault.providers.push(created)
  writeVault(vault)
  return toPublicConfig(created)
}

export function deleteByokProviderConfig(id: string): void {
  const vault = readVault()
  vault.providers = vault.providers.filter((p) => p.id !== id)
  writeVault(vault)
}
