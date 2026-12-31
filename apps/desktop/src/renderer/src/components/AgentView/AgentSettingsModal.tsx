import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  AgentDirOverview,
  AgentExtensionCommand,
  AgentMcpServer,
  ByokModelDef,
  ByokProviderConfig,
  NativeAgentPermissionMode
} from '@awp/core'
import { cn } from '@awp/ui'

type SettingsTab = 'general' | 'models' | 'skills' | 'subagents' | 'plugins' | 'mcp'

interface Preset {
  label: string
  name: string
  baseUrl: string
  modelsText: string
}

const PRESETS: Preset[] = [
  { label: 'DeepSeek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', modelsText: 'deepseek-chat, deepseek-reasoner' },
  { label: 'Qwen', name: '阿里云百炼 Qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelsText: 'qwen-plus, qwen-coder-plus, qwen-max' },
  { label: '硅基流动', name: 'SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', modelsText: 'deepseek-ai/DeepSeek-V3, deepseek-ai/DeepSeek-R1' },
  { label: 'OpenAI', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', modelsText: 'gpt-4o-mini, gpt-4o' },
  { label: 'Ollama', name: 'Ollama (本地)', baseUrl: 'http://127.0.0.1:11434/v1', modelsText: 'qwen2.5-coder:7b' },
  { label: '自定义', name: '', baseUrl: '', modelsText: '' }
]

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: '常规' },
  { id: 'models', label: '模型' },
  { id: 'skills', label: '技能' },
  { id: 'subagents', label: '子代理' },
  { id: 'plugins', label: '插件' },
  { id: 'mcp', label: 'MCP' }
]

function ToggleSwitch({
  checked,
  onChange
}: {
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
        checked ? 'bg-blue-600' : 'bg-slate-600/70'
      )}
    >
      <span
        className={cn(
          'inline-block size-4 rounded-full bg-white shadow transition-transform',
          checked ? 'translate-x-[18px]' : 'translate-x-0.5'
        )}
      />
    </button>
  )
}

function parseModelsText(text: string): ByokModelDef[] {
  return text
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((id) => ({ id, name: id, enabled: true }))
}

export function AgentSettingsModal({
  initialTab = 'models',
  permissionMode,
  onPermissionModeChange,
  onClose,
  onChanged
}: {
  initialTab?: SettingsTab
  permissionMode: NativeAgentPermissionMode
  onPermissionModeChange: (mode: NativeAgentPermissionMode) => void
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [configs, setConfigs] = useState<ByokProviderConfig[]>([])
  const [overview, setOverview] = useState<AgentDirOverview | null>(null)
  const [useGlobalDir, setUseGlobalDir] = useState(false)
  const [extCommands, setExtCommands] = useState<AgentExtensionCommand[]>([])
  const [resourceMsg, setResourceMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null)
  const [addingProvider, setAddingProvider] = useState(false)

  // 右侧当前选中 Provider 编辑态
  const [keyDraft, setKeyDraft] = useState('')
  const [baseUrlDraft, setBaseUrlDraft] = useState('')
  const [nameDraft, setNameDraft] = useState('')
  const [modelsDraft, setModelsDraft] = useState<ByokModelDef[]>([])
  const [newModelId, setNewModelId] = useState('')
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  // 新增 Provider 表单
  const [addName, setAddName] = useState('')
  const [addBaseUrl, setAddBaseUrl] = useState('')
  const [addKey, setAddKey] = useState('')
  const [addModelsText, setAddModelsText] = useState('')
  const [activePreset, setActivePreset] = useState<string | null>(null)

  // MCP 编辑
  const [mcpDraft, setMcpDraft] = useState<AgentMcpServer[]>([])
  const [mcpName, setMcpName] = useState('')
  const [mcpCmd, setMcpCmd] = useState('')
  const [mcpArgs, setMcpArgs] = useState('')

  const reload = useCallback(async () => {
    const [list, ov, cmds, globalEnabled] = await Promise.all([
      window.awp.nativeAgent.listByokConfigs(),
      window.awp.nativeAgent.getOverview(),
      window.awp.nativeAgent.listExtensionCommands().catch(() => [] as AgentExtensionCommand[]),
      window.awp.nativeAgent.getUseGlobalDir().catch(() => false)
    ])
    setConfigs(list)
    setOverview(ov)
    setExtCommands(cmds)
    setUseGlobalDir(globalEnabled)
    setMcpDraft(ov.mcpServers)
    setSelectedProviderId((prev) => {
      if (prev && list.some((c) => c.id === prev)) return prev
      return list[0]?.id ?? null
    })
    if (list.length === 0) setAddingProvider(true)
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const selectedConfig = useMemo(
    () => configs.find((c) => c.id === selectedProviderId) ?? null,
    [configs, selectedProviderId]
  )

  useEffect(() => {
    if (!selectedConfig) return
    setKeyDraft('')
    setBaseUrlDraft(selectedConfig.baseUrl)
    setNameDraft(selectedConfig.name)
    setModelsDraft(selectedConfig.models.map((m) => ({ ...m, enabled: m.enabled !== false })))
    setStatusMsg(null)
  }, [selectedConfig])

  const totalStats = useMemo(() => {
    let enabled = 0
    let total = 0
    for (const c of configs) {
      for (const m of c.models) {
        total++
        if (m.enabled !== false) enabled++
      }
    }
    return { enabled, total }
  }, [configs])

  const handleSaveSelected = async (): Promise<void> => {
    if (!selectedConfig) return
    if (modelsDraft.length === 0) {
      setStatusMsg({ ok: false, text: '请至少保留一个模型' })
      return
    }
    setBusy(true)
    setStatusMsg(null)
    try {
      await window.awp.nativeAgent.saveByokConfig({
        id: selectedConfig.id,
        name: nameDraft.trim() || selectedConfig.name,
        baseUrl: baseUrlDraft.trim() || selectedConfig.baseUrl,
        apiKey: keyDraft.trim() || undefined,
        models: modelsDraft
      })
      setKeyDraft('')
      await reload()
      await onChanged()
      setStatusMsg({ ok: true, text: '已保存' })
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteSelected = async (): Promise<void> => {
    if (!selectedConfig) return
    await window.awp.nativeAgent.deleteByokConfig(selectedConfig.id)
    setSelectedProviderId(null)
    await reload()
    await onChanged()
  }

  const handleRefreshCatalog = async (): Promise<void> => {
    if (!selectedConfig) return
    setBusy(true)
    setStatusMsg(null)
    try {
      const res = await window.awp.nativeAgent.testByokConnection({
        id: selectedConfig.id,
        baseUrl: baseUrlDraft.trim() || selectedConfig.baseUrl,
        apiKey: keyDraft.trim() || undefined
      })
      if (!res.ok) {
        setStatusMsg({ ok: false, text: `刷新失败：${res.error || '未知错误'}` })
        return
      }
      const existingIds = new Set(modelsDraft.map((m) => m.id))
      const added: ByokModelDef[] = (res.modelIds ?? [])
        .filter((id) => !existingIds.has(id))
        .map((id) => ({ id, name: id, enabled: true }))
      if (added.length > 0) {
        setModelsDraft((prev) => [...prev, ...added])
        setStatusMsg({
          ok: true,
          text: `连接正常（${res.latencyMs ?? 0}ms），已追加 ${added.length} 个新模型，记得点击右下角「保存」`
        })
      } else {
        setStatusMsg({
          ok: true,
          text: `连接正常（${res.latencyMs ?? 0}ms），发现 ${res.modelCount ?? 0} 个模型`
        })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleEnableAllGlobal = async (): Promise<void> => {
    setBusy(true)
    try {
      for (const c of configs) {
        await window.awp.nativeAgent.saveByokConfig({
          id: c.id,
          name: c.name,
          baseUrl: c.baseUrl,
          models: c.models.map((m) => ({ ...m, enabled: true }))
        })
      }
      await reload()
      await onChanged()
    } finally {
      setBusy(false)
    }
  }

  const handleAddProvider = async (): Promise<void> => {
    const models = parseModelsText(addModelsText)
    if (!addName.trim() || !addBaseUrl.trim() || models.length === 0) {
      setStatusMsg({ ok: false, text: '请填写服务名称、Base URL 和至少一个模型 ID' })
      return
    }
    setBusy(true)
    setStatusMsg(null)
    try {
      const saved = await window.awp.nativeAgent.saveByokConfig({
        name: addName.trim(),
        baseUrl: addBaseUrl.trim(),
        apiKey: addKey.trim() || undefined,
        models
      })
      setAddName('')
      setAddBaseUrl('')
      setAddKey('')
      setAddModelsText('')
      setActivePreset(null)
      setAddingProvider(false)
      setSelectedProviderId(saved.id)
      await reload()
      await onChanged()
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const handleAddMcp = async (): Promise<void> => {
    if (!mcpName.trim() || !mcpCmd.trim()) return
    const next: AgentMcpServer[] = [
      ...mcpDraft.filter((s) => s.name !== mcpName.trim()),
      {
        name: mcpName.trim(),
        command: mcpCmd.trim(),
        args: mcpArgs.trim() ? mcpArgs.trim().split(/\s+/) : [],
        enabled: true
      }
    ]
    const saved = await window.awp.nativeAgent.saveMcpServers(next)
    setMcpDraft(saved)
    setMcpName('')
    setMcpCmd('')
    setMcpArgs('')
  }

  const handleToggleMcp = async (name: string, enabled: boolean): Promise<void> => {
    const next = mcpDraft.map((s) => (s.name === name ? { ...s, enabled } : s))
    setMcpDraft(await window.awp.nativeAgent.saveMcpServers(next))
  }

  const handleDeleteMcp = async (name: string): Promise<void> => {
    const next = mcpDraft.filter((s) => s.name !== name)
    setMcpDraft(await window.awp.nativeAgent.saveMcpServers(next))
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-label="Agent 设置"
        className="flex h-[680px] max-h-[88vh] w-full max-w-[980px] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] shadow-2xl"
      >
        {/* 顶栏：设置 + 标签页 */}
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-default)] px-5">
          <div className="flex items-center gap-6">
            <span className="text-[14px] font-semibold text-slate-100">设置</span>
            <nav className="flex items-center gap-1">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={cn(
                    'relative px-3 py-3 text-[12.5px] font-medium transition-colors',
                    tab === t.id
                      ? 'text-slate-100 after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:bg-blue-500'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  {t.label}
                </button>
              ))}
            </nav>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-100"
          >
            ✕
          </button>
        </header>

        {/* 模型 tab */}
        {tab === 'models' && (
          <>
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-sidebar)] px-5 py-2 text-[11.5px] text-slate-400">
              <span className="truncate font-mono">
                {overview ? `${overview.agentDir}\\models.json` : 'models.json'} · enabledModels{' '}
                {totalStats.enabled}/{totalStats.total}
              </span>
              <button
                type="button"
                disabled={busy || totalStats.total === 0}
                onClick={() => void handleEnableAllGlobal()}
                className="shrink-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1 text-[11.5px] text-slate-200 hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                启用全部模型
              </button>
            </div>

            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* 左栏：Provider 列表 */}
              <aside className="flex w-[240px] shrink-0 flex-col border-r border-[var(--border-default)] bg-[var(--bg-sidebar)]">
                <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
                  {configs.map((cfg) => {
                    const active = !addingProvider && cfg.id === selectedProviderId
                    const enCount = cfg.models.filter((m) => m.enabled !== false).length
                    return (
                      <div key={cfg.id} className="space-y-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setAddingProvider(false)
                            setSelectedProviderId(cfg.id)
                          }}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors',
                            active
                              ? 'bg-[var(--bg-selected)] font-medium text-slate-100'
                              : 'text-slate-300 hover:bg-[var(--bg-hover)]'
                          )}
                        >
                          <span className="truncate">{cfg.name}</span>
                          <span className="shrink-0 font-mono text-[10.5px] text-slate-500">
                            {enCount}/{cfg.models.length}
                          </span>
                        </button>
                        {active && (
                          <div className="space-y-0.5 pl-3">
                            {cfg.models.map((m) => (
                              <div
                                key={m.id}
                                className={cn(
                                  'flex items-center justify-between gap-1 rounded px-2 py-1 text-[11px]',
                                  m.enabled === false ? 'text-slate-600 line-through' : 'text-slate-400'
                                )}
                              >
                                <span className="truncate">{m.name || m.id}</span>
                                <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1 text-[9.5px] text-sky-400">
                                  T
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>

                <div className="border-t border-[var(--border-default)] p-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAddingProvider(true)
                      setStatusMsg(null)
                    }}
                    className={cn(
                      'flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-[12px] transition-colors',
                      addingProvider
                        ? 'bg-[var(--bg-selected)] text-slate-100'
                        : 'text-slate-300 hover:bg-[var(--bg-hover)] hover:text-slate-100'
                    )}
                  >
                    <span>＋</span>
                    <span>添加 Provider</span>
                  </button>
                </div>
              </aside>

              {/* 右栏：Provider 详情 / 新增表单 */}
              <section className="min-h-0 flex-1 overflow-y-auto p-6">
                {addingProvider || !selectedConfig ? (
                  <div className="space-y-4">
                    <div className="text-[14px] font-semibold text-slate-100">添加 Provider</div>
                    <div className="flex flex-wrap gap-1.5">
                      {PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => {
                            setActivePreset(p.label)
                            setAddName(p.name)
                            setAddBaseUrl(p.baseUrl)
                            setAddModelsText(p.modelsText)
                            setStatusMsg(null)
                          }}
                          className={cn(
                            'rounded-md border px-2.5 py-1 text-[11.5px] transition-colors',
                            activePreset === p.label
                              ? 'border-[var(--border-accent)] bg-[var(--bg-accent-soft)] text-slate-100'
                              : 'border-[var(--border-default)] bg-[var(--bg-card)] text-slate-300 hover:border-[var(--border-accent)]'
                          )}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="text-[11px] text-slate-400">服务名称</span>
                        <input
                          value={addName}
                          onChange={(e) => setAddName(e.target.value)}
                          placeholder="例如 DeepSeek"
                          className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-slate-400">API KEY（本地 Ollama 可留空）</span>
                        <input
                          type="password"
                          value={addKey}
                          onChange={(e) => setAddKey(e.target.value)}
                          placeholder="sk-..."
                          className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                        />
                      </label>
                    </div>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-slate-400">Base URL</span>
                      <input
                        value={addBaseUrl}
                        onChange={(e) => setAddBaseUrl(e.target.value)}
                        placeholder="https://api.deepseek.com/v1"
                        className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-slate-400">模型 ID（逗号分隔）</span>
                      <input
                        value={addModelsText}
                        onChange={(e) => setAddModelsText(e.target.value)}
                        placeholder="deepseek-chat, deepseek-reasoner"
                        className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                      />
                    </label>
                    {statusMsg && (
                      <div
                        className={cn(
                          'rounded-md border px-3 py-2 text-[11.5px]',
                          statusMsg.ok
                            ? 'border-[var(--border-success)] bg-[var(--bg-success)] text-emerald-200'
                            : 'border-[var(--border-danger)] bg-[var(--bg-danger-soft)] text-rose-200'
                        )}
                      >
                        {statusMsg.text}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAddProvider()}
                      className="rounded-md bg-blue-600 px-4 py-1.5 text-[12px] font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                    >
                      添加 Provider
                    </button>
                  </div>
                ) : (
                  <div className="space-y-5">
                    {/* API KEY 行 */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11.5px] font-semibold uppercase tracking-wide text-slate-400">
                          API KEY
                        </span>
                        <div className="flex items-center gap-2.5">
                          <span className="flex items-center gap-1.5 text-[11.5px] text-emerald-400">
                            <span className="inline-block size-1.5 rounded-full bg-emerald-400" />
                            {selectedConfig.hasApiKey
                              ? `已配置（${selectedConfig.apiKeyPreview || '加密存储'}）`
                              : '未配置'}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteSelected()}
                            className="rounded-md border border-[var(--border-danger)] px-2.5 py-1 text-[11.5px] text-rose-300 hover:bg-[var(--bg-danger-soft)]"
                          >
                            删除
                          </button>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="password"
                          value={keyDraft}
                          onChange={(e) => setKeyDraft(e.target.value)}
                          placeholder="输入新的 API Key 以替换…"
                          className="flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-3 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSaveSelected()}
                          className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-1.5 text-[12px] text-slate-200 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                        >
                          保存
                        </button>
                      </div>
                    </div>

                    {/* 名称与 Base URL */}
                    <div className="grid grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="text-[11px] text-slate-500">服务名称</span>
                        <input
                          value={nameDraft}
                          onChange={(e) => setNameDraft(e.target.value)}
                          className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 text-[12px] text-slate-200 outline-none focus:border-[var(--border-accent)]"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-slate-500">Base URL</span>
                        <input
                          value={baseUrlDraft}
                          onChange={(e) => setBaseUrlDraft(e.target.value)}
                          className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-200 outline-none focus:border-[var(--border-accent)]"
                        />
                      </label>
                    </div>

                    {/* 可用模型列表 */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[12.5px] font-semibold text-slate-100">可用模型</span>
                          <span className="text-[11.5px] text-slate-500">
                            已启用 {modelsDraft.filter((m) => m.enabled !== false).length}/{modelsDraft.length}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setModelsDraft((prev) => prev.map((m) => ({ ...m, enabled: true })))
                            }
                            className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1 text-[11px] text-slate-300 hover:bg-[var(--bg-hover)]"
                          >
                            全部开启
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setModelsDraft((prev) => prev.map((m) => ({ ...m, enabled: false })))
                            }
                            className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1 text-[11px] text-slate-300 hover:bg-[var(--bg-hover)]"
                          >
                            全部关闭
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRefreshCatalog()}
                            className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1 text-[11px] text-slate-200 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                          >
                            刷新模型目录
                          </button>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        上下文窗口（tokens），留空使用默认值。
                      </p>

                      <div className="overflow-hidden rounded-lg border border-[var(--border-default)] divide-y divide-[var(--border-default)]">
                        {modelsDraft.map((m, idx) => (
                          <div
                            key={`${m.id}-${idx}`}
                            className="flex items-center justify-between gap-3 bg-[var(--bg-card)] px-3.5 py-2.5"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-[12.5px] font-medium text-slate-100">
                                {m.name || m.id}
                              </div>
                              <div className="truncate font-mono text-[10.5px] text-slate-500">
                                {m.id}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                              <input
                                type="number"
                                value={m.contextWindow ?? ''}
                                onChange={(e) => {
                                  const v = e.target.value ? Number(e.target.value) : undefined
                                  setModelsDraft((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, contextWindow: v } : item
                                    )
                                  )
                                }}
                                placeholder="128000"
                                className="w-24 rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2 py-1 text-right font-mono text-[11.5px] text-slate-200 outline-none focus:border-[var(--border-accent)]"
                              />
                              <ToggleSwitch
                                checked={m.enabled !== false}
                                onChange={(checked) =>
                                  setModelsDraft((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, enabled: checked } : item
                                    )
                                  )
                                }
                              />
                              <button
                                type="button"
                                title="移除该模型"
                                onClick={() =>
                                  setModelsDraft((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="text-[11px] text-slate-500 hover:text-rose-300"
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* 手动添加模型 */}
                      <div className="flex gap-2 pt-1">
                        <input
                          value={newModelId}
                          onChange={(e) => setNewModelId(e.target.value)}
                          placeholder="手动输入模型 ID 添加…"
                          className="flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[11.5px] text-slate-200 outline-none focus:border-[var(--border-accent)]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const id = newModelId.trim()
                            if (!id) return
                            setModelsDraft((prev) => [...prev, { id, name: id, enabled: true }])
                            setNewModelId('')
                          }}
                          className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-1.5 text-[11.5px] text-slate-200 hover:bg-[var(--bg-hover)]"
                        >
                          ＋ 添加模型
                        </button>
                      </div>
                    </div>

                    {statusMsg && (
                      <div
                        className={cn(
                          'rounded-md border px-3 py-2 text-[11.5px]',
                          statusMsg.ok
                            ? 'border-[var(--border-success)] bg-[var(--bg-success)] text-emerald-200'
                            : 'border-[var(--border-danger)] bg-[var(--bg-danger-soft)] text-rose-200'
                        )}
                      >
                        {statusMsg.text}
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>

            <footer className="flex shrink-0 items-center justify-between border-t border-[var(--border-default)] bg-[var(--bg-sidebar)] px-5 py-3">
              <span className="text-[11.5px] text-slate-500">
                已打开的会话：重选该模型后生效。
              </span>
              <button
                type="button"
                disabled={busy || addingProvider || !selectedConfig}
                onClick={() => void handleSaveSelected()}
                className="rounded-md bg-blue-600 px-5 py-1.5 text-[12.5px] font-medium text-white hover:bg-blue-500 disabled:opacity-40"
              >
                保存
              </button>
            </footer>
          </>
        )}

        {/* 常规 tab */}
        {tab === 'general' && (
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6">
            <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] p-4">
              <div className="text-[13px] font-medium text-slate-100">默认工具权限模式</div>
              <p className="mt-1 text-[11.5px] text-slate-500">
                控制 Agent 在调用编辑文件、写入文件与执行 PowerShell 命令时是否弹出审批确认。
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => onPermissionModeChange('ask')}
                  className={cn(
                    'rounded-md border px-3.5 py-1.5 text-[12px]',
                    permissionMode === 'ask'
                      ? 'border-[var(--border-accent)] bg-[var(--bg-selected)] text-slate-100'
                      : 'border-[var(--border-default)] text-slate-400 hover:text-slate-200'
                  )}
                >
                  默认审批
                </button>
                <button
                  type="button"
                  onClick={() => onPermissionModeChange('full_access')}
                  className={cn(
                    'rounded-md border px-3.5 py-1.5 text-[12px]',
                    permissionMode === 'full_access'
                      ? 'border-[var(--border-danger)] bg-[var(--bg-danger-soft)] text-rose-100'
                      : 'border-[var(--border-default)] text-slate-400 hover:text-slate-200'
                  )}
                >
                  完全放行
                </button>
              </div>
            </div>

            {overview && (
              <div className="space-y-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] p-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-medium text-slate-100">
                      使用本机 ~/.pi/agent 配置（与 Magpie 互通）
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500">
                      开启后直接共享 <code className="font-mono">~/.pi/agent</code> 目录，自动读取 Magpie
                      写入的 <strong>模型</strong>、<strong>magpie-memory MCP</strong>、<strong>Skills</strong> 和{' '}
                      <strong>扩展</strong>；保存桌面端 BYOK 时按 Provider 合并写入，不覆盖外部配置。
                    </p>
                  </div>
                  <ToggleSwitch
                    checked={useGlobalDir}
                    onChange={(next) => {
                      void (async () => {
                        const saved = await window.awp.nativeAgent.setUseGlobalDir(next)
                        setUseGlobalDir(saved)
                        await reload()
                        await onChanged()
                      })()
                    }}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded bg-[var(--bg-inset)] px-3 py-2 text-[11.5px]">
                  <span className="truncate font-mono text-slate-300">{overview.agentDir}</span>
                  <button
                    type="button"
                    onClick={() => void window.awp.nativeAgent.openConfigDir('root')}
                    className="shrink-0 rounded border border-[var(--border-default)] px-2.5 py-1 text-[11px] text-slate-200 hover:bg-[var(--bg-hover)]"
                  >
                    打开目录
                  </button>
                </div>
                <div className="flex items-center justify-between gap-3 rounded bg-[var(--bg-inset)] px-3 py-2 text-[11.5px]">
                  <span className="truncate font-mono text-slate-300">{overview.sessionsDir}</span>
                  <button
                    type="button"
                    onClick={() => void window.awp.nativeAgent.openConfigDir('sessions')}
                    className="shrink-0 rounded border border-[var(--border-default)] px-2.5 py-1 text-[11px] text-slate-200 hover:bg-[var(--bg-hover)]"
                  >
                    打开会话目录
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 技能 / 子代理 / 插件 tabs */}
        {(tab === 'skills' || tab === 'subagents' || tab === 'plugins') && overview && (() => {
          const items =
            tab === 'skills'
              ? overview.skills
              : tab === 'subagents'
                ? overview.agents
                : overview.extensions
          const sub = tab === 'skills' ? 'skills' : tab === 'subagents' ? 'agents' : 'extensions'
          const title = tab === 'skills' ? '技能 (Skills)' : tab === 'subagents' ? '子代理 (Subagents)' : '插件 (Extensions)'
          const hint =
            tab === 'skills'
              ? '在 skills/ 下放置包含 SKILL.md 的目录，或点击「导入技能目录」一键拷贝（自动隔离在应用目录内）。'
              : tab === 'subagents'
                ? '在 agents/ 下放置子代理定义文件（.md / .json）。'
                : '支持导入单文件脚本（.ts/.js）或扩展包目录（会自动递归复制 node_modules 运行时依赖）。'
          const removeKind = tab === 'skills' ? 'skill' : tab === 'subagents' ? 'agent' : 'extension'
          const handleImport = async (kind: 'skill' | 'extension', mode: 'directory' | 'file') => {
            setResourceMsg(null)
            const res = await window.awp.nativeAgent.importResource(kind, mode)
            if (!res) return
            if (res.ok) {
              setResourceMsg({
                ok: true,
                text: `已导入「${res.name}」，新会话或刷新后自动生效。`
              })
              await reload()
              await onChanged()
            } else {
              setResourceMsg({ ok: false, text: `导入失败：${res.error || '未知错误'}` })
            }
          }
          const handleRemove = async (id: string) => {
            setResourceMsg(null)
            await window.awp.nativeAgent.removeResource(removeKind, id)
            setResourceMsg({ ok: true, text: `已删除「${id}」。` })
            await reload()
            await onChanged()
          }
          return (
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[14px] font-semibold text-slate-100">{title}</h3>
                  <p className="mt-0.5 text-[11.5px] text-slate-500">{hint}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {tab === 'skills' && (
                    <button
                      type="button"
                      onClick={() => void handleImport('skill', 'directory')}
                      className="rounded-md bg-blue-600 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-blue-500"
                    >
                      ＋ 导入技能目录
                    </button>
                  )}
                  {tab === 'plugins' && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleImport('extension', 'directory')}
                        className="rounded-md bg-blue-600 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-blue-500"
                      >
                        ＋ 导入插件目录
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleImport('extension', 'file')}
                        className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-1.5 text-[11.5px] text-slate-200 hover:bg-[var(--bg-hover)]"
                      >
                        ＋ 导入脚本文件
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => void reload()}
                    className="rounded-md border border-[var(--border-default)] px-3 py-1.5 text-[11.5px] text-slate-300 hover:bg-[var(--bg-hover)]"
                  >
                    刷新
                  </button>
                  <button
                    type="button"
                    onClick={() => void window.awp.nativeAgent.openConfigDir(sub)}
                    className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-1.5 text-[11.5px] text-slate-100 hover:bg-[var(--bg-hover)]"
                  >
                    打开目录
                  </button>
                </div>
              </div>

              {resourceMsg && (
                <div
                  className={cn(
                    'rounded-md border px-3 py-2 text-[11.5px]',
                    resourceMsg.ok
                      ? 'border-[var(--border-success)] bg-[var(--bg-success)] text-emerald-200'
                      : 'border-[var(--border-danger)] bg-[var(--bg-danger-soft)] text-rose-200'
                  )}
                >
                  {resourceMsg.text}
                </div>
              )}

              {tab === 'plugins' && extCommands.length > 0 && (
                <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] p-3">
                  <div className="mb-2 text-[11px] font-medium text-slate-400">
                    已发现的扩展斜杠命令（输入框键入 <code className="font-mono">/</code> 即可补全）
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {extCommands.map((cmd) => (
                      <span
                        key={cmd.name}
                        title={cmd.description}
                        className="rounded bg-[var(--bg-card)] px-2 py-0.5 font-mono text-[11px] text-sky-300 ring-1 ring-inset ring-[var(--border-default)]"
                      >
                        /{cmd.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {items.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[var(--border-default)] py-14 text-center text-[12px] text-slate-500">
                  当前目录为空，点击上方导入按钮或「打开目录」即可添加。
                </div>
              ) : (
                <div className="space-y-2">
                  {items.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-3"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-slate-100">{item.name}</div>
                        {item.description && (
                          <div className="mt-0.5 text-[11.5px] text-slate-400">{item.description}</div>
                        )}
                        <div className="mt-1 truncate font-mono text-[10.5px] text-slate-500">
                          {item.path}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRemove(item.id)}
                        className="shrink-0 rounded-md border border-[var(--border-danger)] px-2.5 py-1 text-[11px] text-rose-300 hover:bg-[var(--bg-danger-soft)]"
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })()}

        {/* MCP tab */}
        {tab === 'mcp' && (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-[14px] font-semibold text-slate-100">MCP 服务配置</h3>
                <p className="mt-0.5 text-[11.5px] text-slate-500">
                  保存至独立隔离目录的 <code className="font-mono">mcp.json</code>，重启会话后生效。
                </p>
              </div>
              <button
                type="button"
                onClick={() => void window.awp.nativeAgent.openConfigDir('root')}
                className="rounded-md border border-[var(--border-default)] px-3 py-1.5 text-[11.5px] text-slate-200 hover:bg-[var(--bg-hover)]"
              >
                打开目录
              </button>
            </div>

            {mcpDraft.length > 0 && (
              <div className="space-y-2">
                {mcpDraft.map((s) => (
                  <div
                    key={s.name}
                    className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-slate-100">{s.name}</div>
                      <div className="truncate font-mono text-[10.5px] text-slate-500">
                        {s.url || `${s.command} ${s.args.join(' ')}`}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <ToggleSwitch
                        checked={s.enabled}
                        onChange={(checked) => void handleToggleMcp(s.name, checked)}
                      />
                      <button
                        type="button"
                        onClick={() => void handleDeleteMcp(s.name)}
                        className="rounded-md border border-[var(--border-danger)] px-2 py-1 text-[11px] text-rose-300 hover:bg-[var(--bg-danger-soft)]"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] p-4">
              <div className="text-[12px] font-medium text-slate-200">添加 MCP Server</div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="名称（如 filesystem）"
                  className="rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
                <input
                  value={mcpCmd}
                  onChange={(e) => setMcpCmd(e.target.value)}
                  placeholder="命令（如 npx）"
                  className="rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
                <input
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder="参数（空格分隔）"
                  className="rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleAddMcp()}
                className="rounded-md bg-blue-600 px-4 py-1.5 text-[12px] font-medium text-white hover:bg-blue-500"
              >
                添加并保存
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
