'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Dialog } from './Dialog.js'
import type { Url } from './urls.js'
import { buttonRowStyle, buttonStyle, fieldStyle, labelStyle, type ButtonVariant } from './buttonStyle.js'

interface ActionButton {
  label: string
  onClick: () => void
  variant?: ButtonVariant
}

interface ConfirmationModalProps {
  isOpen: boolean
  title: string
  message?: ReactNode
  confirmLabel?: string
  danger?: boolean
  onConfirm?: () => void
  onCancel: () => void
  /** Custom action buttons - if provided, replaces the confirm button */
  actions?: ActionButton[]
  /** What the message needs is not there yet: the buttons don't work, only Cancel does. */
  waiting?: boolean
  /** The exact text someone must type before the action buttons work. Cancel always works. */
  typeToConfirm?: string
}

export function ConfirmationModal({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirm',
  danger = false,
  onConfirm,
  onCancel,
  actions,
  waiting = false,
  typeToConfirm,
}: ConfirmationModalProps) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const actionRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const [typedText, setTypedText] = useState('')

  // Reset typed text whenever the modal opens or the expected text changes
  useEffect(() => {
    if (isOpen) setTypedText('')
  }, [isOpen, typeToConfirm])

  // Enter must not delete anything by itself, so there the focus starts on Cancel
  useEffect(() => {
    if (isOpen) (inputRef.current ?? (danger ? cancelRef : actionRef).current)?.focus()
  }, [isOpen, danger, typeToConfirm])

  if (!isOpen) return null

  const disabled = waiting || (typeToConfirm !== undefined && typedText !== typeToConfirm)
  const buttons = actions ?? [{ label: confirmLabel, onClick: () => onConfirm?.(), variant: danger ? 'danger' as const : 'primary' as const }]

  return (
    <Dialog title={title} onClose={onCancel}>
      {message && (
        <div style={{ fontSize: '14px', color: 'var(--theme-elevation-700)', lineHeight: 1.5 }}>
          {message}
        </div>
      )}

      {typeToConfirm !== undefined && (
        <div style={{ marginTop: '16px' }}>
          <label htmlFor={inputId} style={labelStyle}>
            Type &quot;{typeToConfirm}&quot; to confirm
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            autoComplete="off"
            value={typedText}
            onChange={(e) => setTypedText(e.target.value)}
            style={{ ...fieldStyle, fontFamily: 'monospace' }}
          />
        </div>
      )}

      <div style={buttonRowStyle}>
        <button ref={cancelRef} type="button" onClick={onCancel} style={buttonStyle('quiet')}>
          Cancel
        </button>
        {buttons.map((action, index) => (
          <button
            key={action.label}
            ref={index === 0 ? actionRef : undefined}
            type="button"
            onClick={action.onClick}
            disabled={disabled}
            style={buttonStyle(action.variant ?? 'primary', disabled)}
          >
            {action.label}
          </button>
        ))}
      </div>
    </Dialog>
  )
}

/** A URL now, and what it would become. In words where it can't be shown. */
export function UrlChange({ from, to }: { from?: Url; to?: Url }) {
  const rows = [['From', from], ['To', to]] as const
  return (
    <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px', margin: '12px 0 0' }}>
      {rows.map(([label, url]) => url && (
        <div key={label} style={{ display: 'contents' }}>
          <dt style={{ color: 'var(--theme-elevation-600)' }}>{label}</dt>
          <dd style={{ margin: 0, lineHeight: '21px', overflowWrap: 'anywhere', color: 'var(--theme-elevation-800)', ...(typeof url === 'string' && { fontFamily: 'monospace', fontSize: '13px' }) }}>
            {typeof url === 'string' ? url : url.words}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export default ConfirmationModal
