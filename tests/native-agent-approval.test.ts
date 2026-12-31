import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyToolRisk,
  createDesktopApprovalExtension,
  SAFE_READ_TOOLS,
  summarizeToolCall
} from '../apps/desktop/src/main/native-agent/approval-extension'

test('SAFE_READ_TOOLS 只包含只读工具', () => {
  assert.equal(SAFE_READ_TOOLS.has('read'), true)
  assert.equal(SAFE_READ_TOOLS.has('grep'), true)
  assert.equal(SAFE_READ_TOOLS.has('find'), true)
  assert.equal(SAFE_READ_TOOLS.has('ls'), true)
  assert.equal(SAFE_READ_TOOLS.has('write'), false)
  assert.equal(SAFE_READ_TOOLS.has('edit'), false)
  assert.equal(SAFE_READ_TOOLS.has('powershell'), false)
  assert.equal(SAFE_READ_TOOLS.has('bash'), false)
})

test('classifyToolRisk 正确区分 low / medium / high', () => {
  assert.equal(classifyToolRisk('read'), 'low')
  assert.equal(classifyToolRisk('edit'), 'medium')
  assert.equal(classifyToolRisk('write'), 'medium')
  assert.equal(classifyToolRisk('powershell'), 'high')
  assert.equal(classifyToolRisk('bash'), 'high')
})

test('summarizeToolCall 返回可读中文摘要', () => {
  assert.match(summarizeToolCall('write', { path: 'src/a.ts' }), /写入文件：src\/a\.ts/)
  assert.match(summarizeToolCall('powershell', { command: 'npm test' }), /执行命令：npm test/)
})

test('createDesktopApprovalExtension: 只读放行、deny 阻断、allow_session 记住选择', async () => {
  const decisions: Array<'allow_once' | 'allow_session' | 'deny'> = [
    'deny',
    'allow_session'
  ]
  let calls = 0

  const handlers = new Map<string, (event: unknown) => Promise<unknown>>()
  const factory = createDesktopApprovalExtension({
    threadId: 't-1',
    requestApproval: async () => {
      const next = decisions[calls++]
      return next ?? 'allow_once'
    }
  })

  factory({
    on: (name: string, fn: (event: unknown) => Promise<unknown>) => {
      handlers.set(name, fn)
    }
  } as unknown as Parameters<typeof factory>[0])

  const onToolCall = handlers.get('tool_call')
  assert.ok(onToolCall, '应注册 tool_call 监听器')

  // 只读工具直接放行，不触发审批
  const readRes = await onToolCall({ type: 'tool_call', toolCallId: 'c1', toolName: 'read', input: {} })
  assert.equal(readRes, undefined)
  assert.equal(calls, 0)

  // 第一次 write 返回 deny -> block: true
  const writeDenied = (await onToolCall({
    type: 'tool_call',
    toolCallId: 'c2',
    toolName: 'write',
    input: { path: 'a.txt' }
  })) as { block?: boolean; reason?: string }
  assert.equal(writeDenied?.block, true)
  assert.equal(calls, 1)

  // 第二次 write 返回 allow_session -> 放行并记住
  const writeAllowed = await onToolCall({
    type: 'tool_call',
    toolCallId: 'c3',
    toolName: 'write',
    input: { path: 'b.txt' }
  })
  assert.equal(writeAllowed, undefined)
  assert.equal(calls, 2)

  // 第三次 write 直接放行，不再重复调用 requestApproval
  const writeCached = await onToolCall({
    type: 'tool_call',
    toolCallId: 'c4',
    toolName: 'write',
    input: { path: 'c.txt' }
  })
  assert.equal(writeCached, undefined)
  assert.equal(calls, 2)
})
