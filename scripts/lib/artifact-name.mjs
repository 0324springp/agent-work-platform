/**
 * 从 electron-builder 配置推导「安装包文件名」。
 *
 * 单一事实来源：electron-builder 的 artifactName。
 * 打包产物、latest.yml 里的 path / files[].url、.sha256、SHA256SUMS
 * 以及 release workflow 的上传清单，全部按这里算出来的名字走——
 * 只要大家都用同一个名字，线上资产名和清单里的名字就不会分叉。
 *
 * electron-builder 的命名规则（app-builder-lib 26.x）：
 *   - NSIS 安装包默认名是 `${productName} Setup ${version}.${ext}`（名字里有空格）；
 *   - 配置里写了 artifactName（顶层、平台段或 nsis 段）就以它为准，
 *     优先级见 app-builder-lib/out/platformPackager.js 的 artifactPatternConfig()。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readProductName } from './product-name.mjs'

/** electron-builder 的 NSIS 默认命名（注意名字里有空格） */
export const DEFAULT_ARTIFACT_NAME_PATTERN = '${productName} Setup ${version}.${ext}'

/**
 * 展开 artifactName 里的宏。
 *
 * 只支持本项目实际用到的三个宏；出现别的宏直接报错，
 * 免得拼出一个「看起来对、其实不对」的文件名。
 */
export function expandArtifactName(pattern, vars) {
  const expanded = pattern
    .replace(/\$\{productName\}/g, vars.productName)
    .replace(/\$\{version\}/g, vars.version)
    .replace(/\$\{ext\}/g, vars.ext)
  const rest = expanded.match(/\$\{[^}]+\}/g)
  if (rest) {
    throw new Error(
      `artifactName 里有暂不支持的宏：${rest.join(', ')}（只支持 ${productName} / ${version} / ${ext}）`
    )
  }
  return expanded
}

/**
 * 读出配置里的 artifactName 模板。
 *
 * 先直接 import 配置模块（最准）；配置读不到（不存在 / 语法错）时退回文本解析；
 * 都没有就用 electron-builder 的默认值。
 */
export async function readArtifactNamePattern(root) {
  const configPath = join(root, 'apps', 'desktop', 'electron-builder.config.mjs')
  try {
    const module = await import(pathToFileURL(configPath).href + '?t=' + Date.now())
    const pattern = module.default?.artifactName
    if (typeof pattern === 'string' && pattern.trim()) return pattern.trim()
  } catch {
    // 配置读不动就退回文本解析（真正的语法错误由 verify:packaging 报）
  }

  if (existsSync(configPath)) {
    const matched = readFileSync(configPath, 'utf8').match(/^artifactName:\s*(.+)$/m)
    if (matched) {
      const value = matched[1].trim().replace(/[,;]$/, '').trim()
      const name = value.replace(/^['"]|['"]$/g, '')
      if (name) return name
    }
  }
  return DEFAULT_ARTIFACT_NAME_PATTERN
}

/**
 * 算出当前版本下的安装包文件名。
 *
 * @param {string} root 仓库根目录
 * @param {string} version 版本号
 * @param {{ ext?: string }} options 扩展名，默认 exe
 */
export async function readArtifactName(root, version, options = {}) {
  const ext = options.ext ?? 'exe'
  const productName = options.productName ?? readProductName(root)
  const pattern = await readArtifactNamePattern(root)
  return expandArtifactName(pattern, { productName, version, ext })
}
