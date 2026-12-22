import { lstatSync, statSync } from 'node:fs'
import { isExecutableFileStats } from '@awp/core'
import { isMsixAppExecutionAlias } from './msix-fs'

/**
 * 一个路径能不能当可执行文件用。
 *
 * 0 字节文件与 Store 应用执行别名（reparse point）都不是普通 exe：
 *   · 0 字节文件根本跑不起来；
 *   · 别名的 stat 会 EACCES（existsSync 直接返回 false），直接 CreateProcess
 *     在已有实例时也只拿得到一个秒退的转发壳 pid，窗口匹配更是对不上。
 * 普通符号链接仍然可用：跟随后是真实文件即可。
 */
export function isUsableExecutable(path: string): boolean {
  try {
    const stats = lstatSync(path)
    if (stats.isSymbolicLink()) {
      if (isMsixAppExecutionAlias(path)) return false
      const target = statSync(path)
      return isExecutableFileStats({ size: target.size, isFile: target.isFile() })
    }
    return isExecutableFileStats({ size: stats.size, isFile: stats.isFile() })
  } catch {
    /* 无权限 / 不存在 */
    return false
  }
}
