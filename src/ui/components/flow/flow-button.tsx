import type { ButtonHTMLAttributes } from 'react'
import { cn } from '../../lib/cn.js'

type FlowButtonVariant = 'primary' | 'secondary' | 'quiet'

interface FlowButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: FlowButtonVariant
  /** The key that does the same, shown beside the label. */
  shortcut?: string
}

export function FlowButton(props: FlowButtonProps) {
  const { variant = 'secondary', shortcut, className, children, ...rest } = props
  return (
    <button
      type="button"
      className={cn(flowButtonClass(variant), className)}
      aria-keyshortcuts={shortcut}
      {...rest}
    >
      {children}
      {shortcut && (
        <kbd
          aria-hidden="true"
          title={`Key: ${shortcut}`}
          className={cn(
            'px-1.5 rounded border font-sans text-[11px] font-normal',
            variant === 'primary'
              ? 'border-white/40 text-white'
              : 'border-border text-text-secondary',
          )}
        >
          {shortcut}
        </kbd>
      )}
    </button>
  )
}

/** The look of a flow button, for a link that should look like one. */
export function flowButtonClass(variant: FlowButtonVariant): string {
  return cn(
    'inline-flex items-center gap-2 min-h-11 px-4 rounded-lg border text-sm font-semibold cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
    variant === 'primary' && 'bg-button border-button text-white hover:bg-button-hover',
    variant === 'secondary' && 'bg-bg-secondary border-border text-text hover:bg-hover',
    variant === 'quiet' && 'bg-transparent border-transparent text-text-secondary hover:text-text',
  )
}
