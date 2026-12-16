/**
 * 演示模式的数据（产品内「首次体验」用）。
 *
 * 边界（重要）：
 * - 桩 Agent：只是几行预置文本，**不拉起任何进程、不联网、不写磁盘**；
 * - 假 diff：内置在安装包里的样例改动，不来自任何真实仓库；
 * - 演示模式里的「接受 / 回滚」只改内存里的这份样例数据，
 *   不会写回用户磁盘，因此不触碰破坏性操作语义。
 *
 * P2-2（示例工作区 / 演示模式）的后续范围见 docs/DEVELOPMENT-PLAN-v0.2.md。
 */
import type { ChangeFile, ChangeHunk } from '@awp/core'

/** 演示 Agent 的 id（不与任何真实 Agent 重名） */
export const DEMO_AGENT_ID = 'demo'

/** 演示 Agent 的展示名 */
export const DEMO_AGENT_NAME = '演示 Agent'

/** 演示工作区的名字（只是显示用，不会真的建目录） */
export const DEMO_WORKSPACE_NAME = 'demo-project'

/** 演示会话里给 Agent 的任务描述 */
export const DEMO_PROMPT = '给 demo 项目加一个 greetAll 函数，并补上导出'

/** 桩 Agent 的终端输出（模拟一次真实会话的滚动输出） */
export const DEMO_TERMINAL_LINES: readonly string[] = [
  '$ demo-agent --task "给 demo 项目加一个 greetAll 函数，并补上导出"',
  '· 读取 src/demo/greet.ts',
  '· 写入 src/demo/greet.ts（+11 / -4）',
  '· 写入 src/demo/index.ts（+4）',
  '完成：2 个文件被修改。到「审阅」里看看改了什么。'
]

const GREET_PATCH = [
  '--- a/src/demo/greet.ts',
  '+++ b/src/demo/greet.ts',
  '@@ -1,4 +1,11 @@',
  "-export function greet(name: string): string {",
  "-  return 'Hello'",
  '-}',
  '+export function greet(name: string): string {',
  '+  if (!name) {',
  "+    return 'Hello, stranger'",
  '+  }',
  '+  return `Hello, ${name}`',
  '+}',
  '+',
  '+export function greetAll(names: string[]): string[] {',
  '+  return names.map(greet)',
  '+}',
  '@@ -8,3 +15,3 @@',
  "-export const VERSION = '1.0.0'",
  "+export const VERSION = '1.1.0'",
  ''
].join('\n')

const INDEX_PATCH = [
  '--- /dev/null',
  '+++ b/src/demo/index.ts',
  '@@ -0,0 +1,4 @@',
  "+export { greet, greetAll } from './greet'",
  "+export { VERSION } from './greet'",
  '+',
  "+console.log(greet('demo'))",
  ''
].join('\n')

function hunk(index: number, header: string, additions: number, deletions: number): ChangeHunk {
  return { index, header, additions, deletions, status: 'pending' }
}

/**
 * 生成一份全新的演示改动集合。
 *
 * 每次调用都返回新对象：向导里点「接受 / 回滚」改的是内存副本，
 * 不会污染模块级常量，也不会写到任何磁盘。
 */
export function createDemoFiles(now: number = Date.now()): ChangeFile[] {
  return [
    {
      id: 0,
      changeSetId: 'demo',
      path: 'src/demo/greet.ts',
      oldPath: null,
      status: 'modified',
      additions: 11,
      deletions: 4,
      patch: GREET_PATCH,
      hunks: [hunk(0, '@@ -1,4 +1,11 @@', 10, 3), hunk(1, '@@ -8,3 +15,3 @@', 1, 1)],
      reviewed: 'pending',
      updatedAt: now
    },
    {
      id: 1,
      changeSetId: 'demo',
      path: 'src/demo/index.ts',
      oldPath: null,
      status: 'added',
      additions: 4,
      deletions: 0,
      patch: INDEX_PATCH,
      hunks: [hunk(0, '@@ -0,0 +1,4 @@', 4, 0)],
      reviewed: 'pending',
      updatedAt: now
    }
  ]
}
