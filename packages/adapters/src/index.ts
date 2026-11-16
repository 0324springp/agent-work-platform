import type { AgentManifest } from '@awp/core'

/**
 * 适配器接口：每种 control 模式对应一类实现。
 * - pty      → 内嵌终端（M1）
 * - window   → 进程监护 + 缩略图（M3）
 * - readonly → 仅历史与改动（M2/M4）
 */
export interface AgentAdapter {
  readonly manifest: AgentManifest
  readonly control: AgentManifest['control']
}

/** M1 只实现 PTY 适配器的运行部分，见 apps/desktop/src/main/pty。 */
export const ADAPTER_PACKAGE_VERSION = '0.1.0'
