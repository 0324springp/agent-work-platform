import { useEffect, useState } from 'react'
import type { SshHostConfig } from '@awp/core'
import { cn } from '@awp/ui'

export function SshHostModal({
  onClose,
  onChanged,
  onSelectHost
}: {
  onClose: () => void
  onChanged: () => Promise<void>
  onSelectHost?: (host: SshHostConfig) => void
}) {
  const [hosts, setHosts] = useState<SshHostConfig[]>([])
  const [editingId, setEditingId] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [user, setUser] = useState('root')
  const [remotePath, setRemotePath] = useState('')
  const [privateKeyPath, setPrivateKeyPath] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reload = async (): Promise<void> => {
    setHosts(await window.awp.nativeAgent.listSshHosts())
  }

  useEffect(() => {
    void reload()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const reset = (): void => {
    setEditingId(undefined)
    setName('')
    setHost('')
    setPort('22')
    setUser('root')
    setRemotePath('')
    setPrivateKeyPath('')
    setPassword('')
    setError(null)
  }

  const startEdit = (item: SshHostConfig): void => {
    setEditingId(item.id)
    setName(item.name)
    setHost(item.host)
    setPort(String(item.port))
    setUser(item.user)
    setRemotePath(item.remotePath ?? '')
    setPrivateKeyPath(item.privateKeyPath ?? '')
    setPassword('')
    setError(null)
  }

  const handleSave = async (): Promise<void> => {
    if (!name.trim()) return setError('请填写主机名称')
    if (!host.trim()) return setError('请填写主机地址 / IP')
    if (!user.trim()) return setError('请填写用户名')
    setError(null)
    setSaving(true)
    try {
      const saved = await window.awp.nativeAgent.saveSshHost({
        id: editingId,
        name: name.trim(),
        host: host.trim(),
        port: Number(port) || 22,
        user: user.trim(),
        remotePath: remotePath.trim() || undefined,
        privateKeyPath: privateKeyPath.trim() || undefined,
        password: password || undefined
      })
      await reload()
      await onChanged()
      if (onSelectHost && !editingId) onSelectHost(saved)
      reset()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (id: string): Promise<void> => {
    await window.awp.nativeAgent.deleteSshHost(id)
    if (editingId === id) reset()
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
        aria-label="SSH 主机管理"
        className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-default)] px-5 py-3.5">
          <div>
            <h2 className="text-[14px] font-semibold text-slate-100">SSH 主机管理</h2>
            <p className="mt-0.5 text-[11.5px] text-slate-500">
              密码通过系统 safeStorage 加密保存在本机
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
          {hosts.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-slate-400">已保存的 SSH 主机</div>
              {hosts.map((item) => (
                <div
                  key={item.id}
                  className={cn(
                    'flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5',
                    editingId === item.id
                      ? 'border-[var(--border-accent)] bg-[var(--bg-accent-soft)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-card)]'
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-medium text-slate-100">
                      {item.name}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-slate-500">
                      {item.user}@{item.host}:{item.port}
                      {item.remotePath ? ` · ${item.remotePath}` : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {onSelectHost && (
                      <button
                        type="button"
                        onClick={() => {
                          onSelectHost(item)
                          onClose()
                        }}
                        className="rounded-md bg-[var(--bg-primary)] px-2.5 py-1 text-[11px] text-white hover:bg-[var(--bg-primary-hover)]"
                      >
                        使用
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => startEdit(item)}
                      className="rounded-md border border-[var(--border-default)] px-2 py-1 text-[11px] text-slate-300 hover:bg-[var(--bg-hover)]"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(item.id)}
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
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-slate-200">
                {editingId ? '编辑 SSH 主机' : '新增 SSH 主机'}
              </span>
              {editingId && (
                <button
                  type="button"
                  onClick={reset}
                  className="text-[11px] text-slate-400 hover:text-slate-200"
                >
                  取消编辑
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">名称</span>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如 开发机 / 香港服务器"
                  className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">主机地址 / IP</span>
                <input
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="192.168.1.10"
                  className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">用户名</span>
                <input
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                  placeholder="root"
                  className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">端口</span>
                <input
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder="22"
                  className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">远程工作目录（可选）</span>
                <input
                  value={remotePath}
                  onChange={(e) => setRemotePath(e.target.value)}
                  placeholder="/root/project"
                  className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">私钥路径（可选）</span>
                <input
                  value={privateKeyPath}
                  onChange={(e) => setPrivateKeyPath(e.target.value)}
                  placeholder="~/.ssh/id_ed25519"
                  className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 font-mono text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">
                密码（使用私钥可留空{editingId ? '，留空保持不变' : ''}）
              </span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-app)] px-2.5 py-1.5 text-[12px] text-slate-100 outline-none focus:border-[var(--border-accent)]"
              />
            </label>

            {error && (
              <div className="rounded-md border border-[var(--border-danger)] bg-[var(--bg-danger-soft)] px-3 py-1.5 text-[11.5px] text-rose-200">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="rounded-md bg-[var(--bg-primary)] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--bg-primary-hover)] disabled:opacity-50"
              >
                {saving ? '保存中…' : editingId ? '保存修改' : '添加主机'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
