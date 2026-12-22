import { cn } from '../../lib/cn.js'

type ThreadBadgeVariant = 'resolved' | 'dismissed' | 'outdated'

interface ThreadBadgeProps {
  variant: ThreadBadgeVariant
  children?: React.ReactNode
  size?: 'sm' | 'default'
}

const variantStyles: Record<ThreadBadgeVariant, string> = {
  resolved: 'bg-added/20 text-added',
  dismissed: 'bg-bg-tertiary text-text-muted line-through',
  outdated: 'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-200',
}

const titles: Partial<Record<ThreadBadgeVariant, string>> = {
  dismissed: 'Marked not a problem. Diffity does not post it.',
}

const defaultLabels: Record<ThreadBadgeVariant, string> = {
  resolved: 'Resolved',
  dismissed: 'Dismissed',
  outdated: 'Outdated',
}

export function ThreadBadge(props: ThreadBadgeProps) {
  const { variant, children, size = 'default' } = props

  return (
    <span
      title={titles[variant]}
      className={cn(
        'rounded-full font-medium',
        size === 'sm' ? 'px-1 py-0.5 text-[9px]' : 'px-1.5 py-0.5 text-[10px]',
        variantStyles[variant],
      )}
    >
      {children ?? defaultLabels[variant]}
    </span>
  )
}
