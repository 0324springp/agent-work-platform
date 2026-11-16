#!/usr/bin/env node
/**
 * 对已产出的 NSIS 安装包做 Authenticode 签名（打包与签名分离，不改 electron-builder 配置）。
 *
 * 零第三方依赖；未配置任何证书时只打印指引、不改动任何文件（退出码 0）。
 *
 * 用法：
 *   pnpm sign:release                 # 按环境变量签名并验签
 *   pnpm sign:release -- --verify    # 只验签，不改动文件
 *   pnpm sign:release -- --dry-run   # 只打印将要执行的命令（密码脱敏）
 *
 * 三选一提供证书（都通过环境变量，不写进仓库）：
 *   AWP_SIGN_PFX=<路径> + AWP_SIGN_PFX_PASSWORD=<密码>   .pfx / .p12 文件
 *   AWP_SIGN_SUBJECT=<证书主题子串>                       Windows 证书库 / USB token
 *   AWP_SIGN_SHA1=<指纹>                                 Windows 证书库 / USB token
 * 可选：
 *   AWP_SIGN_TSA=<RFC3161 时间戳服务 URL>  默认 http://timestamp.digicert.com
 *   AWP_SIGNTOOL=<signtool.exe 绝对路径>   默认自动在 Windows Kits 中查找
 *   AWP_SIGN_FILE=<要签名的文件>            默认 release/AgentWorkPlatform Setup <version>.exe
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const args = new Set(process.argv.slice(2))
const verifyOnly = args.has('--verify')
const dryRun = args.has('--dry-run')

const target = resolve(
  process.env.AWP_SIGN_FILE || join(root, 'release', `AgentWorkPlatform Setup ${pkg.version}.exe`)
)
const tsa = process.env.AWP_SIGN_TSA || 'http://timestamp.digicert.com'

/** 在 Windows Kits 中找 signtool.exe，PATH 里通常没有 */
function findSignTool() {
  if (process.env.AWP_SIGNTOOL) return process.env.AWP_SIGNTOOL
  const kits = join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin')
  if (existsSync(kits)) {
    const versions = readdirSync(kits).filter((v) => /^\d+\.\d+\.\d+\.\d+$/.test(v)).sort().reverse()
    for (const version of versions) {
      const candidate = join(kits, version, 'x64', 'signtool.exe')
      if (existsSync(candidate)) return candidate
    }
    const appCert = join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'App Certification Kit', 'signtool.exe')
    if (existsSync(appCert)) return appCert
  }
  return 'signtool.exe' // 交给 PATH 兜底，找不到会明确报错
}

/** 构造签名参数；返回 null 表示未配置证书 */
function buildSignArgs() {
  const base = ['sign', '/fd', 'SHA256', '/td', 'SHA256', '/tr', tsa, '/d', 'AgentWorkPlatform']
  const pfx = process.env.AWP_SIGN_PFX
  const subject = process.env.AWP_SIGN_SUBJECT
  const sha1 = process.env.AWP_SIGN_SHA1

  if (pfx) {
    if (!existsSync(pfx)) throw new Error(`AWP_SIGN_PFX 指向的文件不存在：${pfx}`)
    const password = process.env.AWP_SIGN_PFX_PASSWORD || ''
    return { args: [...base, '/f', pfx, '/p', password, target], password, mode: 'PFX 文件' }
  }
  if (subject) {
    return { args: [...base, '/s', 'MY', '/n', subject, target], password: null, mode: `证书库主题（${subject}）` }
  }
  if (sha1) {
    return { args: [...base, '/s', 'MY', '/sha1', sha1, target], password: null, mode: `证书库指纹（${sha1}）` }
  }
  return null
}

/** 验签：读 Authenticode 状态、发布者与时间戳证书 */
async function verify(file) {
  const quoted = file.replace(/'/g, "''")
  const script = [
    `$s = Get-AuthenticodeSignature -FilePath '${quoted}'`,
    `$ts = if ($s.TimeStamperCertificate) { $s.TimeStamperCertificate.Subject } else { '' }`,
    "($s.Status.ToString()) + '|' + ($s.SignerCertificate.Subject) + '|' + $ts"
  ].join('; ')
  const { stdout } = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 20000,
    windowsHide: true
  })
  const [status, subject, timestamp] = stdout.trim().split('|')
  return { status: status || 'Unknown', subject: subject || '—', timestamp: timestamp || '无' }
}

function printGuidance() {
  console.log(`
未配置签名证书，未改动任何文件。三种接法任选其一：

  # 1) 拿到 .pfx 的证书（SSL.com IV / 部分云签名可导出）
  $env:AWP_SIGN_PFX = 'D:\\certs\\awp.pfx'
  $env:AWP_SIGN_PFX_PASSWORD = '<密码>'
  pnpm sign:release

  # 2) USB token / 证书库（2023-06 后 OV/EV 私钥不能导出，主流是这种）
  $env:AWP_SIGN_SUBJECT = '证书主题里的姓名或组织名'
  pnpm sign:release

  # 3) 用指纹精确指定
  $env:AWP_SIGN_SHA1 = '<证书 SHA1 指纹>'
  pnpm sign:release

已签过名只想复核：pnpm sign:release -- --verify
只想看命令不执行：pnpm sign:release -- --dry-run
`.trim())
}

async function main() {
  console.log(`\n安装包签名 · AgentWorkPlatform ${pkg.version}\n`)

  if (!existsSync(target)) {
    console.error(`找不到安装包：${target}`)
    console.error('请先执行 pnpm dist 产出 NSIS 安装包。')
    process.exitCode = 1
    return
  }

  const current = await verify(target).catch(() => null)
  console.log(`  目标文件  ${target}`)
  console.log(`  当前签名  ${current ? `${current.status} / ${current.subject}` : '无法读取'}`)

  if (verifyOnly) {
    if (!current) {
      console.error('\n验签失败：无法读取签名信息。')
      process.exitCode = 1
    } else if (current.status !== 'Valid') {
      console.error('\n签名无效或未签名。')
      process.exitCode = 1
    } else {
      console.log(`  时间戳    ${current.timestamp}`)
      console.log('\n验签通过。')
    }
    return
  }

  const sign = buildSignArgs()
  if (sign == null) {
    printGuidance()
    return
  }

  if (current?.status === 'Valid') {
    console.log('\n  注意：该文件已有有效签名，本次将重新签名（证书轮换时属正常操作）。')
  }

  const signTool = findSignTool()
  const printable = sign.args.map((v, i) =>
    sign.password && i > 0 && sign.args[i - 1] === '/p' ? '******' : v
  )
  console.log(`\n  模式      ${sign.mode}`)
  console.log(`  签名工具  ${signTool}`)
  console.log(`  时间戳    ${tsa}`)
  console.log(`  命令      ${printable.join(' ')}\n`)

  if (dryRun) {
    console.log('dry-run：未执行签名，未改动任何文件。')
    return
  }

  try {
    const { stdout, stderr } = await exec(signTool, sign.args, { timeout: 180000, windowsHide: true })
    if (stdout?.trim()) console.log(stdout.trim())
    if (stderr?.trim()) console.log(stderr.trim())
  } catch (error) {
    console.error(`签名失败：${String(error.message || error).slice(0, 500)}`)
    console.error('常见原因：token 未插入 / PIN 未输入、证书库里没有匹配证书、时间戳服务器不可达。')
    process.exitCode = 1
    return
  }

  const after = await verify(target).catch(() => null)
  if (after?.status === 'Valid') {
    console.log(`\n签名完成：${after.subject}`)
    console.log(`时间戳：${after.timestamp}`)
    console.log('接着跑 pnpm verify:release 做完整产物自检。')
  } else {
    console.error(`\n签名后验签未通过（${after?.status || '无法读取'}），请人工复核。`)
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(`签名脚本异常：${String(error.message || error)}`)
  process.exitCode = 1
})
