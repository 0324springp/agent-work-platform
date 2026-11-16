import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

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

// 必须在 native/agent-bridge 下执行，才能读取该目录的 .cargo/config.toml（rsproxy 镜像）
const bridgeDir = join(root, 'native', 'agent-bridge')
const result = spawnSync(cargo, ['build', '--release', '--locked', '--offline'], {
  stdio: 'inherit',
  cwd: bridgeDir
})

process.exit(result.status ?? 1)
