import clsx from 'clsx';
import { Clock3 } from 'lucide-react';
import { IMPORTANCE_LABEL, type StudyImportance, type StudyTask, type StudyZone } from '@/core/study/types';
import { isTemplate } from '@/core/study/recurrence';
import { isLeafTask } from '@/core/study/taskTree';
import { deadlineCountdown, logicalDayKey, logicalDayStart, DAY_MS, formatHHmm } from '@/core/study/time';

const ZONE_EMOJI: Record<string, string> = {
  book: '📘', study: '📚', inbox: '📥', work: '💼', life: '🌿', health: '🏃', code: '💻',
  reading: '📖', english: '🔤', math: '📐', science: '🔬', art: '🎨', music: '🎵',
};

/** 分区小图标：已知 icon 用 emoji，自定义分区用彩色圆点。 */
export function ZoneIcon({ zone, size = 14 }: { zone: StudyZone; size?: number }) {
  const emoji = ZONE_EMOJI[zone.icon ?? ''];
  if (emoji) return <span aria-hidden className="leading-none" style={{ fontSize: size }}>{emoji}</span>;
  return <span aria-hidden className="inline-block shrink-0 rounded-full" style={{ width: size * 0.72, height: size * 0.72, backgroundColor: zone.color }} />;
}

export const IMPORTANCE_CHIP: Record<StudyImportance, string> = {
  low: 'border border-line bg-paper text-muted',
  medium: 'bg-blue-soft/70 text-blue',
  high: 'bg-warning-soft text-warning',
  critical: 'bg-danger/10 text-danger',
};

export function ImportanceChip({ importance, className = '' }: { importance: StudyImportance; className?: string }) {
  return (
    <span className={clsx('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium', IMPORTANCE_CHIP[importance] ?? IMPORTANCE_CHIP.low, className)}>
      {IMPORTANCE_LABEL[importance] ?? '低'}
    </span>
  );
}

/** 软 / 硬截止倒计时徽标（仿 Clockie 的「软 24 小时后截止」「硬 2 天后截止」）。 */
export function DeadlineChips({ task, now }: { task: StudyTask; now: number }) {
  const items: { key: string; label: string; tone: string }[] = [];
  if (task.softDeadlineAt !== null) {
    const overdue = task.softDeadlineAt < now;
    items.push({
      key: 'soft',
      label: `软 ${deadlineCountdown(task.softDeadlineAt, now)}`,
      tone: overdue ? 'bg-danger/10 text-danger' : 'bg-warning-soft text-warning',
    });
  }
  if (task.hardDeadlineAt !== null) {
    items.push({
      key: 'hard',
      label: `硬 ${deadlineCountdown(task.hardDeadlineAt, now)}`,
      tone: 'bg-danger/10 text-danger',
    });
  }
  if (items.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {items.map((item) => (
        <span key={item.key} data-plan-deadline={item.key} className={clsx('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px]', item.tone)}>
          <Clock3 size={11} />
          {item.label}
        </span>
      ))}
    </span>
  );
}

export function ProgressBar({ percent, className = '' }: { percent: number; className?: string }) {
  return (
    <div className={clsx('h-1.5 w-full overflow-hidden rounded-full bg-line/60', className)}>
      <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
  );
}

/** 逻辑日的时间范围文案：2026-12-20 04:00 → 次日 03:59。 */
export function logicalDayRange(now: number): string {
  const start = logicalDayStart(now);
  return `${logicalDayKey(now)} ${formatHHmm(start)} → 次日 ${formatHHmm(start + DAY_MS - 60000)}`;
}

/** 分区内待办叶子任务数（不含模板）。 */
export function zonePendingCount(tasks: StudyTask[], zoneId: string): number {
  return tasks.filter((task) => task.zoneId === zoneId && task.status !== 'done' && !isTemplate(task) && isLeafTask(tasks, task.id)).length;
}

export function logicalDateLabel(key: string): string {
  const [, m, d] = key.split('-').map((part) => Number(part));
  return `${m}月${d}日`;
}
