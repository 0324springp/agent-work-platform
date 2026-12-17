import { PRIVACY_COPY } from '@awp/core'
import { agentArchiveSourcePatterns } from '@awp/registry'

/**
 * 隐私告知的展示组件（产品内两处入口共用）。
 *
 * - 正文来自 packages/core/src/privacy.ts 的规范文案；
 * - 读取清单来自 @awp/registry 的 manifest（改 manifest 即同步）；
 * - PRIVACY.md 必须逐字包含同样的文案，由 tests/privacy-notice.test.ts 断言。
 *
 * 向导第一步与设置页「查看首次运行时的完整告知」渲染的是同一个组件，
 * 因此产品内不会出现两套说法。
 */

/** 读取清单（按 Agent 展示） */
export function PrivacyNoticeBody({ compact = false }: { compact?: boolean }) {
  const patterns = agentArchiveSourcePatterns()
  return (
    <div className='space-y-3'>
      <div className='text-[12.5px] leading-relaxed text-slate-300'>{PRIVACY_COPY.notice}</div>
      <div className='rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2.5'>
        <div className='mb-1.5 text-[12px] font-medium text-slate-200'>
          {PRIVACY_COPY.readScopeTitle}
        </div>
        <ul className='space-y-1 font-mono text-[11px] leading-relaxed text-slate-400'>
          {patterns.map((item) => (
            <li key={item.agentId + '|' + item.pattern}>
              <span className='text-slate-300'>{item.agentName}</span>：{item.pattern}
            </li>
          ))}
        </ul>
        <div className='mt-2 text-[11.5px] leading-relaxed text-slate-400'>
          {PRIVACY_COPY.what}
        </div>
        <div className='mt-1.5 text-[11.5px] leading-relaxed text-slate-400'>
          {PRIVACY_COPY.snapshots}
        </div>
      </div>

      <div className='rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2.5'>
        <div className='mb-1.5 text-[12px] font-medium text-slate-200'>
          {PRIVACY_COPY.networkTitle}
        </div>
        <div className='text-[11.5px] leading-relaxed text-slate-400'>
          {PRIVACY_COPY.stays}
        </div>
        <div className='mt-1.5 text-[11.5px] leading-relaxed text-slate-400'>
          {PRIVACY_COPY.network}
        </div>
      </div>

      {!compact && (
        <div className='rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2.5'>
          <div className='mb-1.5 text-[12px] font-medium text-slate-200'>
            {PRIVACY_COPY.thirdPartyTitle}
          </div>
          <div className='text-[11.5px] leading-relaxed text-slate-400'>
            {PRIVACY_COPY.thirdParty}
          </div>
        </div>
      )}

      <div className='rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5'>
        <div className='mb-1.5 text-[12px] font-medium text-slate-200'>
          {PRIVACY_COPY.choiceTitle}
        </div>
        <div className='text-[11.5px] leading-relaxed text-slate-400'>
          {PRIVACY_COPY.onBehavior}
        </div>
        <div className='mt-1.5 text-[11.5px] leading-relaxed text-slate-400'>
          {PRIVACY_COPY.offBehavior}
        </div>
      </div>
    </div>
  )
}
