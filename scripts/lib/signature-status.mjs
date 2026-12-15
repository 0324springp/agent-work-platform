#!/usr/bin/env node
/**
 * 发布产物的签名状态判定。
 *
 * 核心取舍：「有没有内嵌 Authenticode 签名」不依赖宿主工具。
 *
 *   - 内嵌签名写在 PE 的 Certificate Table（数据目录第 4 项）里。表为空 ⇒ 文件没有内嵌
 *     签名 ⇒ 一定是未签名。这一步纯读文件，Windows / Linux 都能判，CI runner 上一样。
 *   - 「签名是否有效」才需要问操作系统（Get-AuthenticodeSignature / WinVerifyTrust），
 *     这一步依赖宿主有没有可用的 PowerShell。工具缺失或调用失败时，只影响有效性判定，
 *     不影响「是否已签名」判定：没有可用校验器时，未签名产物照样能被认出来。
 *
 * 为什么这么切：GitHub 的 windows runner 上宿主 PowerShell 的签名查询并非始终可用
 * （Windows Server 2025 镜像上调用 Get-AuthenticodeSignature 会非零退出），而发布门禁
 * 不能因为「问不到状态」就把签名这一项既当未签名又当校验失败。
 *
 * 局限：目录签名（catalog signature）不写进 PE，本模块认不出来。
 * electron-builder 产出的 NSIS 安装包不走目录签名，对发布门禁没有影响。
 */
import { execFile } from 'node:child_process'
import { closeSync, openSync, readSync } from 'node:fs'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** PE 数据目录索引：4 = Certificate Table（Authenticode 签名所在处） */
const CERTIFICATE_DIRECTORY = 4

/** 宿主上可用的签名查询工具，按优先级尝试 */
const PROBE_COMMANDS = ['powershell', 'pwsh']

/**
 * 读 PE 头：机器类型 + 内嵌签名表。
 *
 * 返回 null 表示不是合法 PE（读不出来时调用方按「无法判定」处理，不猜）。
 */
export function readPeInfo(file) {
  let fd = null
  try {
    fd = openSync(file, 'r')
    const dos = Buffer.alloc(0x40)
    if (readSync(fd, dos, 0, dos.length, 0) < 0x40) return null
    if (dos[0] !== 0x4d || dos[1] !== 0x5a) return null
    const peOffset = dos.readUInt32LE(0x3c)
    if (peOffset < 0 || peOffset > 0x10000000) return null

    const header = Buffer.alloc(0x120)
    const read = readSync(fd, header, 0, header.length, peOffset)
    if (read < 24) return null
    if (header.readUInt32LE(0) !== 0x00004550) return null

    const machine = header.readUInt16LE(4)
    const sizeOfOptionalHeader = header.readUInt16LE(20)
    const optionalOffset = 24

    let hasEmbeddedSignature = false
    let certOffset = 0
    let certSize = 0
    if (read >= optionalOffset + 2) {
      const magic = header.readUInt16LE(optionalOffset)
      // PE32+（0x20b）的数据目录在可选头 +112 处，PE32（0x10b）在 +96 处
      const directoryBase = magic === 0x20b ? 112 : magic === 0x10b ? 96 : null
      if (
        directoryBase !== null &&
        sizeOfOptionalHeader >= directoryBase + CERTIFICATE_DIRECTORY * 8 + 8
      ) {
        const entry = optionalOffset + directoryBase + CERTIFICATE_DIRECTORY * 8
        if (read >= entry + 8) {
          certOffset = header.readUInt32LE(entry)
          certSize = header.readUInt32LE(entry + 4)
          hasEmbeddedSignature = certSize > 0
        }
      }
    }
    return { machine, hasEmbeddedSignature, certOffset, certSize }
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** 把 probe 的失败原因压成一行能进 CI 日志的说明 */
function describeProbeError(error) {
  if (error?.code === 'ENOENT') return '命令不存在（ENOENT）'
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
  const firstLine = stderr.split(/\r?\n/).find((line) => line.trim().length > 0) ?? ''
  if (firstLine) return firstLine
  const message = typeof error?.message === 'string' ? error.message.split(/\r?\n/)[0] : ''
  return message.trim() || '未知错误'
}

/**
 * 问操作系统签名状态（需要宿主有可用的 Windows PowerShell / PowerShell 7）。
 * 工具缺失或调用失败时抛错，由调用方按 PE 内嵌签名表兜底。
 */
export async function probeAuthenticode(file, { probeCommand, timeout = 30000 } = {}) {
  const quoted = file.replace(/'/g, "''")
  const script = [
    "$s = Get-AuthenticodeSignature -FilePath '" + quoted + "'",
    "$ts = if ($s.TimeStamperCertificate) { $s.TimeStamperCertificate.Subject } else { '' }",
    "($s.Status.ToString()) + '|' + ($s.SignerCertificate.Subject) + '|' + $ts"
  ].join('; ')

  const commands = probeCommand ? [probeCommand] : PROBE_COMMANDS
  const failures = []
  for (const command of commands) {
    try {
      const { stdout } = await exec(
        command,
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout, windowsHide: true }
      )
      const parts = stdout.trim().split('|')
      return {
        status: parts[0] || 'Unknown',
        subject: parts[1] || '',
        timestamp: parts[2] || '',
        command
      }
    } catch (error) {
      failures.push(command + '：' + describeProbeError(error))
    }
  }
  throw new Error(failures.join('；'))
}

/**
 * 汇总签名状态：
 *   Valid       有签名且有效
 *   NotSigned   没有内嵌签名 ⇒ 一定未签名
 *   其他状态    有内嵌签名但无法确认有效性（fail-closed，发布门禁不放行）
 *
 * source 说明判定来源：'os' = 操作系统校验器，'pe' = PE 内嵌签名表兜底。
 */
export async function readSignatureStatus(file, options = {}) {
  const info = readPeInfo(file)

  let probe = null
  let probeError = null
  try {
    probe = await probeAuthenticode(file, options)
  } catch (error) {
    probeError = error instanceof Error ? error.message : String(error)
  }

  if (probe) {
    if (probe.status === 'Valid') {
      return {
        status: 'Valid',
        subject: probe.subject,
        timestamp: probe.timestamp,
        source: 'os',
        command: probe.command
      }
    }
    if (probe.status === 'NotSigned') {
      return { status: 'NotSigned', subject: '', timestamp: '', source: 'os', command: probe.command }
    }
    if (probe.status !== 'UnknownError') {
      return {
        status: probe.status,
        subject: probe.subject,
        timestamp: probe.timestamp,
        source: 'os',
        command: probe.command
      }
    }
  }

  // 操作系统没给出结论（或校验器不可用）：按 PE 内嵌签名表兜底
  if (info && !info.hasEmbeddedSignature) {
    return {
      status: 'NotSigned',
      source: 'pe',
      note: probe
        ? '操作系统校验器返回 ' + probe.status + '，已改按 PE 内嵌签名表判定（没有内嵌签名）'
        : '宿主签名校验器不可用（' + probeError + '），已按 PE 内嵌签名表判定（没有内嵌签名）'
    }
  }
  return {
    status: 'UnknownError',
    source: 'pe',
    note: info
      ? probe
        ? '操作系统校验器返回 ' + probe.status + '，已按 PE 内嵌签名表判定（存在内嵌签名，无法确认有效性）'
        : '宿主签名校验器不可用（' + probeError + '），存在内嵌签名但无法确认有效性'
      : '文件不是合法的 PE，无法判定签名状态'
  }
}
