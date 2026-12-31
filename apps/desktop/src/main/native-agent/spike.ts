import { join } from 'node:path'

export interface PiSpikeResult {
  ok: boolean
  piVersion: string
  sessionId?: string
  toolNames?: string[]
  error?: string
}

/**
 * 最小化兼容性 Spike：
 * 验证 @earendil-works/pi-coding-agent 在 Electron 主进程中可正常加载、
 * 隔离 agentDir 初始化 DefaultResourceLoader 并创建内存会话，不污染用户 ~/.pi。
 */
export async function runPiKernelSpike(dataDir: string): Promise<PiSpikeResult> {
  const {
    createAgentSession,
    DefaultResourceLoader,
    SessionManager,
    VERSION
  } = await import('@earendil-works/pi-coding-agent')

  try {
    const agentDir = join(dataDir, 'native-agent', 'pi-agent-spike')
    const cwd = agentDir

    const loader = new DefaultResourceLoader({
      cwd,
      agentDir
    })
    await loader.reload()

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd),
      tools: ['read', 'grep', 'find', 'ls']
    })

    const toolNames = session.getActiveToolNames()
    const sessionId = session.sessionId
    session.dispose()

    return {
      ok: true,
      piVersion: VERSION,
      sessionId,
      toolNames
    }
  } catch (err) {
    return {
      ok: false,
      piVersion: VERSION,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err)
    }
  }
}
