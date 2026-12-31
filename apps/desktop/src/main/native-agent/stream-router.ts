import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ByokConnectionTestResult,
  NativeAgentModelItem,
  NativeAgentProviderMode
} from '@awp/core'
import { getPiAgentConfigDir, readUseGlobalPiDir } from './agent-config'
import { getByokProviderWithSecret, listByokProviderConfigs } from './vault'

interface ExternalModelsFile {
  providers?: Record<
    string,
    {
      models?: Array<{
        id: string
        name?: string
        contextWindow?: number
        maxTokens?: number
      }>
      [key: string]: unknown
    }
  >
  [key: string]: unknown
}

function compileModelPattern(pattern: string): RegExp {
  const escaped = pattern
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`, 'i')
}

function readExternalEnabledPatterns(agentDir: string): RegExp[] | null {
  const settingsPath = join(agentDir, 'settings.json')
  if (!existsSync(settingsPath)) return null
  try {
    const raw = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      enabledModels?: unknown
    }
    if (Array.isArray(raw.enabledModels) && raw.enabledModels.length > 0) {
      const patterns = raw.enabledModels
        .map((p) => String(p).trim())
        .filter(Boolean)
        .map(compileModelPattern)
      return patterns.length > 0 ? patterns : null
    }
  } catch {
    // 忽略损坏配置
  }
  return null
}

function isModelEnabled(
  patterns: RegExp[] | null,
  providerId: string,
  modelId: string
): boolean {
  if (!patterns) return true
  const fullId = `${providerId}/${modelId}`
  return patterns.some((re) => re.test(fullId) || re.test(modelId))
}

/**
 * 列出当前所有可用模型：
 * - 包含桌面端 BYOK 配置中已启用的模型
 * - 若开启了「使用本机 ~/.pi/agent 配置」，同时合并 ~/.pi/agent/models.json 中的外部 Provider（如 Magpie / Qwen / Sensenova）
 */
export function listAvailableModels(): NativeAgentModelItem[] {
  const configs = listByokProviderConfigs()
  const items: NativeAgentModelItem[] = []
  const vaultProviderIds = new Set<string>()

  for (const cfg of configs) {
    vaultProviderIds.add(cfg.id)
    for (const model of cfg.models) {
      if (model.enabled === false) continue
      items.push({
        id: model.id,
        name: model.name || model.id,
        providerId: cfg.id,
        providerName: cfg.name,
        providerMode: 'byok',
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens
      })
    }
  }

  if (readUseGlobalPiDir()) {
    const agentDir = getPiAgentConfigDir()
    const modelsPath = join(agentDir, 'models.json')
    if (existsSync(modelsPath)) {
      try {
        const raw = JSON.parse(readFileSync(modelsPath, 'utf8')) as ExternalModelsFile
        const enabledPatterns = readExternalEnabledPatterns(agentDir)
        const providers = raw.providers ?? {}
        for (const [providerId, provider] of Object.entries(providers)) {
          if (vaultProviderIds.has(providerId)) continue
          const models = Array.isArray(provider?.models) ? provider.models : []
          for (const m of models) {
            if (!m || typeof m.id !== 'string') continue
            // 兼容 pi enabledModels 语义：支持精确匹配和 */? 通配符（大小写不敏感）
            if (!isModelEnabled(enabledPatterns, providerId, m.id)) {
              continue
            }
            items.push({
              id: m.id,
              name: m.name || m.id,
              providerId,
              providerName: providerId,
              providerMode: 'byok',
              contextWindow: m.contextWindow,
              maxTokens: m.maxTokens
            })
          }
        }
      } catch {
        // 忽略损坏的外部 models.json
      }
    }
  }

  return items
}

/**
 * 把桌面端 BYOK 配置「合并」写入目标 agentDir 的 models.json：
 * - 绝不覆盖 Magpie 或用户手动写入的其他 Provider 和顶层字段；
 * - 若 providerId 来自外部 models.json（不在 vault 中），直接跳过写入，交由 pi ModelRuntime 原生读取。
 */
export function syncPiModelsConfig(agentDir: string, providerId: string): void {
  const entry = getByokProviderWithSecret(providerId)
  if (!entry) {
    // 可能是 Magpie / ~/.pi/agent/models.json 中已有的外部 Provider，无需覆盖
    return
  }

  mkdirSync(agentDir, { recursive: true })
  const modelsPath = join(agentDir, 'models.json')
  const { config, apiKey } = entry

  let existing: ExternalModelsFile = {}
  if (existsSync(modelsPath)) {
    try {
      existing = JSON.parse(readFileSync(modelsPath, 'utf8')) as ExternalModelsFile
    } catch {
      existing = {}
    }
  }

  const nextPayload: ExternalModelsFile = {
    ...existing,
    providers: {
      ...(existing.providers ?? {}),
      [config.id]: {
        baseUrl: config.baseUrl,
        api: 'openai-completions',
        apiKey: apiKey || 'local-no-key',
        models: config.models.map((m) => ({
          id: m.id,
          name: m.name || m.id,
          reasoning: false,
          input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: m.contextWindow ?? 128000,
          maxTokens: m.maxTokens ?? 8192
        }))
      }
    }
  }

  writeFileSync(modelsPath, JSON.stringify(nextPayload, null, 2), 'utf8')
}

/**
 * 远期扩展点：根据 providerMode 分发流式推理通道。
 * - 'byok'     ：使用 pi-coding-agent 默认 OpenAI-compatible 直连
 * - 'platform' ：远期在此接入 @earendil-works/pi-agent-core 的 streamProxy()
 */
export function assertProviderModeSupported(mode: NativeAgentProviderMode): void {
  if (mode === 'platform') {
    throw new Error('当前为纯本地免费版，平台托管模型通道暂未启用，请使用自带 API（BYOK）配置')
  }
}

export async function testByokEndpoint(input: {
  id?: string
  baseUrl: string
  apiKey?: string
}): Promise<ByokConnectionTestResult> {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
  let apiKey = input.apiKey?.trim() ?? ''
  if (!apiKey && input.id) {
    apiKey = getByokProviderWithSecret(input.id)?.apiKey ?? ''
  }

  const start = Date.now()
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10000)
    const headers: Record<string, string> = {}
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

    const res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers,
      signal: controller.signal
    })
    clearTimeout(timer)

    const latencyMs = Date.now() - start
    if (!res.ok) {
      return {
        ok: false,
        latencyMs,
        error: `HTTP ${res.status} ${res.statusText}`
      }
    }

    const body = (await res.json().catch(() => ({}))) as {
      data?: Array<{ id?: string }>
    }
    const modelIds = Array.isArray(body.data)
      ? body.data
          .map((item) => (item && typeof item.id === 'string' ? item.id.trim() : ''))
          .filter(Boolean)
      : undefined
    const modelCount = modelIds ? modelIds.length : undefined
    return { ok: true, latencyMs, modelCount, modelIds: modelIds?.slice(0, 50) }
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
