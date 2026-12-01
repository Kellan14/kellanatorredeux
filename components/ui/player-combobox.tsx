'use client'

import * as React from 'react'
import { Check, ChevronsUpDown, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

interface PlayerComboboxProps {
  players: string[]
  value: string
  onValueChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  disabledValues?: string[]
  inputId?: string
  getOptionLabel?: (value: string) => string
  emptyMessage?: string
  browseOnOpen?: boolean
}

const identityLabel = (value: string) => value

export function PlayerCombobox({
  players,
  value,
  onValueChange,
  placeholder = 'Search players...',
  disabled = false,
  disabledValues = [],
  inputId,
  getOptionLabel = identityLabel,
  emptyMessage = 'No players found',
  browseOnOpen = false,
}: PlayerComboboxProps) {
  const [open, setOpen] = React.useState(false)
  const [search, setSearch] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement>(null)
  const containerRef = React.useRef<HTMLDivElement>(null)

  // Filter players based on search
  const filteredPlayers = React.useMemo(() => {
    if (!search) return players.slice(0, 50) // Show first 50 when no search
    const lowerSearch = search.toLowerCase()
    return players
      .filter(p => p.toLowerCase().includes(lowerSearch) || getOptionLabel(p).toLowerCase().includes(lowerSearch))
      .slice(0, 50) // Limit results for performance
  }, [players, search, getOptionLabel])

  // Close when the press lands outside. pointerdown covers mouse and touch in
  // one listener, where mousedown alone misses taps on non-clickable areas of
  // an iOS page. This is now the only thing that closes the list on an outside
  // press -- see handleContainerBlur below.
  React.useEffect(() => {
    const handlePressOutside = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', handlePressOutside)
    return () => document.removeEventListener('pointerdown', handlePressOutside)
  }, [])

  // iOS does not focus a tapped <button>, so tapping an option blurs the input
  // with relatedTarget = null. Closing on that unmounts the list before the
  // tap's click can fire, and selecting a name does nothing on an iPhone.
  //
  // A delay here cannot fix it, only hide it: iOS defers a tap's synthetic
  // click by up to ~350ms while it watches for a double-tap, so any timer
  // short enough to feel responsive is also short enough to lose the race.
  // So blur closes the list only when focus actually moved somewhere else;
  // a null relatedTarget is left alone, and an outside tap is closed by the
  // pointerdown listener above, which already ignores taps inside the
  // container. Deterministic, with no timer to tune.
  const handleContainerBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (!e.relatedTarget) return
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    setOpen(false)
  }

  // When value changes externally, update search display
  React.useEffect(() => {
    if (!open) {
      setSearch(getOptionLabel(value))
    }
  }, [value, open, getOptionLabel])

  const handleSelect = (player: string) => {
    onValueChange(player)
    setSearch(getOptionLabel(player))
    setOpen(false)
  }

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation()
    onValueChange('')
    setSearch('')
    inputRef.current?.focus()
  }

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearch(e.target.value)
    setOpen(true)
  }

  const handleFocus = () => {
    if (browseOnOpen && !open) setSearch('')
    setOpen(true)
    // Select all text on focus for easy replacement
    inputRef.current?.select()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setOpen(false)
      setSearch(getOptionLabel(value))
    }
    if (e.key === 'Enter' && filteredPlayers.length > 0) {
      e.preventDefault()
      // Select first non-disabled option
      const firstAvailable = filteredPlayers.find(p => !disabledValues.includes(p))
      if (firstAvailable) {
        handleSelect(firstAvailable)
      }
    }
  }

  return (
    <div ref={containerRef} className="relative" onBlur={handleContainerBlur}>
      <div className="relative">
        <Input
          ref={inputRef}
          id={inputId}
          type="text"
          inputMode="search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={search}
          onChange={handleInputChange}
          onFocus={handleFocus}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={disabled}
          className="pr-16"
        />
        <div className="absolute inset-y-0 right-0 flex items-center">
          {value && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-full touch-manipulation px-2 hover:bg-transparent"
              onClick={handleClear}
              aria-label="Clear selection"
              disabled={disabled}
            >
              <X className="h-4 w-4 text-muted-foreground" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-full touch-manipulation px-2 hover:bg-transparent"
            onClick={() => {
              const next = !open
              if (next && browseOnOpen) setSearch('')
              setOpen(next)
              if (next) inputRef.current?.focus()
            }}
            aria-label="Toggle options"
            aria-expanded={open}
            disabled={disabled}
          >
            <ChevronsUpDown className="h-4 w-4 text-muted-foreground" />
          </Button>
        </div>
      </div>

      {open && filteredPlayers.length > 0 && (
        <div className="absolute z-50 mt-1 w-full rounded-md border bg-popover shadow-lg">
          <div className="max-h-[300px] overflow-y-auto p-1">
            {filteredPlayers.map((player) => {
              const isDisabled = disabledValues.includes(player)
              const isSelected = value === player
              return (
                <button
                  key={player}
                  type="button"
                  // Keep focus in the input so tapping an option doesn't blur it first.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => !isDisabled && handleSelect(player)}
                  disabled={isDisabled}
                  className={cn(
                    'relative flex w-full min-h-11 touch-manipulation cursor-pointer select-none items-center rounded-sm px-3 py-2 text-left text-sm outline-none',
                    isSelected && 'bg-accent',
                    isDisabled && 'cursor-not-allowed opacity-50',
                    !isDisabled && !isSelected && 'hover:bg-accent hover:text-accent-foreground'
                  )}
                >
                  <Check
                    className={cn(
                      'mr-2 h-4 w-4',
                      isSelected ? 'opacity-100' : 'opacity-0'
                    )}
                  />
                  {getOptionLabel(player)}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {open && search && filteredPlayers.length === 0 && (
        <div className="absolute z-50 mt-1 w-full rounded-md border bg-popover p-4 text-center text-sm text-muted-foreground shadow-lg">
          {emptyMessage}
        </div>
      )}
    </div>
  )
}
