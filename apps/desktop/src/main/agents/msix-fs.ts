import { existsSync, lstatSync, readdirSync, readlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isMsixPackageTarget } from '@awp/core'

/**
 * Store 应用「应用执行别名」的文件层判定。
 *
 * 别名是 reparse point：Windows 11 上位于
 * %LOCALAPPDATA%\Microsoft\WindowsApps\<包家族名>\<别名>.exe，
 * Windows 10 上则是 %LOCALAPPDATA%\Microsoft\WindowsApps\<别名>.exe。
 * 它指向受保护包目录里的真实 exe，但不是普通可执行文件：
 * stat 跟随 reparse 会 EACCES，直接启动在已有实例时只得到秒退的转发壳。
 */

/** 应用执行别名所在的根目录 */
export function windowsAppsAliasRoot(): string {
  return join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps')
}

/** 读一个 reparse point 的链接目标；不是链接则返回 null */
export function readLinkTarget(path: string): string | null {
  try {
    const stats = lstatSync(path)
    if (!stats.isSymbolicLink()) return null
    return readlinkSync(path)
  } catch {
    return null
  }
}

/** 这个路径是不是 Store 应用执行别名（链接目标落在受保护包目录里） */
export function isMsixAppExecutionAlias(path: string): boolean {
  const target = readLinkTarget(path)
  if (!target) return false
  return isMsixPackageTarget(target)
}

/** 别名指向的真实可执行文件；不是别名则返回 null */
export function resolveAliasTarget(path: string): string | null {
  const target = readLinkTarget(path)
  if (!target || !isMsixPackageTarget(target)) return null
  return target
}

/**
 * 从某个包家族名的别名目录里反查真实 exe（不需要 PowerShell）。
 * 目录形如 %LOCALAPPDATA%\Microsoft\WindowsApps\OpenAI.Codex_2p2nqsd0c76g0\
 * 里面的别名各自指向包目录里的真实文件；按 exe 文件名挑出主程序。
 */
export function resolveAliasExe(familyName: string, exeNames: string[]): string | null {
  const dir = join(windowsAppsAliasRoot(), familyName)
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return null
  }
  const wanted = new Set(exeNames.map((name) => name.toLowerCase()))
  if (wanted.size === 0) return null
  for (const entry of entries) {
    if (!entry.toLowerCase().endsWith('.exe')) continue
    const target = resolveAliasTarget(join(dir, entry))
    if (!target) continue
    if (!wanted.has(basename(target).toLowerCase())) continue
    if (!existsSync(target)) continue
    return target
  }
  return null
}
