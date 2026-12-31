import { useEffect, useState } from 'react'
import type {
  ByokConnectionTestResult,
  ByokModelDef,
  ByokProviderConfig
} from '@awp/core'
import { cn } from '@awp/ui'

interface Preset {
  label: string
  name: string
  baseUrl: string
  modelsText: string
}

const PRESETS: Preset[] = [
  {
    label: 'DeepSeek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    modelsText: 'deepseek-chat, deepseek-reasoner'
  },
  {
    label: '通义千问 Qwen',
    name: '阿里云百炼 Qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelsText: 'qwen-plus, qwen-coder-plus, qwen-max'
  },
  {
    label: '硅基流动',
    name: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    modelsText: 'deepseek-ai/DeepSeek-V3, deepseek-ai/DeepSeek-R1'
  },
  {
    label: 'OpenAI',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    modelsText: 'gpt-4o-mini, gpt-4o'
  },
  {
    label: '本地 Ollama',
    name: 'Ollama (本地)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    modelsText: 'qwen2.5-coder:7b'
  },
  {
    label: '自定义',
    name: '',
    baseUrl: '',
    modelsText: ''
  }
]

function parseModelsText(text: string): ByokModelDef[] {
  return text
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((id) => ({ id, name: id }))
}

export function ByokSettingsModal({
  onClose,
  onChanged
}: {
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const [configs, setConfigs] = useState<ByokProviderConfig[]>([])
  const [editingId, setEditingId] = useState<string | undefined>(undefined)
  const [editingKeyPreview, setEditingKeyPreview] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [modelsText, setModelsText] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ByokConnectionTestResult | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [activePreset, setActivePreset] = useState<string | null>(null)

  const reload = async (): Promise<void> => {
    const list = await window.awp.nativeAgent.listByokConfigs()
    setConfigs(list)
  }

  useEffect(() => {
    void reload()
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const resetForm = (): void => {
    setEditingId(undefined)
    setEditingKeyPreview(undefined)
    setName('')
    setBaseUrl('')
    setApiKey('')
    setModelsText('')
    setTestResult(null)
    setFormError(null)
    setActivePreset(null)
  }

  const startEdit = (cfg: ByokProviderConfig): void => {
    setEditingId(cfg.id)
    setEditingKeyPreview(cfg.hasApiKey ? cfg.apiKeyPreview || '已保存' : undefined)
    setName(cfg.name)
    setBaseUrl(cfg.baseUrl)
    setApiKey('')
    setModelsText(cfg.models.map((m) => m.id).join(', '))
    setTestResult(null)
    setFormError(null)
    setActivePreset(null)
  }

  const applyPreset = (preset: Preset): void => {
    setEditingId(undefined)
    setEditingKeyPreview(undefined)
    setName(preset.name)
    setBaseUrl(preset.baseUrl)
    setApiKey('')
    setModelsText(preset.modelsText)
    setTestResult(null)
    setFormError(null)
    setActivePreset(preset.label)
  }

  const handleTest = async (): Promise<void> => {
    if (!baseUrl.trim()) {
      setFormError('请先填写 Base URL')
      return
    }
    setFormError(null)
    setTesting(true)
    setTestResult(null)
    try {
      const res = await window.awp.nativeAgent.testByokConnection({
        id: editingId,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined
      })
      setTestResult(res)
    } catch (err) {
      setTestResult({ ok: false, error: err instanceof Error ? err.message : String(err) })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async (): Promise<void> => {
    const models = parseModelsText(modelsText)
    if (!name.trim()) return setFormError('请填写服务名称')
    if (!baseUrl.trim()) return setFormError('请填写 Base URL')
    if (models.length === 0) return setFormError('请至少填写一个模型 ID')

    setFormError(null)
    setSaving(true)
    try {
      await window.awp.nativeAgent.saveByokConfig({
        id: editingId,
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        models
      })
      await reload()
      await onChanged()
      resetForm()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (id: string): Promise<void> => {
    await window.awp.nativeAgent.deleteByokConfig(id)
    if (editingId === id) resetForm()
    await reload()
    await onChanged()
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
        aria-label="API 模型配置"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-default)] px-5 py-3.5">
          <div>
            <h2 className="text-[14px] font-semibold text-slate-100">自带 API 模型配置（BYOK）</h2>
            <p className="mt-0.5 text-[11.5px] text-slate-500">
              API Key 通过系统 safeStorage 加密保存在本机，请求直连目标端点，不经由任何平台服务器
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-slate-400 hover:bg-[var(--bg-hover)] hover:text-slate-100"
          >
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {/* 已保存配置 */}
          {configs.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-slate-400">已配置的模型服务</div>
              {configs.map((cfg) => (
                <div
                  key={cfg.id}
                  className={cn(
                    'flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5',
                    editingId === cfg.id
                      ? 'border-[var(--border-accent)] bg-[var(--bg-accent-soft)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-card)]'
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[12.5px] font-medium text-slate-100">
                        {cfg.name}
                      </span>
                      <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                        {cfg.hasApiKey ? cfg.apiKeyPreview || '已存 Key' : '无 Key'}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-slate-500">
                      {cfg.baseUrl} · {cfg.models.map((m) => m.id).join(', ')}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => startEdit(cfg)}
                      className="rounded-md border border-[var(--border-default)] px-2.5 py-1 text-[11.5px] text-slate-300 hover:bg-[var(--bg-hover)]"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(cfg.id)}
                      className="rounded-md border border-[var(--border-danger)] px-2.5 py-1 text-[11.5px] text-rose-300 hover:bg-[var(--bg-danger-soft)]"
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 快捷预设 */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-slate-400">快速填充常用服务</div>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-[11.5px] transition-colors',
                    activePreset === preset.label
                      ? 'border-[var(--border-accent)] bg-[var(--bg-accent-soft)] text-slate-100'
                      : 'border-[var(--border-default)] bg-[var(--bg-card)] text-slate-300 hover:border-[var(--border-accent)] hover:text-slate-100'
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* 表单 */}
          <div className="space-y-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] p-4">
            <div className="flex items-center justify-between">
              <div className="text-[12px] font-medium text-slate-200">
                {editingId
                  ? '编辑模型服务'
                  : activePreset === '自定义'
                    ? '自定义模型服务（OpenAI Compatible）'
                    : '新增模型服务'}
              </div>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-[11px] text-slate-400 hover:text-slate-200"
                >
                  取消编辑
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">服务名称</span>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如 DeepSeek"
                  className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
              </label>
              <label className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">
                    API Key {editingId ? '（留空保持不变）' : '（本地 Ollama 可留空）'}
                  </span>
                  {editingId && editingKeyPreview && (
                    <span className="rounded bg-[var(--bg-success)] px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                      已加密保存
                    </span>
                  )}
                </div>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={
                    editingId && editingKeyPreview
                      ? `已保存：${editingKeyPreview}（输入新 Key 可替换）`
                      : 'sk-...'
                  }
                  className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">Base URL（OpenAI Compatible）</span>
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">模型 ID（多个用逗号分隔）</span>
              <input
                value={modelsText}
                onChange={(e) => setModelsText(e.target.value)}
                placeholder="deepseek-chat, deepseek-reasoner"
                className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
              />
            </label>

            {formError && (
              <div className="rounded-md border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-3 py-1.5 text-[11.5px] text-rose-200">
                {formError}
              </div>
            )}

            {testResult && (
              <div
                className={cn(
                  'space-y-1.5 rounded-md border px-3 py-2 text-[11.5px]',
                  testResult.ok
                    ? 'border-[var(--border-success)] bg-[var(--bg-success)] text-emerald-200'
                    : 'border-[var(--border-danger)] bg-[var(--bg-danger-soft)] text-rose-200'
                )}
              >
                <div>
                  {testResult.ok
                    ? `连接成功（${testResult.latencyMs ?? 0}ms${
                        typeof testResult.modelCount === 'number'
                          ? `，发现 ${testResult.modelCount} 个模型`
                          : ''
                      }）`
                    : `连接失败：${testResult.error || '未知错误'}`}
                </div>
                {testResult.ok && testResult.modelIds && testResult.modelIds.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="text-[10.5px] text-emerald-300/80">服务端实际模型：</span>
                    {testResult.modelIds.slice(0, 8).map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setModelsText(id)}
                        title="点击填入模型 ID"
                        className="rounded border border-[var(--border-success)] bg-black/20 px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-100 hover:bg-black/35"
                      >
                        {id}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTest()}
                className="rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-1.5 text-[12px] text-slate-200 hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                {testing ? '测试中…' : '测试连接'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="rounded-md bg-[var(--bg-primary)] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--bg-primary-hover)] disabled:opacity-50"
              >
                {saving ? '保存中…' : editingId ? '保存修改' : '添加服务'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
