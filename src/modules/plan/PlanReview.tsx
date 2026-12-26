import { CheckCircle2, Clock3, RotateCcw } from 'lucide-react';
import { sumClearedMinutes, sumInvestedMinutes } from '@/core/study/events';
import { formatCompactDuration, formatDuration, formatHHmm, shiftDayKey } from '@/core/study/time';
import type { StudyEvent } from '@/core/study/types';
import type { PlanController } from './controller';
import { ZoneIcon } from './PlanBits';

const EVENT_LABEL: Record<StudyEvent['kind'], string> = {
  progress: '记录进度',
  complete: '完成任务',
  leave: '离开 / 清空',
  addTime: '加入可用时间',
};

/** 回顾：今日与近 7 天投入、分区分项、今日事件流水（可撤销最近一条）与已完成任务。 */
export function PlanReview({ ctrl }: { ctrl: PlanController }) {
  const { desk, taskById, handleUndo } = ctrl;
  const { data, derived, todayKey, now } = desk;
  if (!data || !derived) return null;
  const { events, tasks, zones } = data;
  const { doneToday, investedToday, lastUndoable } = derived;

  const clearedToday = sumClearedMinutes(events, todayKey);
  const days = Array.from({ length: 7 }, (_, index) => {
    const dayKey = shiftDayKey(todayKey, -(6 - index));
    return { dayKey, minutes: sumInvestedMinutes(events, dayKey) };
  });
  const weekTotal = days.reduce((sum, day) => sum + day.minutes, 0);
  const maxDay = Math.max(60, ...days.map((day) => day.minutes));
  let streak = 0;
  for (let offset = 0; offset < 60; offset += 1) {
    if (sumInvestedMinutes(events, shiftDayKey(todayKey, -offset)) > 0) streak += 1;
    else break;
  }

  const zoneStats = zones.map((zone) => ({
    zone,
    minutes: sumInvestedMinutes(events, todayKey, zone.id),
    cap: derived.capacities.byZone.get(zone.id),
  }));
  const maxZoneMinutes = Math.max(1, ...zoneStats.map((item) => item.minutes));

  const todayEvents = events
    .filter((event) => event.dayKey === todayKey)
    .sort((a, b) => b.at - a.at)
    .slice(0, 30);

  function eventText(event: StudyEvent): string {
    const task = event.taskId ? taskById.get(event.taskId) : undefined;
    const zone = event.zoneId ? ctrl.zoneById.get(event.zoneId) : undefined;
    return task?.title ?? zone?.name ?? '全体·不限分区';
  }

  return (
    <div className="space-y-5" data-plan-review>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-serif text-xl font-semibold text-ink">回顾</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">看看投入去了哪里。每次推进、完成、加时和离开都会记成一条流水，可撤销最近一条。</p>
        </div>
        {lastUndoable && (
          <button
            type="button"
            data-review-undo
            onClick={() => void handleUndo()}
            className="inline-flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 py-2 text-xs text-ink transition hover:border-accent hover:text-accent focus-ring"
          >
            <RotateCcw size={13} /> 撤销最近一条
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { key: 'invested', label: '今日已投入', value: formatDuration(investedToday), accent: 'text-accent' },
          { key: 'done', label: '今日完成', value: `${doneToday.length} 项`, accent: 'text-success' },
          { key: 'cleared', label: '今日离开清空', value: formatDuration(clearedToday), accent: 'text-muted' },
          { key: 'streak', label: '连续投入', value: `${streak} 天`, accent: 'text-blue' },
        ].map((item) => (
          <div key={item.key} data-review-stat={item.key} className="card-surface min-w-0 p-4">
            <div className="text-[11px] text-muted">{item.label}</div>
            <div className={`mt-1.5 break-words text-lg font-semibold tabular-nums sm:text-xl ${item.accent}`} data-review-value={item.key}>{item.value}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
        <section className="card-surface min-w-0 p-4 sm:p-5" data-review-week>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-ink">最近 7 天投入</h3>
            <span className="ml-auto text-[11px] text-muted">合计 {formatDuration(weekTotal)}</span>
          </div>
          <div className="mt-4 grid grid-cols-7 items-end gap-1.5 sm:gap-2.5" data-review-bars>
            {days.map((day) => {
              const percent = day.minutes > 0 ? Math.max(6, Math.round((day.minutes / maxDay) * 100)) : 0;
              const isToday = day.dayKey === todayKey;
              return (
                <div key={day.dayKey} data-review-day={day.dayKey} data-review-minutes={day.minutes} className="flex min-w-0 flex-col items-center gap-1.5">
                  <span className="text-[10px] tabular-nums text-muted sm:text-[11px]">{day.minutes > 0 ? formatCompactDuration(day.minutes) : '0'}</span>
                  <div className="flex h-28 w-full items-end justify-center rounded-lg bg-paper/70 px-1.5 pt-2">
                    <div
                      className={`w-full max-w-[34px] rounded-t-md transition-[height] ${isToday ? 'bg-accent' : 'bg-accent/35'}`}
                      style={{ height: `${percent}%` }}
                    />
                  </div>
                  <span className={`truncate text-[10px] sm:text-[11px] ${isToday ? 'font-medium text-accent' : 'text-muted'}`}>
                    {isToday ? '今天' : day.dayKey.slice(5).replace('-', '/')}
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        <section className="card-surface min-w-0 p-4 sm:p-5" data-review-zones>
          <h3 className="text-sm font-semibold text-ink">今天投入去了哪些分区</h3>
          <div className="mt-3 space-y-3">
            {zoneStats.map(({ zone, minutes, cap }) => (
              <div key={zone.id} data-review-zone={zone.id} data-review-zone-minutes={minutes} className="min-w-0">
                <div className="flex items-center gap-2 text-xs">
                  <ZoneIcon zone={zone} size={13} />
                  <span className="min-w-0 flex-1 truncate text-ink">{zone.name}</span>
                  <span className="shrink-0 tabular-nums text-muted">{formatDuration(minutes)}</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-line/60">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, Math.round((minutes / maxZoneMinutes) * 100))}%` }} />
                </div>
                <div className="mt-1 text-[10px] text-muted">当前可用 {formatCompactDuration(cap?.effectiveMinutes ?? 0)} · 固定额度剩 {formatCompactDuration(cap?.fixedRemainingMinutes ?? 0)}</div>
              </div>
            ))}
          </div>
          {investedToday === 0 && (
            <p className="mt-3 rounded-xl border border-dashed border-line px-3 py-3 text-[11px] leading-relaxed text-muted">
              今天还没有投入记录。到工作台点「开干！」，专注的整分钟会记到对应任务和分区上。
            </p>
          )}
        </section>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
        <section className="card-surface min-w-0 overflow-hidden" data-review-events>
          <div className="flex flex-wrap items-center gap-2 px-4 py-3.5 sm:px-5">
            <h3 className="text-sm font-semibold text-ink">今日流水</h3>
            <span className="ml-auto text-[11px] text-muted">共 {events.filter((event) => event.dayKey === todayKey).length} 条</span>
          </div>
          {todayEvents.length === 0 ? (
            <p className="border-t border-line px-4 py-6 text-xs leading-relaxed text-muted sm:px-5">还没有记录。加时间、推进或完成任务后，这里会按时间倒序列出。</p>
          ) : (
            <ul className="max-h-96 divide-y divide-line border-t border-line overflow-auto">
              {todayEvents.map((event) => {
                const undone = event.undoneAt !== null;
                return (
                  <li key={event.id} data-review-event={event.id} data-review-event-kind={event.kind} data-review-event-undone={undone ? '1' : '0'} className="flex min-w-0 items-start gap-2.5 px-4 py-2.5 sm:px-5">
                    <span className="mt-0.5 w-11 shrink-0 text-[11px] tabular-nums text-muted">{formatHHmm(event.at)}</span>
                    <div className="min-w-0 flex-1">
                      <div className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs ${undone ? 'text-muted line-through' : 'text-ink'}`}>
                        <span className="font-medium">{EVENT_LABEL[event.kind]}</span>
                        <span className="min-w-0 break-words">{eventText(event)}</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted">
                        {event.kind === 'leave'
                          ? `清空 ${formatDuration(event.minutes)}`
                          : event.kind === 'addTime'
                            ? `+${formatDuration(event.minutes)}`
                            : `${event.minutes} 分钟`}
                        {undone && ' · 已撤销'}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="card-surface min-w-0 p-4 sm:p-5" data-review-recent>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-ink">今天完成的任务</h3>
            <span className="ml-auto text-[11px] text-muted">{doneToday.length} 项</span>
          </div>
          {doneToday.length === 0 ? (
            <p className="mt-3 text-[11px] leading-relaxed text-muted">还没有完成的任务。完成一项后可以在这里看到它和实际投入时间。</p>
          ) : (
            <ul className="mt-2 divide-y divide-line">
              {doneToday.map((task) => (
                <li key={task.id} data-review-done={task.id} className="flex items-center gap-2 py-2 text-xs">
                  <CheckCircle2 size={14} className="shrink-0 text-success" />
                  <span className="min-w-0 flex-1 truncate text-ink">{task.title}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted">{task.actualMinutes !== null ? `${task.actualMinutes} 分钟` : formatCompactDuration(task.spentMinutes)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 flex items-center gap-1.5 text-[11px] text-muted">
            <Clock3 size={12} /> 现在 {formatHHmm(now)} · 数据仅保存在本机浏览器
          </div>
        </section>
      </div>
    </div>
  );
}
