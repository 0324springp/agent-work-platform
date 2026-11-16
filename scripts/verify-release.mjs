#!/usr/bin/env node
/**
 * 发布产物自检：检查 pnpm dist 的产物是否完整、原生依赖是否打进包。
 * 零第三方依赖，只读文件系统，不改动任何产物。
 * 用法：pnpm verify:release
 *      AWP_REQUIRE_SIGNATURE=1 pnpm verify:release   # 签名缺失由 WARN 升级为 FAIL
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const requireSignature = process.env.AWP_REQUIRE_SIGNATURE === '1'
const releaseDir = join(root, 'release')
const unpacked = join(releaseDir, 'win-unpacked')
const resources = join(unpacked, 'resources')
const native = join(resources, 'app.asar.unpacked', 'node_modules')
const installer = join(releaseDir, `AgentWorkPlatform Setup ${version}.exe`)

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

const checks = [
  { name: 'NSIS 安装包', path: installer, min: 50 * 1024 * 1024 },
  { name: '主程序 exe', path: join(unpacked, 'AgentWorkPlatform.exe'), min: 1024 },
  { name: '应用包 app.asar', path: join(resources, 'app.asar'), min: 1024 },
  { name: 'Rust bridge', path: join(resources, 'agent-bridge.exe'), min: 1024 },
  {
    name: 'better-sqlite3 (win32-x64)',
    path: join(native, 'better-sqlite3', 'prebuilds', 'win32-x64.node'),
    min: 1024
  },
  {
    name: 'node-pty ConPTY 运行时',
    path: join(native, 'node-pty', 'build', 'Release', 'conpty', 'conpty.dll'),
    min: 1024
  },
  {
    name: 'node-pty OpenConsole',
    path: join(native, 'node-pty', 'build', 'Release', 'conpty', 'OpenConsole.exe'),
    min: 1024
  },
  { name: '应用图标', path: join(root, 'apps', 'desktop', 'build', 'icon.ico'), min: 1024 }
]

function checkFile({ name, path, min }) {
  if (!existsSync(path)) return { name, status: 'FAIL', detail: '文件缺失' }
  const size = statSync(path).size
  if (size < min) return { name, status: 'FAIL', detail: `体积异常 ${formatSize(size)}` }
  return { name, status: 'PASS', detail: formatSize(size) }
}

/** 首发可能未签名，未签名只提示不算失败；AWP_REQUIRE_SIGNATURE=1 时升级为硬门禁 */
async function checkSignature() {
  if (process.platform !== 'win32' || !existsSync(installer)) {
    return { name: '代码签名', status: 'SKIP', detail: '非 Windows 或无安装包' }
  }
  const quoted = installer.replace(/'/g, "''")
  try {
    const { stdout } = await exec(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$s = Get-AuthenticodeSignature -FilePath '${quoted}'; $s.Status.ToString() + '|' + $s.SignerCertificate.Subject`
      ],
      { timeout: 20000, windowsHide: true }
    )
    const [status, subject] = stdout.trim().split('|')
    if (status === 'Valid') return { name: '代码签名', status: 'PASS', detail: subject || 'Valid' }
    return {
      name: '代码签名',
      status: requireSignature ? 'FAIL' : 'WARN',
      detail: `${status || '未知'} — ${requireSignature ? '严格模式要求有效签名' : '发布前需配置证书'}`
    }
  } catch (error) {
    return { name: '代码签名', status: 'SKIP', detail: `无法检查：${String(error).slice(0, 60)}` }
  }
}

const results = checks.map(checkFile)
results.push(await checkSignature())

console.log(`\n发布产物自检 · AgentWorkPlatform ${version}\n`)
const width = Math.max(...results.map((item) => item.name.length))
for (const item of results) {
  console.log(`  ${item.status.padEnd(5)}  ${item.name.padEnd(width)}  ${item.detail}`)
}

const failed = results.filter((item) => item.status === 'FAIL')
const warned = results.filter((item) => item.status === 'WARN')
console.log(`\n通过 ${results.filter((r) => r.status === 'PASS').length} 项，失败 ${failed.length} 项，待办 ${warned.length} 项`)
if (existsSync(installer)) {
  const { createHash } = await import('node:crypto')
  console.log(`\n安装包 SHA-256：${createHash('sha256').update(readFileSync(installer)).digest('hex')}`)
}
if (warned.length > 0) {
  console.log('提示：首发可能未签名，安装时提示「未知发布者」属预期状态，见 README「安装提示」。')
}
if (failed.length > 0) {
  const signatureMissing = failed.some((item) => item.name === '代码签名')
  console.error(signatureMissing
    ? '签名缺失：请先完成代码签名，或去掉 AWP_REQUIRE_SIGNATURE=1 重跑。'
    : '产物不完整，请先执行 pnpm dist 重新打包。')
  process.exitCode = 1
}
