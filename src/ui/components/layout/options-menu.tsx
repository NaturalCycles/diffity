import { useState, useRef, useEffect } from 'react'
import type { ReactNode } from 'react'
import { appBase } from '../../lib/base.js'
import { EllipsisIcon } from '../icons/ellipsis-icon.js'
import { GitHubIcon } from '../icons/github-icon.js'
import { MoonIcon } from '../icons/moon-icon.js'
import { SunIcon } from '../icons/sun-icon.js'
import { WrapTextIcon } from '../icons/wrap-text-icon.js'

export const menuItemClass =
  'flex items-center gap-2.5 w-full px-3 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text transition-colors cursor-pointer text-left'

interface OptionsMenuProps {
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  wrapLines: boolean
  onToggleWrapLines: () => void
  renderExtraItems?: (close: () => void) => ReactNode
  /** Items after all the others, set apart, such as one that cannot be undone. */
  renderLastItems?: (close: () => void) => ReactNode
}

export function OptionsMenu(props: OptionsMenuProps) {
  const { theme, onToggleTheme, wrapLines, onToggleWrapLines, renderExtraItems, renderLastItems } =
    props
  const [showMenu, setShowMenu] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!showMenu) {
      return
    }

    function handleClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setShowMenu(false)
      }
    }

    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [showMenu])

  function close() {
    return setShowMenu(false)
  }

  // Only the hosted server serves a review under a base path, and only it has the Sessions and Settings pages.
  const hosted = appBase() !== ''

  return (
    <div className="relative" ref={menuRef}>
      <button
        className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-hover bg-bg-tertiary transition-colors cursor-pointer"
        onClick={() => setShowMenu(!showMenu)}
        title="More options"
      >
        <EllipsisIcon className="w-4 h-4" />
      </button>
      {showMenu && (
        <div className="absolute right-0 top-full mt-1 w-52 py-1 bg-bg-secondary rounded-md shadow-lg ring-1 ring-border z-50">
          {renderExtraItems && renderExtraItems(close)}
          <button
            className={menuItemClass}
            role="checkbox"
            aria-checked={wrapLines}
            onClick={() => {
              onToggleWrapLines()
              close()
            }}
          >
            <WrapTextIcon className="w-3.5 h-3.5" />
            Wrap lines
            <OnOff on={wrapLines} />
          </button>
          <button
            className={menuItemClass}
            onClick={() => {
              onToggleTheme()
              close()
            }}
          >
            {theme === 'light' ? (
              <MoonIcon className="w-3.5 h-3.5" />
            ) : (
              <SunIcon className="w-3.5 h-3.5" />
            )}
            {theme === 'light' ? 'Dark mode' : 'Light mode'}
          </button>
          <div className="border-t border-border my-1" />
          {hosted && (
            <>
              <a href="/" className={menuItemClass} onClick={close}>
                <span className="w-3.5 h-3.5" aria-hidden="true" />
                Sessions
              </a>
              <a href="/settings" className={menuItemClass} onClick={close}>
                <span className="w-3.5 h-3.5" aria-hidden="true" />
                Settings
              </a>
            </>
          )}
          <a
            href="https://github.com/NaturalCycles/diffity"
            target="_blank"
            rel="noopener noreferrer"
            className={menuItemClass}
            onClick={close}
          >
            <GitHubIcon className="w-3.5 h-3.5" />
            diffity on GitHub
          </a>
          {renderLastItems && (
            <>
              <div className="border-t border-border my-1" />
              {renderLastItems(close)}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** The state of a menu item that turns a setting on or off. */
export function OnOff(props: { on: boolean }) {
  const { on } = props

  return (
    <span
      className={`ml-auto text-[10px] ${on ? 'text-accent' : 'text-text-muted'}`}
      aria-hidden="true"
    >
      {on ? 'On' : 'Off'}
    </span>
  )
}
