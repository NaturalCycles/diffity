import type { ReactNode } from 'react';
import { cn } from '../../lib/cn.js';

export interface SegmentedToggleOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

interface SegmentedToggleProps<T extends string> {
  options: SegmentedToggleOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

export function SegmentedToggle<T extends string>(props: SegmentedToggleProps<T>) {
  const { options, value, onChange } = props;

  return (
    <div className="flex items-center rounded-md overflow-hidden">
      {options.map((option) => {
        const isActive = option.value === value;
        return (
          <button
            key={option.value}
            className={cn(
              'flex items-center gap-1.5 px-2.5 py-1 text-xs transition-colors duration-150 cursor-pointer',
              isActive
                ? 'bg-button text-white'
                : 'bg-bg-tertiary text-text-secondary hover:bg-hover hover:text-text'
            )}
            onClick={() => onChange(option.value)}
            aria-pressed={isActive}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
