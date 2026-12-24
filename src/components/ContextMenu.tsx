'use client'

import { createContext, useContext, useState, useCallback, useEffect, useRef, useLayoutEffect, type ReactNode } from 'react'
import type { TreeNode, ContextMenuAction } from '../types.js'

interface ContextMenuState {
  isOpen: boolean
  x: number
  y: number
  node: TreeNode | null
}

interface ContextMenuContextValue {
  state: ContextMenuState
  /** Opens at the pointer, or below the element for a button or the keyboard. */
  openMenu: (e: React.SyntheticEvent<Element>, node: TreeNode) => void
  closeMenu: () => void
  onAction: (action: ContextMenuAction) => void
}

const ContextMenuContext = createContext<ContextMenuContextValue | null>(null)

export function useContextMenu() {
  const context = useContext(ContextMenuContext)
  if (!context) {
    throw new Error('useContextMenu must be used within ContextMenuProvider')
  }
  return context
}

interface ContextMenuProviderProps {
  children: ReactNode
  adminRoute: string
  onAction: (node: TreeNode, action: ContextMenuAction) => void
  puckEnabled?: boolean
  /** What people call one document of this collection. */
  singular?: string
}

export function ContextMenuProvider({ children, onAction, puckEnabled = false, singular = 'Page' }: ContextMenuProviderProps) {
  const [state, setState] = useState<ContextMenuState>({
    isOpen: false,
    x: 0,
    y: 0,
    node: null,
  })
  // What had the focus before the menu
  const before = useRef<HTMLElement | null>(null)

  const openMenu = useCallback((e: React.SyntheticEvent<Element>, node: TreeNode) => {
    e.preventDefault()
    before.current = document.activeElement as HTMLElement | null
    const { clientX = 0, clientY = 0 } = e.type === 'contextmenu' ? (e as React.MouseEvent) : {}
    const row = e.type !== 'click' && (e.target as Element).closest('[role="treeitem"]')
    const box = (row || e.currentTarget).getBoundingClientRect()
    const [x, y] = clientX || clientY ? [clientX, clientY] : [row ? box.left + 40 : box.left, box.bottom]
    setState({ isOpen: true, x, y, node })
  }, [])

  const closeMenu = useCallback(() => {
    before.current?.focus()
    setState((prev) => ({ ...prev, isOpen: false, node: null }))
  }, [])

  const handleAction = useCallback(
    (action: ContextMenuAction) => {
      const { node } = state
      closeMenu()
      if (node) onAction(node, action)
    },
    [state.node, onAction, closeMenu],
  )

  return (
    <ContextMenuContext.Provider value={{ state, openMenu, closeMenu, onAction: handleAction }}>
      {children}
      {state.isOpen && state.node && (
        <ContextMenuOverlay
          x={state.x}
          y={state.y}
          node={state.node}
          onAction={handleAction}
          onClose={closeMenu}
          puckEnabled={puckEnabled}
          singular={singular}
        />
      )}
    </ContextMenuContext.Provider>
  )
}

const newPage = <><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" /><polyline points="14 2 14 8 20 8" /><line x1="12" y1="18" x2="12" y2="12" /><line x1="9" y1="15" x2="15" y2="15" /></>
const folder = <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
const newFolder = <>{folder}<line x1="12" y1="11" x2="12" y2="17" /><line x1="9" y1="14" x2="15" y2="14" /></>
const pencil = <><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></>
const copy = <><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>

const icons = {
  newPage,
  newFolder,
  edit: pencil,
  editInPayload: <><rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><line x1="3" y1="9" x2="21" y2="9" /><line x1="9" y1="21" x2="9" y2="9" /></>,
  editInNewTab: <><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></>,
  viewOnSite: <><circle cx="12" cy="12" r="10" /><line x1="2" y1="12" x2="22" y2="12" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></>,
  copySlug: <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>,
  duplicate: copy,
  rename: <><path d="M4 7V4h16v3" /><path d="M9 20h6" /><path d="M12 4v16" /></>,
  editUrl: pencil,
  moveTo: <>{folder}<path d="M12 11v6" /><path d="M9 14l3-3 3 3" /></>,
  urlHistory: <><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></>,
  publish: <><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></>,
  unpublish: <><circle cx="12" cy="12" r="10" /><line x1="4.93" y1="4.93" x2="19.07" y2="19.07" /></>,
  regenerateSlugs: <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />,
  delete: <><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></>,
} satisfies Partial<Record<ContextMenuAction, ReactNode>>

type Item = [action: keyof typeof icons, label: string] | false | '' | undefined

/** What the menu of a page or folder offers, in groups with a line between them. */
export function menuGroups(node: TreeNode, puckEnabled: boolean, singular: string): Item[][] {
  if (node.type === 'folder') {
    return [
      [['newPage', `New ${singular}`], ['newFolder', 'New Folder']],
      [['rename', 'Rename'], ['editUrl', 'Edit URL'], ['moveTo', 'Move to...'], ['regenerateSlugs', 'Regenerate URLs']],
      [['delete', 'Delete']],
    ]
  }
  return [
    [
      ['edit', puckEnabled ? 'Edit with Visual Editor' : 'Edit'],
      puckEnabled && ['editInPayload', 'Edit Details'],
      ['editInNewTab', 'Open in New Tab'],
      node.slug && ['viewOnSite', 'View on Site'],
      node.slug && ['copySlug', 'Copy URL'],
    ],
    [
      ['duplicate', 'Duplicate'],
      ['rename', 'Rename'],
      ['editUrl', 'Edit URL'],
      ['moveTo', 'Move to...'],
      Boolean(node.slugHistory?.length) && ['urlHistory', 'URL History'],
    ],
    // A collection without drafts has nothing to publish
    [node.status === 'draft' ? ['publish', 'Publish'] : node.status === 'published' && ['unpublish', 'Unpublish']],
    [['delete', 'Delete']],
  ]
}

interface ContextMenuOverlayProps {
  x: number
  y: number
  node: TreeNode
  onAction: (action: ContextMenuAction) => void
  onClose: () => void
  puckEnabled: boolean
  singular: string
}

function ContextMenuOverlay({ x, y, node, onAction, onClose, puckEnabled, singular }: ContextMenuOverlayProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: x, top: y })

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return

    const rect = menu.getBoundingClientRect()
    const padding = 8
    // Clamp to keep fully visible
    const left = x + rect.width > window.innerWidth - padding ? x - rect.width : x
    const top = Math.min(y, window.innerHeight - rect.height - padding)
    setPosition({ left: Math.max(padding, left), top: Math.max(padding, top) })
  }, [x, y])

  useEffect(() => {
    menuRef.current?.querySelector('button')?.focus()
  }, [])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const items = Array.from(menuRef.current?.querySelectorAll('button') ?? [])
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: items.length - 1 }[e.key]
    if (next !== undefined) items[(next + items.length) % items.length].focus()
    else if (e.key === 'Escape' || e.key === 'Tab') onClose()
    else return
    e.preventDefault()
  }

  const groups = menuGroups(node, puckEnabled, singular).map((group) => group.filter((item) => !!item)).filter((group) => group.length > 0)

  return (
    <>
      {/* Backdrop */}
      <div
        style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault()
          onClose()
        }}
      />

      <div
        ref={menuRef}
        role="menu"
        aria-label={node.name}
        className="page-tree__menu"
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          position: 'fixed',
          left: position.left,
          top: position.top,
          zIndex: 9999,
          minWidth: '180px',
          maxHeight: 'calc(100vh - 16px)',
          overflow: 'auto',
          boxSizing: 'border-box',
          backgroundColor: 'var(--theme-bg)',
          border: '1px solid var(--theme-elevation-150)',
          borderRadius: '6px',
          boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)',
          padding: '4px 0',
        }}
      >
        {groups.map((group, index) => (
          <div key={group[0][0]} role="group" style={index > 0 ? { borderTop: '1px solid var(--theme-elevation-100)', marginTop: '4px', paddingTop: '4px' } : undefined}>
            {group.map(([action, label]) => (
              <button
                key={action}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => onAction(action)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  width: '100%',
                  padding: '8px 12px',
                  border: 'none',
                  cursor: 'pointer',
                  textAlign: 'left',
                  fontSize: '14px',
                  color: action === 'delete' ? 'var(--theme-error-500, #ef4444)' : 'var(--theme-elevation-800)',
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ flexShrink: 0 }}>
                  {icons[action]}
                </svg>
                {label}
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}

export default ContextMenuProvider
