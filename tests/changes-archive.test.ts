import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectEdit, extractPath, isWriterControl } from '../packages/core/src/changes'

test('从各��工具入参里提取文件路径', () => {
  // Claude Code 风格
  assert.equal(
    extractPath({ file_path: 'C:/work/a.ts' }),
    'C:/work/a.ts'
  )
  // 嵌套在 input 里
  assert.equal(
    extractPath({ input: { file_path: 'C:/work/b.ts' } }),
    'C:/work/b.ts'
  )
  // 直接给 path
  assert.equal(extractPath({ path: 'src/c.ts' }), 'src/c.ts')
  // Codex apply_patch 的 patch 文本
  assert.equal(
    extractPath({ input: '*** Update File: src/d.ts\n@@ -1 +1 @@\n-a\n+b' }),
    'src/d.ts'
  )
  // 认不出来就返回 null
  assert.equal(extractPath({ foo: 'bar' }), null)
  assert.equal(extractPath(null), null)
})

test('file_edit 事件被识别成文件改动', () => {
  const signal = detectEdit({
    type: 'file_edit',
    toolName: null,
    text: 'modify: C:/work/src/e.ts',
    payloadRaw: null
  })
  assert.ok(signal)
  assert.equal(signal!.path, 'C:/work/src/e.ts')
  assert.equal(signal!.status, 'modified')
})

test('file_edit 事件的状态由 operation 决定', () => {
  const signal = detectEdit({
    type: 'file_edit',
    toolName: null,
    text: 'delete: x.ts',
    payloadRaw: JSON.stringify({ path: 'x.ts', operation: 'delete' })
  })
  assert.ok(signal)
  assert.equal(signal!.status, 'deleted')
})

test('写文件类工具调用被识别成文件改动', () => {
  const signal = detectEdit({
    type: 'tool_call',
    toolName: 'Edit',
    text: '',
    payloadRaw: JSON.stringify({ input: { file_path: 'src/f.ts' } })
  })
  assert.ok(signal)
  assert.equal(signal!.path, 'src/f.ts')
})

test('只读工具不会被当成文件改动', () => {
  const signal = detectEdit({
    type: 'tool_call',
    toolName: 'Read',
    text: '',
    payloadRaw: JSON.stringify({ file_path: 'src/g.ts' })
  })
  assert.equal(signal, null)
})

test('非文件类事件一律忽略', () => {
  assert.equal(
    detectEdit({ type: 'message', toolName: null, text: 'hello', payloadRaw: null }),
    null
  )
  assert.equal(
    detectEdit({ type: 'tool_result', toolName: 'Edit', text: 'ok', payloadRaw: null }),
    null
  )
})

test('只读 Agent 不算写型会话', () => {
  assert.equal(isWriterControl('pty'), true)
  assert.equal(isWriterControl('window'), true)
  assert.equal(isWriterControl('readonly'), false)
})