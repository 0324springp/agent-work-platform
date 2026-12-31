import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AgentSession,
  AgentSessionEvent
} from '@earendil-works/pi-coding-agent'

type PiCodingAgentModule = typeof import('@earendil-works/pi-coding-agent')

let piModulePromise: Promise<PiCodingAgentModule> | null = null

/**
 * @earendil-works/pi-coding-agent 是纯 ESM 包（exports 只定义了 import 条件）。
 * 主进程产物是 CJS，必须通过动态 import() 惰性加载，避免启动期 require() 报 ERR_PACKAGE_PATH_NOT_EXPORTED。
 */
function loadPiModule(): Promise<PiCodingAgentModule> {
  if (!piModulePromise) {
    piModulePromise = import('@earendil-works/pi-coding-agent')
  }
  return piModulePromise
}
import type {
  NativeAgentApprovalDecision,
  NativeAgentCreateThreadInput,
  NativeAgentEvent,
  NativeAgentMessage,
  NativeAgentPermissionMode,
  NativeAgentThreadDetail,
  NativeAgentThreadMeta,
  NativeAgentToolApprovalRequest,
  NativeAgentToolCallView,
  NativeAgentUsageSummary
} from '@awp/core'
import { getDataDir } from '../env'
import { createLogger } from '../logger'
import {
  addNativeAgentUsage,
  deleteNativeAgentThread,
  getNativeAgentThread,
  insertNativeAgentThread,
  listNativeAgentThreads,
  renameNativeAgentThread,
  touchNativeAgentThread,
  updateNativeAgentSessionFile,
  updateNativeAgentThreadModel
} from '../db/native-agent-repo'
import { createDesktopApprovalExtension } from './approval-extension'
import { getPiAgentConfigDir } from './agent-config'
import { assertProviderModeSupported, syncPiModelsConfig } from './stream-router'

const log = createLogger('native-agent')

type EventSink = (event: NativeAgentEvent) => void
type ApprovalSink = (req: NativeAgentToolApprovalRequest) => void

interface ActiveSessionEntry {
  session: AgentSession
  unsubscribe: () => void
  lastActiveAt: number
}

function getAgentRootDir(): string {
  const dir = join(getDataDir(), 'native-agent')
  mkdirSync(dir, { recursive: true })
  return dir
}

function getAgentConfigDir(): string {
  return getPiAgentConfigDir()
}

function getSessionsDir(): string {
  const dir = join(getAgentRootDir(), 'sessions')
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 兼容旧bug产生的 session_file 偏移：
 * 若数据库记录的文件不存在，按创建时间最近且未被其他线程占用的 .jsonl 自动找回并回写。
 */
function repairMissingSessionFile(meta: NativeAgentThreadMeta): string | null {
  const dir = getSessionsDir()
  if (!existsSync(dir)) return null
  const used = new Set(
    listNativeAgentThreads()
      .filter((t) => t.id !== meta.id)
      .map((t) => t.sessionFile.toLowerCase())
  )
  let best: { file: string; diff: number } | null = null
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue
      const full = join(dir, name)
      if (used.has(full.toLowerCase())) continue
      const st = statSync(full)
      const diff = Math.abs(st.birthtimeMs - meta.createdAt)
      if (!best || diff < best.diff) {
        best = { file: full, diff }
      }
    }
  } catch {
    return null
  }
  if (best) {
    updateNativeAgentSessionFile(meta.id, best.file)
    log.info('已自动修复历史会话文件绑定', { threadId: meta.id, sessionFile: best.file })
    return best.file
  }
  return null
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(
      (part): part is { type: string; text?: string } =>
        Boolean(part) && typeof part === 'object' && (part as { type?: string }).type === 'text'
    )
    .map((part) => part.text ?? '')
    .join('')
}

function extractThinkingFromContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const parts = content
    .filter(
      (part): part is { type: string; thinking?: string } =>
        Boolean(part) && typeof part === 'object' && (part as { type?: string }).type === 'thinking'
    )
    .map((part) => part.thinking ?? '')
    .filter(Boolean)
  return parts.length > 0 ? parts.join('\n') : undefined
}

function serializeMessagesList(messages: Array<Record<string, unknown>>): NativeAgentMessage[] {
  const result: NativeAgentMessage[] = []

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    const role = String(msg.role ?? '')
    const timestamp = typeof msg.timestamp === 'number' ? msg.timestamp : Date.now()

    if (role === 'user') {
      result.push({
        id: `msg-${i}`,
        role: 'user',
        text: extractTextFromContent(msg.content),
        timestamp
      })
    } else if (role === 'assistant') {
      const content = Array.isArray(msg.content) ? msg.content : []
      const toolCalls: NativeAgentToolCallView[] = content
        .filter(
          (p): p is { type: 'toolCall'; id: string; name: string; arguments: unknown } =>
            Boolean(p) && typeof p === 'object' && (p as { type?: string }).type === 'toolCall'
        )
        .map((tc) => ({
          id: tc.id,
          name: tc.name,
          argsPreview: JSON.stringify(tc.arguments ?? {}, null, 2).slice(0, 400),
          status: 'completed'
        }))
      const usage = (msg.usage ?? {}) as { input?: number; output?: number }
      const stopReason = String(msg.stopReason ?? '')
      const errorMessage = typeof msg.errorMessage === 'string' ? msg.errorMessage : ''
      const text = extractTextFromContent(content)
      result.push({
        id: `msg-${i}`,
        role: 'assistant',
        text: text || (stopReason === 'error' && errorMessage ? `[模型请求失败] ${errorMessage}` : ''),
        thinking: extractThinkingFromContent(content),
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        timestamp,
        inputTokens: usage.input,
        outputTokens: usage.output
      })
    } else if (role === 'toolResult') {
      result.push({
        id: `msg-${i}`,
        role: 'tool',
        text: extractTextFromContent(msg.content).slice(0, 800),
        timestamp
      })
    }
  }

  return result
}

function serializeMessages(session: AgentSession): NativeAgentMessage[] {
  return serializeMessagesList(session.messages as unknown as Array<Record<string, unknown>>)
}

function summarizeUsage(messages: Array<Record<string, unknown>>): NativeAgentUsageSummary {
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let contextUsedTokens = 0

  for (const msg of messages) {
    if (String(msg.role ?? '') !== 'assistant') continue
    const usage = (msg.usage ?? {}) as {
      input?: number
      output?: number
      cacheRead?: number
      cacheWrite?: number
      totalTokens?: number
    }
    const inp = Number(usage.input ?? 0)
    const out = Number(usage.output ?? 0)
    const cr = Number(usage.cacheRead ?? 0)
    const cw = Number(usage.cacheWrite ?? 0)
    inputTokens += inp
    outputTokens += out
    cacheReadTokens += cr
    cacheWriteTokens += cw
    const used = inp + cr + cw
    if (used > 0) contextUsedTokens = used
  }

  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, contextUsedTokens }
}

export class PiSessionHost {
  private readonly active = new Map<string, ActiveSessionEntry>()
  private readonly pendingApprovals = new Map<
    string,
    (decision: NativeAgentApprovalDecision) => void
  >()
  private readonly permissionModes = new Map<string, NativeAgentPermissionMode>()
  private eventSink: EventSink | null = null
  private approvalSink: ApprovalSink | null = null

  attach(onEvent: EventSink, onApproval: ApprovalSink): void {
    this.eventSink = onEvent
    this.approvalSink = onApproval
  }

  listThreads(): NativeAgentThreadMeta[] {
    return listNativeAgentThreads()
  }

  private async ensureSession(
    meta: NativeAgentThreadMeta,
    sessionManagerOverride?: unknown
  ): Promise<AgentSession> {
    const existing = this.active.get(meta.id)
    if (existing) {
      existing.lastActiveAt = Date.now()
      return existing.session
    }

    assertProviderModeSupported(meta.providerMode)

    const {
      createAgentSession,
      DefaultResourceLoader,
      ModelRuntime,
      SessionManager
    } = await loadPiModule()

    const agentDir = getAgentConfigDir()
    syncPiModelsConfig(agentDir, meta.providerId)

    const modelRuntime = await ModelRuntime.create({
      authPath: join(agentDir, 'auth.json'),
      modelsPath: join(agentDir, 'models.json')
    })
    let resolvedModel = modelRuntime.getModel(meta.providerId, meta.modelId)
    if (!resolvedModel) {
      // 若旧会话记录的模型 ID 已被修改/删除，自动回退到该服务配置的第一个可用模型
      const fallback = modelRuntime.getModels(meta.providerId)[0]
      if (!fallback) {
        throw new Error(`未在配置 ${meta.providerId} 中找到模型 ${meta.modelId}`)
      }
      log.warn('旧模型已不存在，自动切换到配置中的可用模型', {
        threadId: meta.id,
        oldModel: meta.modelId,
        newModel: fallback.id
      })
      resolvedModel = fallback
      updateNativeAgentThreadModel(meta.id, meta.providerId, fallback.id)
    }

    const loader = new DefaultResourceLoader({
      cwd: meta.cwd,
      agentDir,
      extensionFactories: [
        createDesktopApprovalExtension({
          threadId: meta.id,
          getPermissionMode: () => this.permissionModes.get(meta.id) ?? 'ask',
          requestApproval: (req) => this.requestApproval(req)
        })
      ]
    })
    await loader.reload()

    let resolvedSessionFile = meta.sessionFile
    if (!existsSync(resolvedSessionFile) && !sessionManagerOverride) {
      resolvedSessionFile = repairMissingSessionFile(meta) ?? meta.sessionFile
    }

    const sessionManager =
      (sessionManagerOverride as ReturnType<typeof SessionManager.create> | undefined) ??
      (existsSync(resolvedSessionFile)
        ? SessionManager.open(resolvedSessionFile)
        : SessionManager.create(meta.cwd, getSessionsDir()))

    const realSessionFile = sessionManager.getSessionFile()
    if (realSessionFile && realSessionFile !== meta.sessionFile) {
      updateNativeAgentSessionFile(meta.id, realSessionFile)
    }

    const { session } = await createAgentSession({
      cwd: meta.cwd,
      agentDir,
      modelRuntime,
      model: resolvedModel,
      resourceLoader: loader,
      sessionManager,
      tools: ['read', 'grep', 'find', 'ls', 'edit', 'write', 'powershell']
    })

    // 绑定轻量桌面端 uiContext，把扩展命令的 notify() 与 setStatus()（如 /plan 模式指示）转发到聊天窗口
    const passthrough = (_color: string, text: string): string => text
    const safeTheme = {
      fg: passthrough,
      bg: passthrough,
      bold: (t: string) => t,
      italic: (t: string) => t,
      underline: (t: string) => t,
      inverse: (t: string) => t,
      strikethrough: (t: string) => t,
      dim: (t: string) => t,
      getFgAnsi: () => '',
      getBgAnsi: () => ''
    }
    const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '').trim()

    await session.bindExtensions({
      uiContext: {
        notify: (message: string, type?: 'info' | 'warning' | 'error') => {
          this.eventSink?.({
            type: 'notice',
            threadId: meta.id,
            level: type ?? 'info',
            message: stripAnsi(String(message ?? ''))
          })
        },
        select: async () => undefined,
        confirm: async () => false,
        input: async () => undefined,
        setStatus: (key: string, text?: string) => {
          const cleaned = text ? stripAnsi(text) : ''
          this.eventSink?.({
            type: 'status',
            threadId: meta.id,
            key,
            text: cleaned || null
          })
        },
        setWorkingMessage: () => {},
        setWidget: () => {},
        setFooter: () => {},
        setHeader: () => {},
        setTitle: () => {},
        custom: async () => undefined,
        pasteToEditor: () => {},
        setEditorText: () => {},
        getEditorText: () => '',
        editor: async () => undefined,
        setEditorComponent: () => {},
        getToolsExpanded: () => false,
        setToolsExpanded: () => {},
        onTerminalInput: () => () => {},
        theme: safeTheme as never,
        getAllThemes: () => [],
        getTheme: () => undefined,
        setTheme: () => ({ success: false, error: '桌面端暂不支持切换 TUI 主题' })
      } as never
    })

    const unsubscribe = session.subscribe((event) => {
      this.forwardEvent(meta.id, event)
    })

    this.active.set(meta.id, {
      session,
      unsubscribe,
      lastActiveAt: Date.now()
    })

    log.info('已启动 pi AgentSession', { threadId: meta.id, modelId: meta.modelId })
    return session
  }

  private requestApproval(req: {
    threadId: string
    toolCallId: string
    toolName: string
    summary: string
    argsPreview: string
    risk: 'low' | 'medium' | 'high'
  }): Promise<NativeAgentApprovalDecision> {
    if (!this.approvalSink) {
      return Promise.resolve('deny')
    }
    const requestId = randomUUID()
    return new Promise<NativeAgentApprovalDecision>((resolve) => {
      this.pendingApprovals.set(requestId, resolve)
      this.approvalSink?.({
        requestId,
        ...req
      })
    })
  }

  setPermissionMode(threadId: string, mode: NativeAgentPermissionMode): void {
    this.permissionModes.set(threadId, mode)
    log.info('已切换原生 Agent 权限模式', { threadId, mode })
  }

  respondApproval(requestId: string, decision: NativeAgentApprovalDecision): void {
    const resolver = this.pendingApprovals.get(requestId)
    if (!resolver) return
    this.pendingApprovals.delete(requestId)
    resolver(decision)
  }

  private forwardEvent(threadId: string, event: AgentSessionEvent): void {
    if (!this.eventSink) return

    if (event.type === 'agent_start') {
      this.eventSink({ type: 'agent_start', threadId })
      return
    }
    if (event.type === 'message_update') {
      const ae = event.assistantMessageEvent
      if (ae.type === 'text_delta') {
        this.eventSink({ type: 'text_delta', threadId, delta: ae.delta })
      } else if (ae.type === 'thinking_delta') {
        this.eventSink({ type: 'thinking_delta', threadId, delta: ae.delta })
      }
      return
    }
    if (event.type === 'tool_execution_start') {
      this.eventSink({
        type: 'tool_start',
        threadId,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        argsPreview: JSON.stringify(event.args ?? {}, null, 2).slice(0, 400)
      })
      return
    }
    if (event.type === 'tool_execution_end') {
      const rawResult = event.result as { content?: unknown } | undefined
      this.eventSink({
        type: 'tool_end',
        threadId,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        isError: Boolean(event.isError),
        resultPreview: extractTextFromContent(rawResult?.content).slice(0, 500)
      })
      return
    }
    if (event.type === 'message_end') {
      const msg = event.message as unknown as Record<string, unknown>
      const role = String(msg.role ?? '')
      if (role === 'assistant') {
        const usage = (msg.usage ?? {}) as {
          input?: number
          output?: number
          cacheRead?: number
          cacheWrite?: number
        }
        const input = Number(usage.input ?? 0)
        const output = Number(usage.output ?? 0)
        const cacheRead = Number(usage.cacheRead ?? 0)
        const cacheWrite = Number(usage.cacheWrite ?? 0)
        const contextUsed = input + cacheRead + cacheWrite
        if (input > 0 || output > 0 || cacheRead > 0 || cacheWrite > 0) {
          addNativeAgentUsage(threadId, input, output, 0)
          this.eventSink({
            type: 'usage_update',
            threadId,
            inputTokens: input,
            outputTokens: output,
            cacheReadTokens: cacheRead,
            cacheWriteTokens: cacheWrite,
            contextUsedTokens: contextUsed
          })
        } else {
          touchNativeAgentThread(threadId)
        }
        const stopReason = String(msg.stopReason ?? '')
        const errorMessage = typeof msg.errorMessage === 'string' ? msg.errorMessage : ''
        const text = extractTextFromContent(msg.content)

        if (stopReason === 'error' && errorMessage) {
          log.warn('模型请求返回错误', { threadId, errorMessage })
          this.eventSink({
            type: 'error',
            threadId,
            message: errorMessage
          })
          return
        }

        this.eventSink({
          type: 'message_end',
          threadId,
          role,
          text,
          thinking: extractThinkingFromContent(msg.content)
        })
      }
      return
    }
    if (event.type === 'compaction_start') {
      this.eventSink({ type: 'compaction', threadId, status: 'start' })
      return
    }
    if (event.type === 'compaction_end') {
      this.eventSink({ type: 'compaction', threadId, status: 'end' })
      return
    }
    if (event.type === 'agent_settled') {
      this.eventSink({ type: 'settled', threadId })
    }
  }

  async createThread(input: NativeAgentCreateThreadInput): Promise<NativeAgentThreadDetail> {
    const providerMode = input.providerMode ?? 'byok'
    assertProviderModeSupported(providerMode)

    const { SessionManager } = await loadPiModule()

    const id = randomUUID()
    const cwd = input.cwd?.trim() || getAgentRootDir()
    const now = Date.now()
    const sessionManager = SessionManager.create(cwd, getSessionsDir())
    const sessionFile = sessionManager.getSessionFile() ?? join(getSessionsDir(), `${id}.jsonl`)

    const meta = insertNativeAgentThread({
      id,
      title: input.title?.trim() || '新对话',
      workspaceId: input.workspaceId ?? null,
      cwd,
      sessionFile,
      providerMode,
      providerId: input.providerId,
      modelId: input.modelId,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCreditsCost: 0,
      createdAt: now,
      updatedAt: now
    })

    if (input.permissionMode) {
      this.permissionModes.set(id, input.permissionMode)
    }

    const session = await this.ensureSession(meta, sessionManager)
    const actualFile = session.sessionFile ?? sessionFile
    if (actualFile !== meta.sessionFile) {
      updateNativeAgentSessionFile(meta.id, actualFile)
      meta.sessionFile = actualFile
    }
    return {
      meta,
      messages: serializeMessages(session),
      activeToolNames: session.getActiveToolNames()
    }
  }

  async openThread(threadId: string): Promise<NativeAgentThreadDetail> {
    const meta = getNativeAgentThread(threadId)
    if (!meta) throw new Error(`会话不存在: ${threadId}`)

    // 如果内存中已有活跃会话，直接返回最新状态
    const existing = this.active.get(threadId)
    if (existing) {
      existing.lastActiveAt = Date.now()
      const rawMsgs = existing.session.messages as unknown as Array<Record<string, unknown>>
      return {
        meta: {
          ...meta,
          permissionMode: this.permissionModes.get(threadId) ?? 'ask'
        },
        messages: serializeMessagesList(rawMsgs),
        activeToolNames: existing.session.getActiveToolNames(),
        usageSummary: summarizeUsage(rawMsgs)
      }
    }

    // 冷打开历史会话：直接读取 JSONL，秒开且不会因为旧模型被删除而阻断查看历史对话
    const { SessionManager } = await loadPiModule()
    let sessionFile = meta.sessionFile
    if (!existsSync(sessionFile)) {
      sessionFile = repairMissingSessionFile(meta) ?? sessionFile
    }
    let messages: NativeAgentMessage[] = []
    let usageSummary: NativeAgentUsageSummary = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      contextUsedTokens: 0
    }
    if (existsSync(sessionFile)) {
      const sm = SessionManager.open(sessionFile)
      const ctx = sm.buildSessionContext()
      const rawMsgs = ctx.messages as unknown as Array<Record<string, unknown>>
      messages = serializeMessagesList(rawMsgs)
      usageSummary = summarizeUsage(rawMsgs)
    }

    return {
      meta: {
        ...meta,
        sessionFile,
        permissionMode: this.permissionModes.get(threadId) ?? 'ask'
      },
      messages,
      activeToolNames: ['read', 'grep', 'find', 'ls', 'edit', 'write', 'powershell'],
      usageSummary
    }
  }

  async compact(threadId: string): Promise<void> {
    const meta = getNativeAgentThread(threadId)
    if (!meta) throw new Error(`会话不存在: ${threadId}`)
    const session = await this.ensureSession(meta)
    await session.compact()
  }

  renameThread(threadId: string, title: string): NativeAgentThreadMeta {
    return renameNativeAgentThread(threadId, title.trim() || '未命名对话')
  }

  deleteThread(threadId: string): void {
    const entry = this.active.get(threadId)
    if (entry) {
      entry.unsubscribe()
      entry.session.dispose()
      this.active.delete(threadId)
    }
    const meta = getNativeAgentThread(threadId)
    if (meta && existsSync(meta.sessionFile)) {
      try {
        rmSync(meta.sessionFile, { force: true })
      } catch {
        // 忽略清理失败
      }
    }
    deleteNativeAgentThread(threadId)
  }

  async sendPrompt(
    threadId: string,
    text: string,
    modelOverride?: { providerId: string; modelId: string }
  ): Promise<void> {
    let meta = getNativeAgentThread(threadId)
    if (!meta) throw new Error(`会话不存在: ${threadId}`)

    if (
      modelOverride &&
      (modelOverride.providerId !== meta.providerId || modelOverride.modelId !== meta.modelId)
    ) {
      updateNativeAgentThreadModel(threadId, modelOverride.providerId, modelOverride.modelId)
      const old = this.active.get(threadId)
      if (old) {
        old.unsubscribe()
        old.session.dispose()
        this.active.delete(threadId)
      }
      meta = getNativeAgentThread(threadId) ?? {
        ...meta,
        providerId: modelOverride.providerId,
        modelId: modelOverride.modelId
      }
    }

    const session = await this.ensureSession(meta)
    touchNativeAgentThread(threadId)
    try {
      await session.prompt(text)
      // 扩展斜杠命令（如 /plan、/doctor）会直接在 prompt 内执行并返回，
      // 不会触发 agent_settled 事件；若当前没有进入流式回合，主动通知前端结束等待态。
      if (!session.isStreaming) {
        this.eventSink?.({ type: 'settled', threadId })
      }
    } catch (err) {
      this.eventSink?.({
        type: 'error',
        threadId,
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  async abort(threadId: string): Promise<void> {
    const entry = this.active.get(threadId)
    if (!entry) return
    await entry.session.abort()
  }

  invalidateAll(): void {
    for (const [threadId, entry] of this.active) {
      entry.unsubscribe()
      entry.session.dispose()
      this.active.delete(threadId)
    }
    log.info('已清理全部 AgentSession 缓存（agentDir 变更）')
  }

  invalidateProvider(providerId: string): void {
    for (const [threadId, entry] of this.active) {
      const meta = getNativeAgentThread(threadId)
      if (meta && meta.providerId === providerId) {
        entry.unsubscribe()
        entry.session.dispose()
        this.active.delete(threadId)
      }
    }
    log.info('已清理受配置变更影响的 AgentSession 缓存', { providerId })
  }

  disposeAll(): void {
    for (const [, resolve] of this.pendingApprovals) {
      resolve('deny')
    }
    this.pendingApprovals.clear()
    for (const [, entry] of this.active) {
      entry.unsubscribe()
      entry.session.dispose()
    }
    this.active.clear()
  }
}

export const piSessionHost = new PiSessionHost()
