import type { ReactNode } from 'react'
import {
  APPEARANCE_CHOICES,
  DEFAULT_TERMINAL_PREFS,
  PRIVACY_COPY,
  TERMINAL_FONT_CHOICES
} from '@awp/core'
import { cn } from '@awp/ui'
import { resolveAppVersion, useApp } from '../store'
import { PrivacyNoticeBody } from './PrivacyNotice'

const WEIGHTS = [300, 400, 500, 600, 700]

const ACTIVE = 'border-[var(--border-accent)] bg-[var(--bg-accent-soft)] text-slate-100'
const IDLE =
  'border-[var(--border-strong)] bg-[var(--bg-control)] text-slate-400 hover:border-[var(--border-control-hover)] hover:text-slate-200'

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline gap-2">
        <span className="text-[12.5px] text-slate-300">{title}</span>
        {hint && <span className="text-[11px] text-slate-600">{hint}</span>}
      </div>
      {children}
    </div>
  )
}

function Switch({
  checked,
  onChange,
  label
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-6 w-11 shrink-0 rounded-full border transition-colors',
        checked
          ? 'border-[var(--border-accent)] bg-[var(--bg-primary)]'
          : 'border-[var(--border-strong)] bg-[var(--bg-inset)]'
      )}
    >
      <span
        className={cn(
          'absolute top-1/2 size-4 -translate-y-1/2 rounded-full bg-white shadow transition-[left]',
          checked ? 'left-[22px]' : 'left-[3px]'
        )}
      />
    </button>
  )
}

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const prefs = useApp((state) => state.terminalPrefs)
  const setPrefs = useApp((state) => state.setTerminalPrefs)
  const appearance = useApp((state) => state.appearance)
  const resolvedTheme = useApp((state) => state.resolvedTheme)
  const setAppearance = useApp((state) => state.setAppearance)
  const launchAtLogin = useApp((state) => state.launchAtLogin)
  const setLaunchAtLogin = useApp((state) => state.setLaunchAtLogin)
  const notificationPrefs = useApp((state) => state.notificationPrefs)
  const setNotificationPrefs = useApp((state) => state.setNotificationPrefs)
  const updateState = useApp((state) => state.updateState)
  const appInfo = useApp((state) => state.appInfo)
  const version = resolveAppVersion(appInfo, updateState)
  const setAutoUpdateEnabled = useApp((state) => state.setAutoUpdateEnabled)
  const checkForUpdate = useApp((state) => state.checkForUpdate)
  const gate = useApp((state) => state.gateSettings)
  const setGate = useApp((state) => state.setGateSettings)
  const archivePrivacy = useApp((state) => state.archivePrivacy)
  const setArchiveEnabled = useApp((state) => state.setArchiveEnabled)
  const archiveSaving = useApp((state) => state.archiveSaving)
  const diagnosticsPath = useApp((state) => state.diagnosticsPath)
  const exportDiagnostics = useApp((state) => state.exportDiagnostics)
  const revealDiagnostics = useApp((state) => state.revealDiagnostics)
  // 自动更新的实际状态由主进程判定（开发 / 预发布 / 未配置更新源都会禁用）
  const updateHint =
    updateState?.lastMessage ??
    (updateState?.supported ? '仅正式版通道启用' : '当前版本不检查更新')

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-[600px] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-dialog)] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-default)] px-4 py-3">
          <div>
            <div className="text-[13.5px] font-medium text-slate-200">设置</div>
            <div className="text-[11.5px] text-slate-500">外观、通知、隐私、安全与终端显示</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1.5 text-[13px] text-slate-500 hover:bg-[var(--bg-button)] hover:text-slate-200"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <Section title="外观" hint={resolvedTheme === 'light' ? '当前：浅色' : '当前：深色'}>
            <div className="flex gap-1.5">
              {APPEARANCE_CHOICES.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  title={choice.hint}
                  onClick={() => void setAppearance(choice.id)}
                  className={cn(
                    'flex-1 rounded-md border px-3 py-2 text-[12.5px] transition-colors',
                    appearance === choice.id ? ACTIVE : IDLE
                  )}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          </Section>

          <Section title="开机启动" hint={launchAtLogin ? '已开启' : '已关闭'}>
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
              <div>
                <div className="text-[12.5px] text-slate-300">开机后自动启动</div>
                <div className="text-[11px] text-slate-500">
                  登录 Windows 后自动打开 AgentWorkPlatform
                </div>
              </div>
              <Switch
                checked={launchAtLogin}
                onChange={(checked) => void setLaunchAtLogin(checked)}
                label="开机后自动启动"
              />
            </div>
          </Section>

          <div className="flex items-center gap-2 pt-1">
            <span className="text-[12px] font-medium text-slate-400">通知</span>
            <span className="h-px flex-1 bg-[var(--border-default)]" />
            <span className="text-[11px] text-slate-600">
              Agent 需要你确认时会提醒
            </span>
          </div>

          <Section title="总开关">
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
              <div>
                <div className="text-[12.5px] text-slate-300">启用系统通知</div>
                <div className="text-[11px] text-slate-500">
                  关闭后只在工作台内显示状态，托盘不再显示角标
                </div>
              </div>
              <Switch
                checked={notificationPrefs.enabled}
                onChange={(checked) => void setNotificationPrefs({ enabled: checked })}
                label="启用系统通知"
              />
            </div>
          </Section>

          <Section title="通知时机">
            <div className="space-y-2">
              {
                [
                  {
                    key: 'onWaiting' as const,
                    label: '等待确认',
                    hint: 'Agent 卡在授权确认上时提醒（最常用）'
                  },
                  {
                    key: 'onError' as const,
                    label: '异常退出',
                    hint: '进程以非零退出码结束时提醒'
                  },
                  {
                    key: 'onFinished' as const,
                    label: '正常完成',
                    hint: '会话跑完时提醒（长任务较多时建议关闭）'
                  }
                ].map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5"
                  >
                    <div>
                      <div className="text-[12.5px] text-slate-300">{item.label}</div>
                      <div className="text-[11px] text-slate-500">{item.hint}</div>
                    </div>
                    <Switch
                      checked={notificationPrefs[item.key]}
                      onChange={(checked) =>
                        void setNotificationPrefs({ [item.key]: checked })
                      }
                      label={item.label}
                    />
                  </div>
                ))
              }
            </div>
          </Section>

          <Section title="自动更新" hint={updateHint}>
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
              <div className="pr-3">
                <div className="text-[12.5px] text-slate-300">检查并自动安装新版本</div>
                <div className="text-[11px] text-slate-500">{updateHint}</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void checkForUpdate()}
                  disabled={!updateState?.supported}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-[11.5px] transition-colors',
                    updateState?.supported
                      ? IDLE
                      : 'cursor-not-allowed border-[var(--border-strong)] bg-[var(--bg-inset)] text-slate-600'
                  )}
                >
                  检查更新
                </button>
                <Switch
                  checked={updateState?.enabled ?? false}
                  onChange={(checked) => void setAutoUpdateEnabled(checked)}
                  label="自动更新"
                />
              </div>
            </div>
          </Section>

          <div className="flex items-center gap-2 pt-1">
            <span className="text-[12px] font-medium text-slate-400">隐私</span>
            <span className="h-px flex-1 bg-[var(--border-default)]" />
            <span className="text-[11px] text-slate-600">
              首次运行告知的完整内容，随时可改
            </span>
          </div>

          <Section
            title="读取本机 Agent 会话文件"
            hint={!archivePrivacy ? '未获取到偏好' : archivePrivacy.decision === 'pending'
              ? '默认开启，等待同意' : archivePrivacy.enabled ? '已开启' : '已关闭'}
          >
            {archivePrivacy?.decision === 'pending' ? (
              <div className="space-y-2">
                <div className="text-[12px] text-slate-300">{PRIVACY_COPY.goal}</div>
                <PrivacyNoticeBody />
                <div className="flex gap-2">
                  <button type="button" disabled={archiveSaving} onClick={() => void setArchiveEnabled(true)}
                    className="rounded-md bg-[var(--bg-primary)] px-3 py-1.5 text-[12px] text-white">
                    {PRIVACY_COPY.acceptLabel}
                  </button>
                  <button type="button" disabled={archiveSaving} onClick={() => void setArchiveEnabled(false)}
                    className="rounded-md border border-[var(--border-default)] px-3 py-1.5 text-[12px] text-slate-300">
                    {PRIVACY_COPY.declineLabel}
                  </button>
                </div>
              </div>
            ) : archivePrivacy && (
              <div className="space-y-2">
                <div className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
                  <div className="pr-3">
                    <div className="text-[12.5px] text-slate-300">归档历史会话（全文搜索 / 历史回放的数据来源）</div>
                    <div className="text-[11px] text-slate-500">
                      {archivePrivacy.enabled
                        ? '开启中：按下面的清单读取会话文件，解析结果只存本机'
                        : '已关闭：不读取任何第三方会话文件，已导入的归档数据已清空'}
                    </div>
                  </div>
                  <Switch
                    checked={archivePrivacy.enabled}
                    onChange={(checked) => void setArchiveEnabled(checked)}
                    label="读取本机 Agent 会话文件"
                  />
                </div>
                <details className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
                  <summary className="cursor-pointer text-[12px] text-slate-300">
                    查看首次运行时的完整告知
                  </summary>
                  <div className="mt-2 space-y-2">
                    <div className="text-[12px] text-slate-300">{PRIVACY_COPY.goal}</div>
                    <PrivacyNoticeBody />
                  </div>
                </details>
              </div>
            )}
          </Section>

          <div className="flex items-center gap-2 pt-1">
            <span className="text-[12px] font-medium text-slate-400">安全</span>
            <span className="h-px flex-1 bg-[var(--border-default)]" />
            <span className="text-[11px] text-slate-600">默认只记录不拦截</span>
          </div>

          <Section title="审计留痕" hint="每次能力判定都记进本地日志">
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
              <div className="pr-3">
                <div className="text-[12.5px] text-slate-300">记录能力判定日志</div>
                <div className="text-[11px] text-slate-500">
                  记录通道名、判定等级、原因码与涉及路径；只存在本机，不上传
                </div>
              </div>
              <Switch
                checked={gate.audit}
                onChange={(checked) => void setGate({ audit: checked })}
                label="记录能力判定日志"
              />
            </div>
          </Section>

          <Section title="能力闸门" hint={gate.enforce ? '拦截已开启' : '拦截已关闭'}>
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
              <div className="pr-3">
                <div className="text-[12.5px] text-slate-300">拦截越界调用</div>
                <div className="text-[11px] text-slate-500">
                  {gate.enforce
                    ? '路径越界的调用会被主进程直接拒绝'
                    : '当前关闭：越界调用只记录，不拒绝'}
                </div>
              </div>
              <Switch
                checked={gate.enforce}
                onChange={(checked) => void setGate({ enforce: checked })}
                label="拦截越界调用"
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
              <div className="pr-3">
                <div className="text-[12.5px] text-slate-300">破坏性操作二次确认</div>
                <div className="text-[11px] text-slate-500">
                  {gate.requireConfirmation
                    ? '破坏性操作会先弹确认框，主进程校验一次性令牌后才放行'
                    : '当前关闭：破坏性操作直接执行'}
                </div>
              </div>
              <Switch
                checked={gate.requireConfirmation}
                onChange={(checked) => void setGate({ requireConfirmation: checked })}
                label="破坏性操作二次确认"
              />
            </div>
          </Section>

          <Section title="诊断包" hint="本地生成 zip，不自动上传">
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
              <div className="min-w-0 pr-3">
                <div className="text-[12.5px] text-slate-300">一键导出诊断包</div>
                <div className="truncate text-[11px] text-slate-500">
                  {diagnosticsPath ?? '含日志、版本信息与 Agent 体检结果，不含会话内容'}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {diagnosticsPath && (
                  <button
                    type="button"
                    onClick={() => void revealDiagnostics()}
                    className={cn(
                      'rounded-md border px-2.5 py-1 text-[11.5px] transition-colors',
                      IDLE
                    )}
                  >
                    打开目录
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void exportDiagnostics()}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-[11.5px] transition-colors',
                    IDLE
                  )}
                >
                  导出
                </button>
              </div>
            </div>
          </Section>

          <div className="flex items-center gap-2 pt-1">
            <span className="text-[12px] font-medium text-slate-400">终端外观</span>
            <span className="h-px flex-1 bg-[var(--border-default)]" />
            <span className="text-[11px] text-slate-600">
              内置 JetBrains Mono / Cascadia Code，无需系统安装
            </span>
          </div>

          <Section title="字体">
            <div className="flex gap-1.5">
              {TERMINAL_FONT_CHOICES.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  onClick={() => void setPrefs({ fontFamily: choice.id })}
                  className={cn(
                    'flex-1 rounded-md border px-3 py-2 text-[12.5px] transition-colors',
                    prefs.fontFamily === choice.id ? ACTIVE : IDLE
                  )}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          </Section>

          <Section title="字号" hint={`${prefs.fontSize}px · Ctrl + = / - 快速调整`}>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={10}
                max={28}
                step={1}
                value={prefs.fontSize}
                onChange={(event) => void setPrefs({ fontSize: Number(event.target.value) })}
                className="h-1 flex-1 cursor-pointer appearance-none rounded bg-[var(--border-strong)] accent-[var(--accent)]"
              />
              <span className="w-10 text-right font-mono text-[12px] text-slate-400">
                {prefs.fontSize}
              </span>
            </div>
          </Section>

          <Section title="行高" hint={prefs.lineHeight.toFixed(2)}>
            <input
              type="range"
              min={1}
              max={2}
              step={0.05}
              value={prefs.lineHeight}
              onChange={(event) => void setPrefs({ lineHeight: Number(event.target.value) })}
              className="h-1 w-full cursor-pointer appearance-none rounded bg-[var(--border-strong)] accent-[var(--accent)]"
            />
          </Section>

          <Section title="字重">
            <div className="flex gap-1.5">
              {WEIGHTS.map((weight) => (
                <button
                  key={weight}
                  type="button"
                  onClick={() => void setPrefs({ fontWeight: weight })}
                  className={cn(
                    'flex-1 rounded-md border px-2 py-1.5 text-[12px] transition-colors',
                    prefs.fontWeight === weight ? ACTIVE : IDLE
                  )}
                >
                  {weight}
                </button>
              ))}
            </div>
          </Section>

          <Section title="光标闪烁">
            <button
              type="button"
              onClick={() => void setPrefs({ cursorBlink: !prefs.cursorBlink })}
              className={cn(
                'rounded-md border px-3 py-1.5 text-[12.5px] transition-colors',
                prefs.cursorBlink ? ACTIVE : 'border-[var(--border-strong)] bg-[var(--bg-control)] text-slate-400'
              )}
            >
              {prefs.cursorBlink ? '已开启' : '已关闭'}
            </button>
          </Section>

          <Section title="预览">
            <div
              className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-viewer)] px-3 py-2.5 text-slate-200"
              style={{
                fontFamily: `"${prefs.fontFamily}", Consolas, monospace`,
                fontSize: prefs.fontSize,
                lineHeight: prefs.lineHeight,
                fontWeight: prefs.fontWeight
              }}
            >
              <div>$ pnpm dev</div>
              <div className="text-emerald-300">✓ 0 error · 中文字形 ABCDEF 0123456789</div>
            </div>
          </Section>

          <div className="flex items-center gap-2 pt-1">
            <span className="text-[12px] font-medium text-slate-400">关于</span>
            <span className="h-px flex-1 bg-[var(--border-default)]" />
            <span className="text-[11px] text-slate-600">版本与运行环境</span>
          </div>

          <Section title="关于" hint={version ? `当前版本 v${version}` : '正在读取版本…'}>
            <div className="space-y-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[12.5px] text-slate-300">AgentWorkPlatform</div>
                  <div className="text-[11px] text-slate-500">
                    统一管理本机所有编程 Agent 的桌面工作台
                  </div>
                </div>
                <span className="shrink-0 rounded-md border border-[var(--border-accent)] bg-[var(--bg-accent-soft)] px-2 py-0.5 font-mono text-[12px] text-slate-100">
                  {version ? `v${version}` : '…'}
                </span>
              </div>
              {appInfo && (
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-[var(--border-default)] pt-2 text-[11px]">
                  <dt className="text-slate-500">Electron</dt>
                  <dd className="text-right font-mono text-slate-400">{appInfo.electron || '—'}</dd>
                  <dt className="text-slate-500">Chromium</dt>
                  <dd className="text-right font-mono text-slate-400">{appInfo.chrome || '—'}</dd>
                  <dt className="text-slate-500">Node</dt>
                  <dd className="text-right font-mono text-slate-400">{appInfo.node || '—'}</dd>
                  <dt className="text-slate-500">平台</dt>
                  <dd className="text-right font-mono text-slate-400">{appInfo.platform || '—'}</dd>
                </dl>
              )}
            </div>
          </Section>
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-default)] px-4 py-2.5">
          <button
            type="button"
            onClick={() => void setPrefs(DEFAULT_TERMINAL_PREFS)}
            className="rounded-md px-3 py-1.5 text-[12px] text-slate-500 hover:bg-[var(--bg-hover)] hover:text-slate-300"
          >
            恢复终端默认
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[var(--bg-button)] px-4 py-1.5 text-[12.5px] text-slate-200 hover:bg-[var(--bg-button-hover)]"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  )
}
