/**
 * 桌面实时钟面（D25）
 *
 * 纯 SVG 指针钟：时 / 分 / 秒三针 + 12 个刻度，颜色全部取自主题令牌（--surface / --line /
 * --muted / --ink / --accent），三套主题自动适配，不依赖位图。
 * 数字时间不再直接展示，但仍以 sr-only 文本保留（无障碍朗读 + 验收脚本沿用）。
 */

/** 解析 HH:MM:SS，非法值回退到 0，避免 NaN 让指针消失 */
function parseTime(time: string): [number, number, number] {
  const parts = time.split(':').map((piece) => Number.parseInt(piece, 10))
  const safe = (value: number) => (Number.isFinite(value) && value >= 0 ? value : 0)
  return [safe(parts[0] ?? 0) % 24, safe(parts[1] ?? 0) % 60, safe(parts[2] ?? 0) % 60]
}

export interface AnalogClockProps {
  /** 当前时间，格式 HH:MM:SS（由桌面每秒刷新） */
  time: string
  /** 表盘直径（px）；也可由 className 里的 CSS 变量 --clock-size 覆盖（如首页 .desk-clock-lg） */
  size?: number
  className?: string
}

export function AnalogClock({ time, size = 40, className = '' }: AnalogClockProps) {
  const [hours, minutes, seconds] = parseTime(time)
  // 时针连续走：分钟 / 秒也会带动时针微调，和真实机械钟一致
  const hourDeg = (hours % 12) * 30 + minutes * 0.5 + seconds * (0.5 / 60)
  const minuteDeg = minutes * 6 + seconds * 0.1
  const secondDeg = seconds * 6

  return (
    <span
      className={'relative inline-flex shrink-0 items-center justify-center ' + className}
      style={{ width: 'var(--clock-size, ' + size + 'px)', height: 'var(--clock-size, ' + size + 'px)' }}
    >
      <svg
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        aria-hidden="true"
        focusable="false"
        data-desk-clock-face
      >
        <circle
          cx="50"
          cy="50"
          r="47"
          fill="rgb(var(--surface-rgb))"
          stroke="rgb(var(--line-rgb))"
          strokeWidth="2"
        />
        {Array.from({ length: 12 }, (_, index) => {
          const major = index % 3 === 0
          const angle = (index * 30 * Math.PI) / 180
          const inner = major ? 34 : 37.5
          return (
            <line
              key={index}
              x1={50 + Math.sin(angle) * inner}
              y1={50 - Math.cos(angle) * inner}
              x2={50 + Math.sin(angle) * 42}
              y2={50 - Math.cos(angle) * 42}
              stroke={major ? 'rgb(var(--muted-rgb))' : 'rgb(var(--line-rgb))'}
              strokeWidth={major ? 3 : 2}
              strokeLinecap="round"
            />
          )
        })}
        <g data-desk-clock-hand="hour" transform={'rotate(' + hourDeg.toFixed(2) + ' 50 50)'}>
          <line x1="50" y1="50" x2="50" y2="27" stroke="rgb(var(--ink-rgb))" strokeWidth="6" strokeLinecap="round" />
        </g>
        <g data-desk-clock-hand="minute" transform={'rotate(' + minuteDeg.toFixed(2) + ' 50 50)'}>
          <line x1="50" y1="50" x2="50" y2="16" stroke="rgb(var(--ink-rgb))" strokeWidth="4" strokeLinecap="round" />
        </g>
        <g data-desk-clock-hand="second" transform={'rotate(' + secondDeg.toFixed(2) + ' 50 50)'}>
          <line x1="50" y1="60" x2="50" y2="10" stroke="rgb(var(--accent-rgb))" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="50" cy="60" r="2.2" fill="rgb(var(--accent-rgb))" />
        </g>
        <circle cx="50" cy="50" r="3.4" fill="rgb(var(--accent-rgb))" stroke="rgb(var(--surface-rgb))" strokeWidth="1.4" />
      </svg>
    </span>
  )
}
