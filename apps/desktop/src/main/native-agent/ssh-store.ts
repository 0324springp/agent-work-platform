import { safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SshHostConfig, SshHostSaveInput } from '@awp/core'
import { getDataDir } from '../env'

interface StoredSshHost {
  id: string
  name: string
  host: string
  port: number
  user: string
  remotePath?: string
  privateKeyPath?: string
  passwordEncrypted: string
  passwordPlainFallback?: string
  createdAt: number
  updatedAt: number
}

interface SshStoreFile {
  version: 1
  hosts: StoredSshHost[]
}

function getStorePath(): string {
  return join(getDataDir(), 'native-agent', 'ssh-hosts.enc.json')
}

function readStore(): SshStoreFile {
  const file = getStorePath()
  if (!existsSync(file)) return { version: 1, hosts: [] }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<SshStoreFile>
    if (Array.isArray(raw.hosts)) return { version: 1, hosts: raw.hosts }
  } catch {
    // 忽略损坏文件
  }
  return { version: 1, hosts: [] }
}

function writeStore(store: SshStoreFile): void {
  const file = getStorePath()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(store, null, 2), 'utf8')
}

function encryptPassword(password: string): { encrypted: string; plainFallback?: string } {
  if (!password) return { encrypted: '' }
  if (safeStorage.isEncryptionAvailable()) {
    return { encrypted: safeStorage.encryptString(password).toString('base64') }
  }
  return { encrypted: '', plainFallback: password }
}

function toPublicHost(record: StoredSshHost): SshHostConfig {
  return {
    id: record.id,
    name: record.name,
    host: record.host,
    port: record.port,
    user: record.user,
    remotePath: record.remotePath,
    privateKeyPath: record.privateKeyPath,
    hasPassword: Boolean(record.passwordEncrypted || record.passwordPlainFallback),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  }
}

export function listSshHosts(): SshHostConfig[] {
  return readStore().hosts.map(toPublicHost)
}

export function saveSshHost(input: SshHostSaveInput): SshHostConfig {
  const store = readStore()
  const now = Date.now()
  const port = Number.isInteger(input.port) && (input.port ?? 0) > 0 ? Number(input.port) : 22

  if (input.id) {
    const idx = store.hosts.findIndex((h) => h.id === input.id)
    if (idx !== -1) {
      const prev = store.hosts[idx]
      const nextPwd =
        input.password !== undefined && input.password.length > 0
          ? encryptPassword(input.password)
          : { encrypted: prev.passwordEncrypted, plainFallback: prev.passwordPlainFallback }
      const updated: StoredSshHost = {
        ...prev,
        name: input.name.trim(),
        host: input.host.trim(),
        port,
        user: input.user.trim(),
        remotePath: input.remotePath?.trim() || undefined,
        privateKeyPath: input.privateKeyPath?.trim() || undefined,
        passwordEncrypted: nextPwd.encrypted,
        passwordPlainFallback: nextPwd.plainFallback,
        updatedAt: now
      }
      store.hosts[idx] = updated
      writeStore(store)
      return toPublicHost(updated)
    }
  }

  const pwd = encryptPassword(input.password ?? '')
  const created: StoredSshHost = {
    id: input.id?.trim() || `ssh-${randomUUID().slice(0, 8)}`,
    name: input.name.trim(),
    host: input.host.trim(),
    port,
    user: input.user.trim(),
    remotePath: input.remotePath?.trim() || undefined,
    privateKeyPath: input.privateKeyPath?.trim() || undefined,
    passwordEncrypted: pwd.encrypted,
    passwordPlainFallback: pwd.plainFallback,
    createdAt: now,
    updatedAt: now
  }
  store.hosts.push(created)
  writeStore(store)
  return toPublicHost(created)
}

export function deleteSshHost(id: string): void {
  const store = readStore()
  store.hosts = store.hosts.filter((h) => h.id !== id)
  writeStore(store)
}
