/**
 * 本地时区的 YYYY-MM-DD。
 * 不能用 toISOString().slice(0, 10)：它返回 UTC 日期，在 UTC+8 的 00:00–08:00
 * 会落到前一天，导致「今日计划」与 AI 提示里的当前日期不一致。
 */
export function todayStr(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
}
