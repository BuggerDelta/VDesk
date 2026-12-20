import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/core/db/schema';
import { SESSION_KEY, readSessionFromRow } from '@/core/study/session';

/** 订阅 kv 'study.session'；会话进行中每秒刷新 now 供计时显示。 */
export function useStudySession(): { session: ReturnType<typeof readSessionFromRow>; now: number } {
  const row = useLiveQuery(() => db.kv.get(SESSION_KEY), [], undefined);
  const [now, setNow] = useState(() => Date.now());
  const active = !!row?.value;
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return { session: row === undefined ? null : readSessionFromRow(row), now: active ? Math.max(now, Date.now() - 5000) : Date.now() };
}
