import type { CSSProperties } from 'react'

const variants = {
  quiet: { border: '1px solid var(--theme-elevation-150)', backgroundColor: 'transparent', color: 'var(--theme-elevation-700)' },
  secondary: { border: '1px solid var(--theme-elevation-250)', backgroundColor: 'var(--theme-elevation-100)', color: 'var(--theme-elevation-800)' },
  primary: { border: '1px solid transparent', backgroundColor: 'var(--theme-success-500, #22c55e)', color: 'white' },
  danger: { border: '1px solid transparent', backgroundColor: 'var(--theme-error-500, #ef4444)', color: 'white' },
} satisfies Record<string, CSSProperties>

export type ButtonVariant = keyof typeof variants

/** The buttons in the dialogs of the tree. */
export function buttonStyle(variant: ButtonVariant, disabled = false): CSSProperties {
  return {
    padding: '8px 16px',
    borderRadius: '4px',
    fontSize: '14px',
    fontWeight: 500,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
    ...variants[variant],
  }
}

export const buttonRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  flexWrap: 'wrap',
  gap: '12px',
  marginTop: '24px',
}

export const fieldStyle: CSSProperties = {
  width: '100%',
  padding: '8px 12px',
  border: '1px solid var(--theme-elevation-150)',
  borderRadius: '4px',
  fontSize: '14px',
  backgroundColor: 'var(--theme-input-bg)',
  color: 'var(--theme-elevation-800)',
  boxSizing: 'border-box',
}

export const labelStyle: CSSProperties = {
  display: 'block',
  marginBottom: '6px',
  fontSize: '13px',
  fontWeight: 500,
  color: 'var(--theme-elevation-700)',
}
