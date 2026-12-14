/**
 * 主进程侧的能力查询入口。
 *
 * 【本轮不接线】这个文件目前没有任何地方 import 它，
 * 存在的意义是先把「main 侧怎么按通道名查等级」这件事定下来，
 * 下一轮把闸门挂到 apps/desktop/src/main/ipc.ts 的 handle() 里时直接接上。
 *
 * 判定逻辑本身不在这里，全部来自 @awp/core（纯函数，可单测）：
 * - packages/core/src/capabilities.ts  三档模型 + 通道能力登记表
 * - packages/core/src/paths.ts           路径归一化与包含关系判定
 * - packages/core/src/operations.ts      危险操作判定器
 *
 * 这里只负责把「本机的事实」喂给判定器：
 * 哪些目录是工作区根、哪个是应用数据目录、怎么解析 junction/symlink。
 */

import { realpathSync } from 'node:fs'
import {
  capabilityOf,
  classifyOperation,
  type CapabilityLevel,
  type ChannelDefinition,
  type OperationContext,
  type OperationVerdict
} from '@awp/core'
import { listWorkspaces } from './db/repositories'
import { getDataDir } from './env'

/** 按通道名查能力登记；未登记返回 null */
export function channelCapability(channel: string): ChannelDefinition | null {
  return capabilityOf(channel)
}

/** 按通道名查能力等级；未登记返回 null */
export function channelCapabilityLevel(channel: string): CapabilityLevel | null {
  return capabilityOf(channel)?.capability ?? null
}

/** 这条通道在主进程侧是否真的被注册 / 引用 */
export function isChannelRegistered(channel: string): boolean {
  return capabilityOf(channel)?.registered ?? false
}

/**
 * 组装判定上下文：
 * - workspaceRoot：当前会话 / 仓库所在的工作区
 * - extraRoots：用户登记过的全部工作区
 * - appDataRoot：应用私有数据目录（默认可写根）
 * - realpath：解析 junction / symlink，否则只能做词法判定
 */
export function buildOperationContext(workspaceRoot?: string | null): OperationContext {
  const workspaces = listWorkspaces().map((item) => item.path)
  return {
    workspaceRoot: workspaceRoot ?? workspaces[0] ?? null,
    appDataRoot: getDataDir(),
    extraRoots: workspaces,
    realpath: (target: string) => realpathSync.native(target),
    flavor: 'win32'
  }
}

/**
 * 判定一次通道调用要不要拦、要不要二次确认。
 *
 * 下一轮的用法大致是：
 *   const verdict = evaluateChannelCall(channel, parsed.data)
 *   if (verdict.requiresConfirmation) { ...弹确认... }
 */
export function evaluateChannelCall(
  channel: string,
  args: unknown,
  context?: OperationContext
): OperationVerdict {
  return classifyOperation(channel, args, context ?? buildOperationContext())
}
