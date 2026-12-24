'use client'

import { useRef } from 'react'
import type { NodeRendererProps } from 'react-arborist'
import type { TreeNode as TreeNodeType } from '../types.js'
import { useContextMenu } from './ContextMenu.js'
import { editUrlOf, type GetEditUrlFn } from './editUrl.js'
import { isNewNode } from './newNode.js'

interface TreeNodeProps extends NodeRendererProps<TreeNodeType> {
  adminRoute: string
  /** @deprecated No longer called: the menu of the row does this. */
  onAction?: (nodeId: string, action: string) => void
  puckEnabled?: boolean
  getEditUrl?: GetEditUrlFn
}

// Indentation per level (should match Tree indent prop)
const INDENT_PER_LEVEL = 24

function NameInput({ name, onSubmit, onCancel }: { name: string; onSubmit: (name: string) => void; onCancel: () => void }) {
  // Enter and Escape remove the input, which can count as leaving it
  const done = useRef(false)
  const selected = useRef(false)
  const finish = (action: () => void) => {
    if (done.current) return
    done.current = true
    action()
  }
  return (
    <input
      type="text"
      aria-label="Name"
      defaultValue={name}
      autoFocus
      onFocus={(e) => {
        // Not again when people come back from another window
        if (!selected.current) e.currentTarget.select()
        selected.current = true
      }}
      onClick={(e) => e.stopPropagation()}
      style={{
        flex: 1,
        minWidth: 0,
        padding: '2px 6px',
        border: '1px solid var(--theme-elevation-300)',
        borderRadius: '3px',
        fontSize: '14px',
        backgroundColor: 'var(--theme-input-bg)',
        color: 'var(--theme-elevation-800)',
      }}
      onBlur={(e) => {
        // Another window took the focus. The name is not finished, and this input gets it back.
        if (!document.hasFocus()) return
        const { value } = e.currentTarget
        finish(() => onSubmit(value))
      }}
      onKeyDown={(e) => {
        const { value } = e.currentTarget
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) finish(() => onSubmit(value))
        else if (e.key === 'Escape') finish(onCancel)
      }}
    />
  )
}

const icon = (path: React.ReactNode, props: React.SVGProps<SVGSVGElement> = {}) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props} style={{ flexShrink: 0, color: 'var(--theme-elevation-500)', ...props.style }}>
    {path}
  </svg>
)

export function TreeNode({ node, style, dragHandle, adminRoute, puckEnabled = false, getEditUrl }: TreeNodeProps) {
  const { openMenu } = useContextMenu()
  const data = node.data
  const isFolder = data.type === 'folder'
  const isNew = isNewNode(data.id)
  const editUrl = isFolder || isNew ? undefined : editUrlOf(data, { adminRoute, puckEnabled, getEditUrl })

  return (
    <div
      ref={dragHandle}
      className="page-tree__row"
      data-id={data.id}
      data-selected={node.isSelected || undefined}
      data-drop={node.willReceiveDrop || undefined}
      style={{
        ...style,
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        height: '100%',
        paddingRight: '8px',
        paddingLeft: `${node.level * INDENT_PER_LEVEL + 8}px`,
        cursor: isFolder ? 'pointer' : 'default',
        borderRadius: '4px',
        opacity: isNew && !node.isEditing ? 0.6 : 1,
      }}
      onClick={() => node.isInternal && !node.isEditing && node.toggle()}
      onDoubleClick={() => {
        if (editUrl && !node.isEditing) window.location.href = editUrl
      }}
      onContextMenu={(e) => {
        // The browser's own menu can paste into the name
        if (node.isEditing) return
        e.preventDefault()
        e.stopPropagation()
        if (!isNew) openMenu(e, data)
      }}
    >
      <span style={{ display: 'flex', width: '16px', flexShrink: 0 }}>
        {isFolder && icon(<path d="M9 18l6-6-6-6" />, {
          width: 12,
          height: 12,
          style: {
            transform: node.isOpen ? 'rotate(90deg)' : 'none',
            transition: 'transform 0.15s ease',
            opacity: node.children?.length ? 1 : 0.3,
          },
        })}
      </span>
      {isFolder
        ? icon(<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />, { fill: node.isOpen ? 'var(--theme-elevation-200)' : 'none' })
        : icon(<><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" /><polyline points="14 2 14 8 20 8" /></>)}

      {node.isEditing ? (
        <NameInput name={data.name} onSubmit={(name) => void node.submit(name)} onCancel={() => node.reset()} />
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, minWidth: 0, fontSize: '14px' }}>
            {editUrl ? (
              // Not draggable by itself, so that dragging it drags the row
              <a className="page-tree__title" href={editUrl} draggable={false} tabIndex={-1} title={data.name} onClick={(e) => e.stopPropagation()}>
                {data.name}
              </a>
            ) : (
              <span className="page-tree__title" title={data.name}>{data.name}</span>
            )}
            {isFolder && data.pageCount > 0 && (
              <span style={{ fontSize: '12px', color: 'var(--theme-elevation-600)', flexShrink: 0 }}>{data.pageCount}</span>
            )}
            {data.status === 'draft' && (
              <span style={{ flexShrink: 0, padding: '1px 6px', borderRadius: '3px', fontSize: '12px', backgroundColor: 'var(--theme-elevation-150)', color: 'var(--theme-elevation-800)' }}>
                Draft
              </span>
            )}
          </div>

          {!isFolder && data.slug && (
            <span className="page-tree__url" title={`/${data.slug}`}>/{data.slug}</span>
          )}
          {!isNew && (
            <button
              type="button"
              className="page-tree__more"
              tabIndex={-1}
              aria-haspopup="menu"
              aria-label={`Actions for ${data.name}`}
              onClick={(e) => {
                e.stopPropagation()
                openMenu(e, data)
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {icon(<><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>, { style: { color: 'currentColor' } })}
            </button>
          )}
        </>
      )}
    </div>
  )
}

export default TreeNode
