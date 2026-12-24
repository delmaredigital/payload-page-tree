'use client'

import type { SlugHistoryEntry } from '../types.js'
import { Dialog } from './Dialog.js'
import { buttonRowStyle, buttonStyle } from './buttonStyle.js'
import { formatDate, formatReason } from './slugHistory.js'

interface SlugHistoryModalProps {
  isOpen: boolean
  pageName: string
  currentSlug: string
  history: SlugHistoryEntry[]
  onRestore: (slug: string) => void
  onClose: () => void
}

const urlStyle: React.CSSProperties = {
  fontFamily: 'monospace',
  fontSize: '13px',
  color: 'var(--theme-elevation-800)',
  overflowWrap: 'anywhere',
}

export function SlugHistoryModal({
  isOpen,
  pageName,
  currentSlug,
  history,
  onRestore,
  onClose,
}: SlugHistoryModalProps) {
  if (!isOpen) return null

  return (
    <Dialog title={`URL History of "${pageName}"`} onClose={onClose}>
      <div style={{ fontSize: '13px', color: 'var(--theme-elevation-600)' }}>Now</div>
      <div style={urlStyle}>/{currentSlug}</div>

      <div style={{ marginTop: '16px', fontSize: '13px', color: 'var(--theme-elevation-600)' }}>Before</div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {history.map((entry, index) => (
          <li
            key={`${entry.slug}-${index}`}
            style={{
              padding: '10px 0',
              borderTop: index > 0 ? '1px solid var(--theme-elevation-100)' : 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
            }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={urlStyle}>/{entry.slug}</div>
              <div style={{ fontSize: '12px', color: 'var(--theme-elevation-600)' }}>
                {formatReason(entry.reason)} {formatDate(entry.changedAt)}
              </div>
            </div>
            <button type="button" onClick={() => onRestore(entry.slug)} style={{ ...buttonStyle('quiet'), padding: '6px 12px', fontSize: '13px' }}>
              Restore
            </button>
          </li>
        ))}
      </ul>

      <div style={buttonRowStyle}>
        <button type="button" onClick={onClose} style={buttonStyle('quiet')}>
          Close
        </button>
      </div>
    </Dialog>
  )
}

export default SlugHistoryModal
