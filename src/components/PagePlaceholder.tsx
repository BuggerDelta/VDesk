import type { LucideIcon } from 'lucide-react'

export function PagePlaceholder(props: {
  icon: LucideIcon
  title: string
  desc: string
  day: string
}) {
  const Icon = props.icon
  return (
    <div className="mx-auto flex max-w-[1080px] flex-col items-center px-8 py-24 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accentsoft text-accent">
        <Icon size={26} strokeWidth={1.6} />
      </div>
      <h1 className="text-xl font-semibold serif">{props.title}</h1>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">{props.desc}</p>
      <span className="mt-5 rounded-full border border-line bg-surface px-3 py-1 text-xs text-muted">
        {props.day}
      </span>
    </div>
  )
}
