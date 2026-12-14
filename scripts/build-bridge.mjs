#!/usr/bin/env node
/**
 * 编译 native/agent-bridge（Rust 原生助手）。
 *
 * 默认行为：`cargo build --release --locked`，走官方 crates.io 源。
 * GitHub Actions 的干净 runner 没有本地 crate 缓存，联网构建才能复现。
 *
 * 之前这里写的是 `--offline`：它要求 Cargo.lock 里的每个 crate 都已经在本机
 * `~/.cargo/registry` 缓存里。干净 runner 上必然失败，实际报错是：
 *   error: no matching package named `anyhow` found
 *   location searched: crates.io index
 *   note: offline mode (via `--offline`) can sometimes cause surprising resolution failures
 *
 * 环境变量（全部可选）：
 *   AWP_CARGO_MIRROR=rsproxy    强制用 rsproxy 镜像（国内网络）
 *   AWP_CARGO_MIRROR=crates.io  强制用官方 crates.io（不做自动回退）
 *   AWP_CARGO_OFFLINE=1         强制 --offline（仅本机缓存已就绪时用）
 *   AWP_CARGO_PROFILE=debug     编译 debug 版本（本地快速迭代）
 *   CARGO=<路径>                指定 cargo 可执行文件
 *
 * 什么都不设时：先看「crates.io 不可用」记号（失败一次记 7 天），再探测连通性（3 秒超时）；
 * 两者任一命中就直接用 rsproxy 镜像，下载中途因网络失败也会自动回退一次并记号。
 * CI 上 crates.io 正常，永远走官方源。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'

const root = resolve(import.meta.dirname, '..')
const candidates = [
  process.env.CARGO,
  join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo'),
  'cargo'
].filter(Boolean)

const cargo = candidates.find((candidate) => candidate === 'cargo' || existsSync(candidate))
if (!cargo) {
  console.error('未找到 cargo。请先安装 Rust：https://rustup.rs')
  process.exit(1)
}

// 必须在 native/agent-bridge 下执行，才能读到该目录的 .cargo/config.toml
const bridgeDir = join(root, 'native', 'agent-bridge')
const mirrorConfig = '.cargo/config.rsproxy.toml'

const profile = process.env.AWP_CARGO_PROFILE === 'debug' ? 'debug' : 'release'
const mirror = (process.env.AWP_CARGO_MIRROR || '').trim().toLowerCase()
const offline = process.env.AWP_CARGO_OFFLINE === '1'

const baseArgs = ['build', '--locked']
if (profile === 'release') baseArgs.push('--release')

/** 疑似网络 / 源不可达的特征，用来判断能不能换源重试 */
const NETWORK_ERROR =
  /transfer too slow|spurious network error|failed to get|unable to update registry|error sending request|connection reset|timed out|network failure|could not resolve host|failed to download/i

/**
 * 「crates.io 不可用」的记号文件。
 *
 * 国内网络直连 crates.io 常见两种情况：完全连不上（探测能发现），或者能连上但传不动
 * （探测偶尔会侥幸成功，真正下载时卡满 30s 才报错）。后者每次都要白等一两分钟，
 * 所以失败一次就记下来，TTL 内直接走镜像。
 */
const MARKER_FILE = join(bridgeDir, 'target', '.crates-io-unreachable.json')
/** 记号有效期：7 天后重新尝试官方源 */
const MARKER_TTL_MS = 7 * 24 * 60 * 60 * 1000

function markerAge() {
  try {
    const parsed = JSON.parse(readFileSync(MARKER_FILE, 'utf8'))
    const at = Number(parsed.at)
    return Number.isFinite(at) ? Date.now() - at : null
  } catch {
    return null
  }
}

/** 记号还在有效期内 → 认为官方源不可用 */
function cratesIoMarkedUnreachable() {
  const age = markerAge()
  return age !== null && age < MARKER_TTL_MS
}

function markCratesIoUnreachable() {
  try {
    mkdirSync(dirname(MARKER_FILE), { recursive: true })
    writeFileSync(MARKER_FILE, JSON.stringify({ at: Date.now() }), 'utf8')
  } catch {
    /* 记不住就算了，下次多等一会儿而已 */
  }
}

/** crates.io 的 sparse index 探测地址：能连上就说明官方源可用 */
const CRATES_IO_PROBE = 'https://index.crates.io/config.json'
/** 探测超时（毫秒）。国内网络直连 crates.io 常常是「连上但传不动」，这里宁可判不可达 */
const PROBE_TIMEOUT_MS = 3000

/** 探测 crates.io 是否可达；不可达返回 false（不抛异常） */
async function probeCratesIo() {
  try {
    const response = await fetch(CRATES_IO_PROBE, {
      method: 'GET',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    return response.ok
  } catch {
    return false
  }
}

function buildAttempts(cratesIoReachable) {
  if (offline) {
    return [{ source: '本机缓存（offline）', args: [...baseArgs, '--offline'] }]
  }
  if (mirror === 'rsproxy') {
    return [{ source: 'rsproxy 镜像（--config ' + mirrorConfig + '）', args: [...baseArgs, '--config', mirrorConfig] }]
  }
  if (mirror === 'crates.io' || mirror === 'cratesio') {
    return [{ source: '官方 crates.io', args: baseArgs }]
  }
  if (!cratesIoReachable) {
    return [{ source: 'rsproxy 镜像（crates.io 探测不可达）', args: [...baseArgs, '--config', mirrorConfig] }]
  }
  return [
    { source: '官方 crates.io', args: baseArgs },
    { source: 'rsproxy 镜像（自动回退）', args: [...baseArgs, '--config', mirrorConfig] }
  ]
}

/** 跑一次 cargo，实时透传输出，同时收集输出用于判断失败原因 */
function runCargo(args) {
  return new Promise((resolveRun) => {
    const child = spawn(cargo, args, { stdio: ['inherit', 'pipe', 'pipe'], cwd: bridgeDir })
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk.toString()
      process.stdout.write(chunk)
    })
    child.stderr.on('data', (chunk) => {
      output += chunk.toString()
      process.stderr.write(chunk)
    })
    child.on('error', (error) => {
      console.error(`[build:bridge] 无法执行 cargo：${error.message}`)
      resolveRun({ code: 1, output })
    })
    child.on('close', (code) => resolveRun({ code: code ?? 1, output }))
  })
}

// 没指定源时：先看「上次判死」记号，再做一次连通性探测。
// 两者都是为了避免在国内网络下白等 crates.io 的 30s 超时；CI 上两者都不会命中，
// 永远走官方源。
let cratesIoReachable = true
if (!offline && mirror !== 'rsproxy' && mirror !== 'crates.io' && mirror !== 'cratesio') {
  if (cratesIoMarkedUnreachable()) {
    cratesIoReachable = false
    console.log('[build:bridge] crates.io 近期被判为不可用（7 天内），直接使用 rsproxy 镜像')
  } else {
    cratesIoReachable = await probeCratesIo()
    if (!cratesIoReachable) {
      console.log(
        `[build:bridge] crates.io 探测不可达（${PROBE_TIMEOUT_MS}ms 超时），直接使用 rsproxy 镜像`
      )
    }
  }
}

const attempts = buildAttempts(cratesIoReachable)
if (attempts.length > 1 && !existsSync(join(bridgeDir, mirrorConfig))) {
  console.error(`[build:bridge] 缺少镜像配置 ${mirrorConfig}，无法自动回退`)
  process.exit(1)
}

for (let index = 0; index < attempts.length; index += 1) {
  const attempt = attempts[index]
  console.log(`[build:bridge] profile=${profile} source=${attempt.source}`)
  const result = await runCargo(attempt.args)
  if (result.code === 0) {
    console.log(`[build:bridge] 完成：${join(bridgeDir, 'target', profile, 'agent-bridge.exe')}`)
    process.exit(0)
  }
  const isLast = index === attempts.length - 1
  if (!isLast && NETWORK_ERROR.test(result.output)) {
    console.error(
      '[build:bridge] crates.io 拉取失败，判定为网络不可达，自动改用 rsproxy 镜像重试一次。'
    )
    markCratesIoUnreachable()
    continue
  }
  console.error(
    `[build:bridge] 编译失败（退出码 ${result.code}）。\n` +
      '  若是 crate 拉不下来：检查网络，或显式指定镜像 $env:AWP_CARGO_MIRROR=\'rsproxy\' pnpm build:bridge'
  )
  process.exit(result.code)
}
