'use client'

import { useState, useEffect, useId, useRef } from 'react'
import type { TreeNode } from '../types.js'
import { Dialog } from './Dialog.js'
import { buttonRowStyle, buttonStyle, fieldStyle, labelStyle } from './buttonStyle.js'

type AvailabilityState = 'idle' | 'checking' | 'available' | 'taken'

type CascadeImpact =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'loaded'; count: number }
  | { state: 'error'; message: string }

interface EditUrlModalProps {
  isOpen: boolean
  node: TreeNode | null
  /** The path of the folders above it. `null` when the site builds its URLs in its own way: then there is no preview. */
  folderPath: string | null
  /** Folder ID of the parent for collision lookups. Null = root. Must be the raw (unprefixed) ID. */
  parentId: string | null
  /** API call helper from PageTreeClient. */
  apiCall: (endpoint: string, options?: RequestInit) => Promise<unknown>
  onSave: (segment: string) => Promise<void>
  onCancel: () => void
}

// Simple slugify for preview
function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w\-]+/g, '')
    .replace(/\-\-+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
}

export function EditUrlModal({
  isOpen,
  node,
  folderPath,
  parentId,
  apiCall,
  onSave,
  onCancel,
}: EditUrlModalProps) {
  const [segment, setSegment] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [availability, setAvailability] = useState<AvailabilityState>('idle')
  const [originalSegment, setOriginalSegment] = useState('')
  const [cascadeImpact, setCascadeImpact] = useState<CascadeImpact>({ state: 'idle' })
  const [confirmInput, setConfirmInput] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const id = useId()

  // Initialize segment when modal opens
  useEffect(() => {
    if (isOpen && node) {
      const currentSegment = node.pathSegment || node.slug?.split('/').pop()
      const initial = currentSegment || ''
      setSegment(initial)
      setOriginalSegment(initial)
      setError(null)
      setSaving(false)
      setAvailability('idle')
      setConfirmInput('')
    }
  }, [isOpen, node])

  // Clear type-to-confirm input whenever the segment changes
  // (forces re-confirmation if the user edits the URL after typing the confirmation)
  useEffect(() => {
    setConfirmInput('')
  }, [segment])

  // Fetch cascade impact for folders. Errors are surfaced as an explicit
  // 'error' state — they MUST NOT degrade silently to 'no children', because
  // a missed count would let the user approve a cascade of unknown size.
  useEffect(() => {
    if (!isOpen || !node || node.type !== 'folder') {
      setCascadeImpact({ state: 'idle' })
      return
    }

    const folderId = node.rawId || node.id.replace(/^folder-/, '')
    let cancelled = false

    setCascadeImpact({ state: 'loading' })

    ;(async () => {
      try {
        const result = (await apiCall(`/page-tree/folder-impact?folderId=${folderId}`)) as {
          childPageCount: number
        }
        if (!cancelled) {
          setCascadeImpact({ state: 'loaded', count: result.childPageCount })
        }
      } catch (err) {
        if (!cancelled) {
          console.error('Folder impact fetch failed:', err)
          setCascadeImpact({
            state: 'error',
            message: err instanceof Error ? err.message : 'Unknown error',
          })
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [isOpen, node, apiCall])

  // Debounced live availability check (300ms)
  //
  // Race-condition guard: we use a closed-over `cancelled` flag rather than
  // comparing segment values inside the callback, because the callback's
  // closure captures `segment` at effect-run time — comparing it to itself
  // is always trivially true and provides no race protection. The cleanup
  // function sets cancelled=true so any in-flight fetch from a stale effect
  // can short-circuit before calling setAvailability.
  useEffect(() => {
    if (!isOpen || !node) return

    const slugifiedSegment = slugify(segment)

    // Empty segment, or unchanged from original — no check needed
    if (!slugifiedSegment || slugifiedSegment === originalSegment) {
      setAvailability('idle')
      return
    }

    setAvailability('checking')

    let cancelled = false
    const timeoutId = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          type: node.type,
          segment: slugifiedSegment,
          excludeId: node.rawId || node.id.replace(/^(folder|page)-/, ''),
        })
        if (parentId) params.set('parentId', parentId)
        if (node.collection) params.set('collection', node.collection)

        const result = (await apiCall(`/page-tree/check-segment?${params.toString()}`)) as {
          available: boolean
        }

        if (!cancelled) {
          setAvailability(result.available ? 'available' : 'taken')
        }
      } catch (err) {
        if (!cancelled) {
          console.error('Availability check failed:', err)
          setAvailability('idle')
        }
      }
    }, 300)

    return () => {
      cancelled = true
      clearTimeout(timeoutId)
    }
  }, [isOpen, node, segment, originalSegment, parentId, apiCall])

  // Focus input when modal opens. The value is only there after the effect above.
  useEffect(() => {
    if (!isOpen) return
    inputRef.current?.focus()
    const timeoutId = setTimeout(() => inputRef.current?.select())
    return () => clearTimeout(timeoutId)
  }, [isOpen])

  if (!isOpen || !node) return null

  const isFolder = node.type === 'folder'
  const slugifiedSegment = slugify(segment)
  const urlWith = (last: string) => `/${[folderPath, last].filter(Boolean).join('/')}`
  // What is saved now. A page can have another URL than its folder and segment give, if it was moved and kept it.
  const currentUrl = isFolder || folderPath === null ? urlWith(originalSegment) : `/${node.slug ?? ''}`
  const unchanged = urlWith(slugifiedSegment) === currentUrl

  // The tree already knows most of the count. The server also counts the pages of other collections.
  const pageCount = cascadeImpact.state === 'loaded' ? cascadeImpact.count : node.pageCount
  const requiresTypeToConfirm = isFolder && pageCount > 0
  // If we're editing a folder but the cascade fetch is in flight or failed,
  // we MUST NOT allow saving — proceeding would let the user approve a
  // cascade of unknown size.
  const isDisabled =
    saving ||
    unchanged ||
    !slugifiedSegment ||
    availability === 'taken' ||
    availability === 'checking' ||
    (isFolder && cascadeImpact.state !== 'loaded') ||
    (requiresTypeToConfirm && confirmInput !== slugifiedSegment)

  const handleSave = async () => {
    if (isDisabled) return
    setSaving(true)
    setError(null)

    try {
      await onSave(slugifiedSegment)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save')
      setSaving(false)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleSave()
  }

  const [note, noteColor] =
    error ? [error, 'var(--theme-error-500, #ef4444)']
    : cascadeImpact.state === 'error' ? [`The pages in this folder could not be counted, so it can't be changed now: ${cascadeImpact.message}`, 'var(--theme-error-500, #ef4444)']
    : availability === 'taken' ? ['Already used in this folder', 'var(--theme-error-500, #ef4444)']
    : availability === 'checking' ? ['Checking...', 'var(--theme-elevation-600)']
    : availability === 'available' ? ['Available', 'var(--theme-elevation-600)']
    : ['', undefined]

  return (
    <Dialog title={`Edit URL of "${node.name}"`} onClose={onCancel}>
      <label htmlFor={`${id}segment`} style={labelStyle}>
        {isFolder ? 'Part of the URL for this folder' : 'Last part of the URL'}
      </label>
      <input
        ref={inputRef}
        id={`${id}segment`}
        type="text"
        value={segment}
        onChange={(e) => setSegment(e.target.value)}
        onBlur={() => setSegment(slugifiedSegment)}
        onKeyDown={handleKeyDown}
        disabled={saving}
        aria-describedby={`${id}note`}
        style={{ ...fieldStyle, ...(error || availability === 'taken' ? { borderColor: 'var(--theme-error-500, #ef4444)' } : {}) }}
      />
      {/* Always takes its line, so that nothing moves while you type */}
      <div id={`${id}note`} role="status" style={{ minHeight: '20px', marginTop: '4px', fontSize: '13px', lineHeight: '20px', color: noteColor }}>
        {note}
      </div>

      {folderPath !== null && (
        <div style={{ marginTop: '4px', fontFamily: 'monospace', fontSize: '13px', overflowWrap: 'anywhere', color: 'var(--theme-elevation-800)' }}>
          {urlWith(slugifiedSegment)}{isFolder && '/...'}
        </div>
      )}

      {requiresTypeToConfirm && (
        <div style={{ marginTop: '16px' }}>
          <p style={{ margin: '0 0 12px', fontSize: '14px', color: 'var(--theme-elevation-800)' }}>
            This changes the URL of {pageCount} page{pageCount === 1 ? '' : 's'}.
          </p>
          <label htmlFor={`${id}confirm`} style={labelStyle}>
            Type &quot;{slugifiedSegment}&quot; to confirm
          </label>
          <input
            id={`${id}confirm`}
            type="text"
            autoComplete="off"
            value={confirmInput}
            onChange={(e) => setConfirmInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={saving || unchanged || !slugifiedSegment}
            style={{ ...fieldStyle, fontFamily: 'monospace', opacity: unchanged ? 0.5 : 1 }}
          />
        </div>
      )}

      <div style={buttonRowStyle}>
        <button type="button" onClick={onCancel} disabled={saving} style={buttonStyle('quiet', saving)}>
          Cancel
        </button>
        <button type="button" onClick={handleSave} disabled={isDisabled} style={buttonStyle('primary', isDisabled)}>
          {saving ? 'Saving...' : 'Save'}
        </button>
      </div>
    </Dialog>
  )
}

export default EditUrlModal
