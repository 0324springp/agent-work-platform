/**
 * 读 electron-builder 配置里的产品名（安装包文件名按它拼）。
 *
 * 配置已从 apps/desktop/electron-builder.yml 迁到 apps/desktop/electron-builder.config.mjs，
 * 两种形态都兼容，新的在前；都读不到才回落到默认名。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DEFAULT_PRODUCT_NAME = 'AgentWorkPlatform'

export function readProductName(root) {
  const candidates = [
    join(root, 'apps', 'desktop', 'electron-builder.config.mjs'),
    join(root, 'apps', 'desktop', 'electron-builder.yml')
  ]
  for (const config of candidates) {
    if (!existsSync(config)) continue
    const matched = readFileSync(config, 'utf8').match(/^\s*productName:\s*(.+)$/m)
    if (!matched) continue
    // mjs 里写作 productName: 'X',（带逗号），yml 里写作 productName: X
    const value = matched[1].trim().replace(/[,;]$/, '').trim()
    const name = value.replace(/^['"]|['"]$/g, '')
    if (name) return name
  }
  return DEFAULT_PRODUCT_NAME
}
