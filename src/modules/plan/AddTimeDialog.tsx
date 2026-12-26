import { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { Check } from 'lucide-react';
import { Modal } from '@/components/common/Modal';
import { START_TIME_OPTIONS } from '@/core/study/constants';
import { formatCompactDuration } from '@/core/study/time';
import type { StudyZone, StudyZoneCapacity } from '@/core/study/types';
import { ZoneIcon } from './PlanBits';

export interface AddTimeDialogProps {
  open: boolean;
  initialZoneId: string | null;
  startAfter: boolean;
  zones: StudyZone[];
  capacities: Map<string, StudyZoneCapacity>;
  globalRemaining: number;
  onClose: () => void;
  onConfirm: (zoneId: string | null, minutes: number, startAfter: boolean) => void | Promise<void>;
}

/** 开干前的「你现在有多少时间」弹层：按分区加时后可直接开始第一件要做的事。 */
export function AddTimeDialog({ open, initialZoneId, startAfter, zones, capacities, globalRemaining, onClose, onConfirm }: AddTimeDialogProps) {
  const [zoneId, setZoneId] = useState<string | null>(initialZoneId);
  const [minutes, setMinutes] = useState(60);
  const [customOpen, setCustomOpen] = useState(false);
  const [customText, setCustomText] = useState('45');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setZoneId(initialZoneId);
    setMinutes(60);
    setCustomOpen(false);
    setCustomText('45');
    setBusy(false);
  }, [open, initialZoneId]);

  const rows = useMemo(() => {
    const list: { id: string | null; zone: StudyZone | null; existing: number; hint: string }[] = [
      { id: null, zone: null, existing: globalRemaining, hint: '哪个分区都能用' },
    ];
    for (const zone of zones) {
      const cap = capacities.get(zone.id);
      list.push({
        id: zone.id,
        zone,
        existing: cap?.currentRemainingMinutes ?? 0,
        hint: `固定额度剩 ${formatCompactDuration(cap?.fixedRemainingMinutes ?? 0)}`,
      });
    }
    return list;
  }, [zones, capacities, globalRemaining]);

  const effectiveMinutes = customOpen ? Math.min(1440, Math.max(1, Math.round(Number(customText) || 0))) : minutes;
  const currentRow = rows.find((row) => row.id === zoneId) ?? rows[0];

  async function handleConfirm() {
    if (busy || !Number.isFinite(effectiveMinutes) || effectiveMinutes <= 0) return;
    setBusy(true);
    try {
      await onConfirm(zoneId, effectiveMinutes, startAfter);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={startAfter ? '开工前：你现在有多少时间？' : '加一点可用时间'}
      description={startAfter
        ? '「固定额度」只是安排用的配额，真正能投入的是你此刻有的时间。加多少，工作台就按多少排。'
        : '给某个分区或全体加时；加完后可用于推进任务进度。'}
      width={640}
      bodyClassName="p-5 sm:p-6"
      footer={
        <>
          <button type="button" onClick={onClose} className="rounded-ctrl border border-line bg-surface px-4 py-2 text-sm text-ink transition hover:bg-paper focus-ring">取消</button>
          <button
            type="button"
            data-plan-addtime-confirm
            onClick={() => void handleConfirm()}
            disabled={busy || effectiveMinutes <= 0}
            className="rounded-ctrl bg-accent px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:brightness-105 disabled:opacity-50 focus-ring"
          >
            {busy ? '处理中…' : `加 ${formatCompactDuration(effectiveMinutes)}${startAfter ? ' 并开干' : ''}`}
          </button>
        </>
      }
    >
      <div className="space-y-3" data-plan-addtime-rows>
        {rows.map((row) => {
          const selected = row.id === zoneId;
          return (
            <div
              key={row.id ?? 'global'}
              data-plan-addtime-row={row.id ?? 'global'}
              data-plan-addtime-selected={selected ? '1' : '0'}
              className={clsx(
                'rounded-2xl border p-3.5 transition sm:p-4',
                selected ? 'border-accent bg-accentsoft/50' : 'border-line bg-paper/60',
              )}
            >
              <div className="flex flex-wrap items-start gap-2">
                <button
                  type="button"
                  onClick={() => setZoneId(row.id)}
                  className="flex min-w-0 flex-1 items-start gap-2 text-left focus-ring rounded-lg"
                >
                  <span className={clsx('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', selected ? 'border-accent bg-accent text-white' : 'border-line bg-surface')}>
                    {selected && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
                      {row.zone ? <ZoneIcon zone={row.zone} size={14} /> : null}
                      {row.zone ? row.zone.name : '全体·不限分区'}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-relaxed text-muted">
                      {row.zone ? `${row.zone.name} · ${row.hint} · 已有 ${formatCompactDuration(row.existing)}` : `${row.hint} · 已有 ${formatCompactDuration(row.existing)}`}
                    </span>
                  </span>
                </button>
              </div>
              {selected && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  {START_TIME_OPTIONS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      data-plan-addtime-preset={preset}
                      onClick={() => { setCustomOpen(false); setMinutes(preset); }}
                      className={clsx(
                        'rounded-full px-3 py-1 text-xs transition focus-ring',
                        !customOpen && minutes === preset ? 'bg-accent text-white' : 'bg-surface text-ink hover:bg-accentsoft',
                      )}
                    >
                      {formatCompactDuration(preset)}
                    </button>
                  ))}
                  <button
                    type="button"
                    data-plan-addtime-custom-toggle
                    onClick={() => setCustomOpen((v) => !v)}
                    className={clsx(
                      'rounded-full px-3 py-1 text-xs transition focus-ring',
                      customOpen ? 'bg-accent text-white' : 'bg-surface text-ink hover:bg-accentsoft',
                    )}
                  >
                    自定义
                  </button>
                  {customOpen && (
                    <span className="inline-flex items-center gap-1 text-xs text-muted">
                      <input
                        type="number"
                        min={1}
                        max={1440}
                        value={customText}
                        data-plan-addtime-custom-input
                        onChange={(event) => setCustomText(event.target.value)}
                        className="w-16 rounded-ctrl border border-line bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
                      />
                      分钟
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-4 rounded-xl bg-paper px-4 py-3 text-xs text-muted" data-plan-addtime-summary>
        本次加 <span className="font-medium text-ink">{formatCompactDuration(effectiveMinutes)}</span>
        {currentRow?.zone ? ` · ${currentRow.zone.name}` : ' · 全体'}
        {' '}· 加完后当前可用时间{' '}
        <span className="font-medium text-ink">{formatCompactDuration((currentRow?.existing ?? 0) + effectiveMinutes)}</span>
      </div>
    </Modal>
  );
}
