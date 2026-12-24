'use client'

import { useState, useMemo, useEffect, useRef } from 'react'
import type { TreeNode } from '../types.js'
import { Dialog } from './Dialog.js'
import { buttonRowStyle, buttonStyle } from './buttonStyle.js'

interface FolderSelectModalProps {
  isOpen: boolean
  title: string
  treeData: TreeNode[]
  currentFolderIds: (string | null)[]
  excludeIds: string[]
  onSelect: (folderId: string | null) => void
  onCancel: () => void
}

const icon = (path: React.ReactNode) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden>
    {path}
  </svg>
)

const rowStyle = (depth: number, selected: boolean, disabled = false): React.CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  width: '100%',
  padding: '8px 12px',
  paddingLeft: `${8 + depth * 20}px`,
  border: 'none',
  borderRadius: '4px',
  backgroundColor: selected ? 'var(--theme-elevation-100)' : 'transparent',
  cursor: disabled ? 'not-allowed' : 'pointer',
  opacity: disabled ? 0.5 : 1,
  textAlign: 'left',
  fontSize: '14px',
  color: 'var(--theme-elevation-800)',
})

export function FolderSelectModal({
  isOpen,
  title,
  treeData,
  currentFolderIds,
  excludeIds,
  onSelect,
  onCancel,
}: FolderSelectModalProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const moveButtonRef = useRef<HTMLButtonElement>(null)

  // Reset state when modal opens
  useEffect(() => {
    if (isOpen) {
      setSelectedId(null)
      setExpandedIds(new Set())
      moveButtonRef.current?.focus()
    }
  }, [isOpen])

  // Moving somewhere else is only possible if at least one item is not there yet
  const isValidSelection = useMemo(
    () => !currentFolderIds.every((id) => id === selectedId),
    [selectedId, currentFolderIds],
  )

  if (!isOpen) return null

  const toggleExpand = (id: string) =>
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const renderFolders = (nodes: TreeNode[], depth: number): React.ReactNode =>
    nodes.filter(({ type }) => type === 'folder').map((folder) => {
      const hasChildren = folder.children.some(({ type }) => type === 'folder')
      const isExpanded = expandedIds.has(folder.id)
      const disabled = excludeIds.includes(folder.id)
      return (
        <div key={folder.id}>
          <button
            type="button"
            className="page-tree__option"
            disabled={disabled}
            aria-pressed={selectedId === folder.id}
            onClick={() => setSelectedId(folder.id)}
            style={rowStyle(depth, selectedId === folder.id, disabled)}
          >
            <span
              onClick={(e) => {
                if (!hasChildren) return
                e.stopPropagation()
                toggleExpand(folder.id)
              }}
              style={{ display: 'flex', width: '16px', flexShrink: 0, transform: isExpanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s ease' }}
            >
              {hasChildren && icon(<path d="M9 18l6-6-6-6" />)}
            </span>
            {icon(<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />)}
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {folder.name}
            </span>
          </button>
          {isExpanded && renderFolders(folder.children, depth + 1)}
        </div>
      )
    })

  return (
    <Dialog title={title} onClose={onCancel}>
      <div style={{ height: 'min(320px, 50vh)', overflow: 'auto', margin: '0 -8px' }}>
        <button
          type="button"
          className="page-tree__option"
          aria-pressed={selectedId === null}
          onClick={() => setSelectedId(null)}
          style={rowStyle(0, selectedId === null)}
        >
          <span style={{ width: '16px', flexShrink: 0 }} />
          {icon(<><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></>)}
          Top level
        </button>
        {renderFolders(treeData, 1)}
      </div>

      <div style={buttonRowStyle}>
        <button type="button" onClick={onCancel} style={buttonStyle('quiet')}>
          Cancel
        </button>
        <button
          ref={moveButtonRef}
          type="button"
          onClick={() => onSelect(selectedId)}
          disabled={!isValidSelection}
          style={buttonStyle('primary', !isValidSelection)}
        >
          Move Here
        </button>
      </div>
    </Dialog>
  )
}

export default FolderSelectModal
