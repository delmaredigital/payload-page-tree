'use client'

import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { useRouter } from 'next/navigation.js'
import { Tree, type TreeApi } from 'react-arborist'
import { Toaster, toast } from 'sonner'
import type { TreeNode as TreeNodeType, ContextMenuAction } from '../types.js'
import { TreeNode } from './TreeNode.js'
import { ContextMenuProvider } from './ContextMenu.js'
import { ConfirmationModal } from './ConfirmationModal.js'
import { SlugHistoryModal } from './SlugHistoryModal.js'
import { FolderSelectModal } from './FolderSelectModal.js'
import { EditUrlModal } from './EditUrlModal.js'

/**
 * Function to generate custom edit URLs for pages
 * @param collection - The collection slug (e.g., 'pages')
 * @param id - The raw document ID
 * @param adminRoute - The admin route prefix (e.g., '/admin')
 * @returns The full URL path to edit the document
 */
export type GetEditUrlFn = (collection: string, id: string, adminRoute: string) => string

interface PageTreeClientProps {
  treeData: TreeNodeType[]
  collections: string[]
  selectedCollection: string
  /** The language the names are shown in. A new name is saved in it. */
  locale?: string
  adminRoute: string
  puckEnabled?: boolean
  /**
   * Custom function to generate edit URLs for pages.
   * Useful for integrating with visual editors like Puck.
   * If not provided, uses default Payload collection URLs.
   */
  getEditUrl?: GetEditUrlFn
}

// Helper to format collection slug as display name
function formatCollectionName(slug: string): string {
  return slug
    .split('-')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

interface PendingMove {
  dragIds: string[]
  parentId: string | null
  index: number
  node: TreeNodeType
  affectedCount: number
}

interface PendingMoveConfirmation {
  /** The original pending move that was confirmed for "Update URLs" */
  pendingMove: PendingMove
  /** The folder's pathSegment, which the user must type to confirm */
  expectedSegment: string
}

interface PendingBulkMoveTypeGate {
  /** The folder currently being type-to-confirmed */
  current: BulkMoveItem
  /** The pre-validated segment the user must type */
  expectedSegment: string
  /** Other folders waiting for type-to-confirm after the current one */
  queue: BulkMoveItem[]
  /** Whether to resume the bulk flow after the gate completes (or is cancelled) */
  resumeBulk: boolean
}

// Returns the folder's pathSegment if non-empty, or null if missing/empty.
// A null result MUST cause the caller to refuse the type-to-confirm flow,
// because an empty expected text trivially satisfies the gate (`'' === ''`)
// and defeats the entire safety mechanism.
function getValidatedSegment(node: TreeNodeType): string | null {
  return node.pathSegment && node.pathSegment.length > 0 ? node.pathSegment : null
}

interface BulkMoveItem {
  dragId: string
  node: TreeNodeType
  parentId: string | null
  index: number
  requiresConfirmation: boolean
  affectedCount: number
}

interface PendingBulkMove {
  items: BulkMoveItem[]
  currentIndex: number
  parentId: string | null
  baseIndex: number
}

interface MoveToState {
  nodes: TreeNodeType[]
  excludeIds: string[]
}

type SortOption = 'default' | 'name-asc' | 'name-desc' | 'slug-asc' | 'slug-desc' | 'status'

interface PendingDelete {
  node: TreeNodeType
  pageCount: number
  folderCount: number
}

interface PendingRegenerate {
  node: TreeNodeType
  /** Pages in the folder and its subfolders, in every collection */
  pageCount: number
}

interface UrlHistoryState {
  node: TreeNodeType
}

interface EditUrlState {
  node: TreeNodeType
  folderPath: string
}

// Helper to extract raw database ID from prefixed tree ID
function getRawId(node: TreeNodeType): string {
  // If rawId is available, use it; otherwise strip the prefix from id
  if (node.rawId) return node.rawId
  // Remove 'folder-' or 'page-' prefix
  return node.id.replace(/^(folder|page)-/, '')
}

// Helper to extract raw ID from a tree ID string (for parent IDs)
function stripIdPrefix(treeId: string | null): string | null {
  if (!treeId) return null
  return treeId.replace(/^(folder|page)-/, '')
}

// react-arborist takes everything with a list of children for a folder, and would let people drop into a page
const getChildren = (node: TreeNodeType) => (node.type === 'folder' ? node.children : null)

// Helper to count nested pages and folders
function countNestedItems(node: TreeNodeType): { pages: number; folders: number } {
  let pages = 0
  let folders = 0

  for (const child of node.children) {
    if (child.type === 'page') {
      pages++
    } else {
      folders++
      const nested = countNestedItems(child)
      pages += nested.pages
      folders += nested.folders
    }
  }

  return { pages, folders }
}

// Helper to get all child folder IDs (prevents moving folder into its own children)
function getAllChildFolderIds(node: TreeNodeType): string[] {
  const ids: string[] = []
  for (const child of node.children) {
    if (child.type === 'folder') {
      ids.push(child.id)
      ids.push(...getAllChildFolderIds(child))
    }
  }
  return ids
}

// Default edit URL generator - uses Puck if enabled, otherwise Payload collection URL
const defaultGetEditUrl = (collection: string, id: string, adminRoute: string, puckEnabled: boolean): string => {
  if (puckEnabled) {
    return `${adminRoute}/puck-editor/${collection}/${id}`
  }
  return `${adminRoute}/collections/${collection}/${id}`
}

// Sort tree data recursively
function sortTreeData(nodes: TreeNodeType[], sortOption: SortOption): TreeNodeType[] {
  if (sortOption === 'default') return nodes

  const compare = (a: TreeNodeType, b: TreeNodeType): number => {
    // Folders always come first
    if (a.type !== b.type) {
      return a.type === 'folder' ? -1 : 1
    }

    switch (sortOption) {
      case 'name-asc':
        return a.name.localeCompare(b.name)
      case 'name-desc':
        return b.name.localeCompare(a.name)
      case 'slug-asc':
        return (a.slug || '').localeCompare(b.slug || '')
      case 'slug-desc':
        return (b.slug || '').localeCompare(a.slug || '')
      case 'status':
        // Published first, then draft
        const statusA = a.status === 'published' ? 0 : 1
        const statusB = b.status === 'published' ? 0 : 1
        return statusA - statusB || a.name.localeCompare(b.name)
      default:
        return 0
    }
  }

  return nodes
    .map(node => ({
      ...node,
      children: sortTreeData(node.children, sortOption),
    }))
    .sort(compare)
}

export function PageTreeClient({ treeData, collections, selectedCollection, adminRoute, puckEnabled = false, getEditUrl, locale }: PageTreeClientProps) {
  // The tree as the server has it, and the moves it has not answered yet. A move that fails only
  // has to leave the list: those made before and after it stay.
  const [saved, setSaved] = useState(treeData)
  const [moves, setMoves] = useState<Move[]>([])
  const data = useMemo(() => moves.reduce(applyMove, saved), [moves, saved])
  const [search, setSearch] = useState('')
  const [sortOption, setSortOption] = useState<SortOption>('default')
  const treeRef = useRef<TreeApi<TreeNodeType>>(null)
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null)
  const [pendingMoveConfirmation, setPendingMoveConfirmation] =
    useState<PendingMoveConfirmation | null>(null)
  const [pendingBulkMove, setPendingBulkMove] = useState<PendingBulkMove | null>(null)
  const [pendingBulkMoveTypeGate, setPendingBulkMoveTypeGate] =
    useState<PendingBulkMoveTypeGate | null>(null)
  const [moveToModal, setMoveToModal] = useState<MoveToState | null>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const [pendingRegenerate, setPendingRegenerate] = useState<PendingRegenerate | null>(null)
  const [urlHistory, setUrlHistory] = useState<UrlHistoryState | null>(null)
  const [editUrlState, setEditUrlState] = useState<EditUrlState | null>(null)

  // Compute sorted data
  const sortedData = useMemo(() => sortTreeData(data, sortOption), [data, sortOption])

  // The last change sent to the server
  const lastChange = useRef<Promise<unknown>>(Promise.resolve())
  // How many changes still wait for their turn. They are lost when the page closes.
  const waiting = useRef(0)
  // How many changes the server has not answered yet
  const unanswered = useRef(0)
  // Whether the server has something the tree does not show, such as new addresses
  const outdated = useRef(false)
  const router = useRouter()
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (waiting.current > 0) event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  // Take the tree the server sends after a refresh. While changes are on their way it can be from before them.
  useEffect(() => {
    if (unanswered.current === 0) setSaved(treeData)
    else outdated.current = true
  }, [treeData])

  // Names are written in the language the admin panel shows
  const inLanguage = locale ? `?locale=${encodeURIComponent(locale)}` : ''

  // API call helper with error handling
  const apiCall = useCallback(async (endpoint: string, options: RequestInit = {}) => {
    const send = () => fetch(`/api${endpoint}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
    })
    const answer = async (request: Promise<Response>) => {
      const response = await request
      const result = await response.json()

      if (!response.ok || result.error) {
        throw new Error(result.error || 'Operation failed')
      }

      return result
    }
    if (!options.method) return answer(send())

    // Changes go out one at a time, in the order they were made. The tree already shows them.
    waiting.current++
    unanswered.current++
    const request = lastChange.current.then(() => {
      waiting.current--
      return send()
    })
    lastChange.current = request.catch(() => {})
    try {
      return await answer(request)
    } finally {
      if (--unanswered.current === 0 && outdated.current) {
        outdated.current = false
        router.refresh()
      }
    }
  }, [router])

  // Execute the actual move operation
  const executeMove = useCallback(
    async (
      dragIds: string[],
      parentId: string | null,
      index: number,
      node: TreeNodeType,
      updateSlugs: boolean = false,
    ) => {
      const move: Move = { id: dragIds[0], parentId, index }
      setMoves((current) => [...current, move])
      if (updateSlugs) outdated.current = true

      // API call - use raw IDs without prefixes
      try {
        await apiCall('/page-tree/move', {
          method: 'POST',
          body: JSON.stringify({
            type: node.type,
            id: getRawId(node),
            ...(node.type === 'page' ? { collection: node.collection } : {}),
            newParentId: stripIdPrefix(parentId),
            ...(parentId ? { newParentType: parentId.startsWith('page-') ? 'page' : 'folder' } : {}),
            newIndex: index,
            updateSlugs,
          }),
        })
        setSaved((current) => applyMove(current, move))
        if (updateSlugs) {
          if (node.type === 'folder') {
            toast.success('URLs updated to match new folder location')
          } else {
            toast.success('URL updated to match new location')
          }
        }
      } catch (error) {
        console.error('Move failed:', error)
        toast.error(error instanceof Error ? error.message : 'Move failed')
      } finally {
        setMoves((current) => current.filter((other) => other !== move))
      }
    },
    [apiCall],
  )

  // Handle drag-and-drop move (supports multi-select)
  const handleMove = useCallback(
    ({
      dragIds,
      parentId,
      index,
    }: {
      dragIds: string[]
      parentId: string | null
      index: number
    }) => {
      if (parentId && findNode(data, parentId)?.type === 'page') return

      // Single item move - use original flow for backward compatibility
      if (dragIds.length === 1) {
        const id = dragIds[0]
        const node = findNode(data, id)
        if (!node) return

        // If moving a folder, show confirmation with affected page count
        if (node.type === 'folder') {
          const { pages } = countNestedItems(node)
          if (pages > 0) {
            setPendingMove({ dragIds, parentId, index, node, affectedCount: pages })
            return
          }
        }

        // If moving a page to a different folder, show confirmation for slug update
        if (node.type === 'page') {
          const currentFolderId = node.folderId
          const newFolderId = parentId

          // Check if the folder is actually changing
          if (currentFolderId !== newFolderId) {
            setPendingMove({ dragIds, parentId, index, node, affectedCount: 1 })
            return
          }
        }

        // For reordering within the same location, execute immediately
        executeMove(dragIds, parentId, index, node)
        return
      }

      // Multi-select move - process all items
      const itemsToMove: BulkMoveItem[] = []

      for (let i = 0; i < dragIds.length; i++) {
        const node = findNode(data, dragIds[i])
        if (!node) continue

        const currentFolderId = node.folderId
        const folderChanging = currentFolderId !== parentId

        let requiresConfirmation = false
        let affectedCount = 0

        if (node.type === 'folder') {
          const { pages } = countNestedItems(node)
          requiresConfirmation = pages > 0 && folderChanging
          affectedCount = pages
        } else if (node.type === 'page') {
          requiresConfirmation = folderChanging
          affectedCount = 1
        }

        itemsToMove.push({
          dragId: dragIds[i],
          node,
          parentId,
          index: index + i,
          requiresConfirmation,
          affectedCount,
        })
      }

      if (itemsToMove.length === 0) return

      // Check if any items need confirmation
      const needsConfirmation = itemsToMove.some(item => item.requiresConfirmation)

      if (!needsConfirmation) {
        // Execute all moves immediately
        for (const item of itemsToMove) {
          executeMove([item.dragId], item.parentId, item.index, item.node, false)
        }
        toast.success(`Moved ${itemsToMove.length} item${itemsToMove.length > 1 ? 's' : ''}`)
        return
      }

      // Start bulk move confirmation flow - find first item needing confirmation
      const firstConfirmIndex = itemsToMove.findIndex(item => item.requiresConfirmation)

      // Execute items before the first confirmation
      for (let i = 0; i < firstConfirmIndex; i++) {
        executeMove([itemsToMove[i].dragId], itemsToMove[i].parentId, itemsToMove[i].index, itemsToMove[i].node, false)
      }

      setPendingBulkMove({
        items: itemsToMove,
        currentIndex: firstConfirmIndex,
        parentId,
        baseIndex: index,
      })
    },
    [data, executeMove],
  )

  // Confirm move operation
  const confirmMove = useCallback(
    (updateSlugs: boolean) => {
      if (!pendingMove) return

      // Folder moves with children + Update URLs require type-to-confirm
      if (
        updateSlugs &&
        pendingMove.node.type === 'folder' &&
        pendingMove.affectedCount > 0
      ) {
        // SAFETY: if pathSegment is missing or empty, the type-to-confirm gate
        // becomes "type empty string to confirm" which any input satisfies —
        // defeating the entire safety mechanism. Refuse to proceed and surface
        // an error instead.
        const expectedSegment = pendingMove.node.pathSegment
        if (!expectedSegment) {
          toast.error(
            `Cannot update URLs: folder "${pendingMove.node.name}" has no URL segment`,
          )
          setPendingMove(null)
          return
        }
        setPendingMoveConfirmation({ pendingMove, expectedSegment })
        setPendingMove(null)
        return
      }

      // Otherwise proceed immediately (page move, or folder with no children, or Keep URLs)
      executeMove(
        pendingMove.dragIds,
        pendingMove.parentId,
        pendingMove.index,
        pendingMove.node,
        updateSlugs,
      )
      setPendingMove(null)
    },
    [pendingMove, executeMove],
  )

  // Cancel move operation
  const cancelMove = useCallback(() => {
    setPendingMove(null)
  }, [])

  // Confirm the type-to-confirm gate for folder move with Update URLs
  const confirmMoveTypeGate = useCallback(() => {
    if (!pendingMoveConfirmation) return
    const { pendingMove: pm } = pendingMoveConfirmation
    executeMove(pm.dragIds, pm.parentId, pm.index, pm.node, true)
    setPendingMoveConfirmation(null)
  }, [pendingMoveConfirmation, executeMove])

  const cancelMoveTypeGate = useCallback(() => {
    setPendingMoveConfirmation(null)
  }, [])

  // Advances the bulk move past `fromIndex`, auto-executing items that don't
  // require confirmation, and stopping at the next item that does (or clearing
  // pendingBulkMove if there are none left). Returns true if the bulk modal
  // should remain open, false if it was cleared.
  const advanceBulkMove = useCallback(
    (bulk: PendingBulkMove, fromIndex: number): boolean => {
      let nextIndex = fromIndex
      while (nextIndex < bulk.items.length) {
        if (bulk.items[nextIndex].requiresConfirmation) break
        const item = bulk.items[nextIndex]
        executeMove([item.dragId], item.parentId, item.index, item.node, false)
        nextIndex++
      }

      if (nextIndex >= bulk.items.length) {
        setPendingBulkMove(null)
        return false
      }
      setPendingBulkMove({ ...bulk, currentIndex: nextIndex })
      return true
    },
    [executeMove],
  )

  // Confirm single item in bulk move
  const confirmBulkMoveItem = useCallback(
    (updateSlugs: boolean) => {
      if (!pendingBulkMove) return

      const currentItem = pendingBulkMove.items[pendingBulkMove.currentIndex]

      // Folder moves with children + Update URLs require type-to-confirm.
      // Pause the bulk flow (the bulk modal will hide via its render guard)
      // and show the gate. The gate's confirm/cancel will resume the bulk
      // flow at the next item.
      if (
        updateSlugs &&
        currentItem.node.type === 'folder' &&
        currentItem.affectedCount > 0
      ) {
        const expectedSegment = getValidatedSegment(currentItem.node)
        if (!expectedSegment) {
          toast.error(
            `Cannot update URLs: folder "${currentItem.node.name}" has no URL segment`,
          )
          // Skip this item entirely — advance bulk to the next
          advanceBulkMove(pendingBulkMove, pendingBulkMove.currentIndex + 1)
          return
        }
        setPendingBulkMoveTypeGate({
          current: currentItem,
          expectedSegment,
          queue: [],
          resumeBulk: true,
        })
        return
      }

      // Existing path: execute and advance
      executeMove(
        [currentItem.dragId],
        currentItem.parentId,
        currentItem.index,
        currentItem.node,
        updateSlugs,
      )
      advanceBulkMove(pendingBulkMove, pendingBulkMove.currentIndex + 1)
    },
    [pendingBulkMove, executeMove, advanceBulkMove],
  )

  // Confirm all remaining items in bulk move
  const confirmBulkMoveAll = useCallback(
    (updateSlugs: boolean) => {
      if (!pendingBulkMove) return

      if (!updateSlugs) {
        // Keep all URLs — execute everything immediately, existing behavior
        const remainingCount = pendingBulkMove.items.length - pendingBulkMove.currentIndex
        for (let i = pendingBulkMove.currentIndex; i < pendingBulkMove.items.length; i++) {
          const item = pendingBulkMove.items[i]
          executeMove([item.dragId], item.parentId, item.index, item.node, false)
        }
        setPendingBulkMove(null)
        toast.success(`Moved ${remainingCount} item${remainingCount > 1 ? 's' : ''}`)
        return
      }

      // Update URLs path: walk remaining items, executing non-folder ones
      // immediately, collecting folder-with-children ones into a type-to-confirm
      // queue. The "Update All" path commits to ALL remaining items atomically,
      // so resumeBulk is false — once the queue is exhausted, we're done.
      const itemsToGate: BulkMoveItem[] = []
      for (let i = pendingBulkMove.currentIndex; i < pendingBulkMove.items.length; i++) {
        const item = pendingBulkMove.items[i]
        const isGatedFolder =
          item.requiresConfirmation &&
          item.node.type === 'folder' &&
          item.affectedCount > 0

        if (isGatedFolder) {
          const seg = getValidatedSegment(item.node)
          if (!seg) {
            toast.error(
              `Cannot update URLs: folder "${item.node.name}" has no URL segment — skipping`,
            )
            continue
          }
          itemsToGate.push(item)
        } else {
          const shouldUpdate = item.requiresConfirmation ? true : false
          executeMove([item.dragId], item.parentId, item.index, item.node, shouldUpdate)
        }
      }

      setPendingBulkMove(null)

      if (itemsToGate.length === 0) return

      const [first, ...rest] = itemsToGate
      setPendingBulkMoveTypeGate({
        current: first,
        expectedSegment: getValidatedSegment(first.node)!, // pre-validated above
        queue: rest,
        resumeBulk: false,
      })
    },
    [pendingBulkMove, executeMove],
  )

  // Confirm the current item in the bulk type-gate
  const confirmBulkMoveTypeGate = useCallback(() => {
    if (!pendingBulkMoveTypeGate) return

    const { current, queue, resumeBulk } = pendingBulkMoveTypeGate

    // Execute the current gated move
    executeMove([current.dragId], current.parentId, current.index, current.node, true)

    // Pop next from gate queue
    if (queue.length > 0) {
      const [next, ...rest] = queue
      const seg = getValidatedSegment(next.node)
      if (!seg) {
        // Should be unreachable since we pre-validated, but defensive
        toast.error(`Cannot update URLs: folder "${next.node.name}" has no URL segment`)
        setPendingBulkMoveTypeGate(null)
        if (resumeBulk && pendingBulkMove) {
          advanceBulkMove(pendingBulkMove, pendingBulkMove.currentIndex + 1)
        }
        return
      }
      setPendingBulkMoveTypeGate({
        current: next,
        expectedSegment: seg,
        queue: rest,
        resumeBulk,
      })
      return
    }

    // Queue exhausted
    setPendingBulkMoveTypeGate(null)
    if (resumeBulk && pendingBulkMove) {
      advanceBulkMove(pendingBulkMove, pendingBulkMove.currentIndex + 1)
    }
  }, [pendingBulkMoveTypeGate, pendingBulkMove, executeMove, advanceBulkMove])

  // Cancel the bulk type-gate. Already-executed moves are NOT undone.
  // If we were resuming the bulk flow, advance past this item (treat cancel
  // as "skip this folder, leave its URLs alone").
  const cancelBulkMoveTypeGate = useCallback(() => {
    if (!pendingBulkMoveTypeGate) return
    const { resumeBulk } = pendingBulkMoveTypeGate
    setPendingBulkMoveTypeGate(null)
    if (resumeBulk && pendingBulkMove) {
      advanceBulkMove(pendingBulkMove, pendingBulkMove.currentIndex + 1)
    }
  }, [pendingBulkMoveTypeGate, pendingBulkMove, advanceBulkMove])

  // Cancel bulk move operation
  const cancelBulkMove = useCallback(() => {
    setPendingBulkMove(null)
  }, [])

  // Execute a rename — display field only, never touches the slug
  const executeRename = useCallback(
    async (node: TreeNodeType, newName: string) => {
      // Optimistic update
      setSaved((current) => updateNodeInTree(current, node.id, { name: newName }))

      try {
        await apiCall(`/page-tree/rename${inLanguage}`, {
          method: 'POST',
          body: JSON.stringify({
            type: node.type,
            id: getRawId(node),
            name: newName,
            collection: node.collection,
          }),
        })
        toast.success(`Renamed to "${newName}"`)
      } catch (error) {
        console.error('Rename failed:', error)
        setSaved((current) => updateNodeInTree(current, node.id, { name: node.name }))
        const message = error instanceof Error ? error.message : 'Rename failed'
        toast.error(message)
      }
    },
    [apiCall, inLanguage],
  )

  // Handle rename — display field only, no slug impact
  const handleRename = useCallback(
    async ({ id, name }: { id: string; name: string }) => {
      const node = findNode(data, id)
      if (!node) return
      executeRename(node, name)
    },
    [data, executeRename],
  )

  // Handle context menu actions
  const handleContextAction = useCallback(
    async (node: TreeNodeType, action: ContextMenuAction) => {
      const rawId = getRawId(node)

      switch (action) {
        case 'edit':
          if (node.collection) {
            const editUrl = getEditUrl
              ? getEditUrl(node.collection, rawId, adminRoute)
              : defaultGetEditUrl(node.collection, rawId, adminRoute, puckEnabled)
            window.location.href = editUrl
          }
          break

        case 'editInNewTab':
          if (node.collection) {
            const editUrl = getEditUrl
              ? getEditUrl(node.collection, rawId, adminRoute)
              : defaultGetEditUrl(node.collection, rawId, adminRoute, puckEnabled)
            window.open(editUrl, '_blank')
          }
          break

        case 'editInPayload':
          // Always open in Payload collection editor (for field-level editing)
          if (node.collection) {
            window.location.href = `${adminRoute}/collections/${node.collection}/${rawId}`
          }
          break

        case 'viewOnSite':
          if (node.slug) {
            window.open(`/${node.slug}`, '_blank')
          }
          break

        case 'copySlug':
          if (node.slug) {
            navigator.clipboard.writeText(`/${node.slug}`)
          }
          break

        case 'rename':
          treeRef.current?.edit(node.id)
          break

        case 'delete':
          // Show styled confirmation modal
          if (node.type === 'folder') {
            const { pages, folders } = countNestedItems(node)
            setPendingDelete({ node, pageCount: pages, folderCount: folders })
          } else {
            setPendingDelete({ node, pageCount: 0, folderCount: 0 })
          }
          break

        case 'duplicate':
          if (node.type === 'page' && node.collection) {
            try {
              const result = await apiCall(
                `/page-tree/duplicate?id=${rawId}&collection=${node.collection}`,
                { method: 'POST' },
              )
              if (result.success) {
                toast.success('Page duplicated')
                window.location.reload()
              }
            } catch (error) {
              console.error('Duplicate failed:', error)
              const message = error instanceof Error ? error.message : 'Duplicate failed'
              toast.error(message)
            }
          }
          break

        case 'newPage':
          try {
            // Handle 'root' as null (create at root level)
            const pageParentId = node.id === 'root'
              ? null
              : node.type === 'folder' ? rawId : stripIdPrefix(node.folderId ?? null)
            const result = (await apiCall(`/page-tree/create${inLanguage}`, {
              method: 'POST',
              body: JSON.stringify({
                type: 'page',
                name: 'New Page',
                parentId: pageParentId,
                collection: selectedCollection,
              }),
            })) as {
              success: boolean
              type?: 'page' | 'folder'
              title?: string
              pageSegment?: string
              collisionResolved?: boolean
            }
            if (result.success) {
              if (result.collisionResolved && result.pageSegment) {
                toast.success(
                  `Created "${result.title ?? 'New Page'}" with URL segment "${result.pageSegment}" (the original was already in use)`,
                )
              } else {
                toast.success(`Created "${result.title ?? 'New Page'}"`)
              }
              window.location.reload()
            }
          } catch (error) {
            console.error('Create page failed:', error)
            const message = error instanceof Error ? error.message : 'Create failed'
            toast.error(message)
          }
          break

        case 'newFolder':
          try {
            // Handle 'root' as null (create at root level)
            const folderParentId = node.id === 'root'
              ? null
              : node.type === 'folder' ? rawId : stripIdPrefix(node.folderId ?? null)
            const result = (await apiCall(`/page-tree/create${inLanguage}`, {
              method: 'POST',
              body: JSON.stringify({
                type: 'folder',
                name: 'New Folder',
                parentId: folderParentId,
              }),
            })) as {
              success: boolean
              type?: 'page' | 'folder'
              name?: string
              pathSegment?: string
              collisionResolved?: boolean
            }
            if (result.success) {
              if (result.collisionResolved && result.pathSegment) {
                toast.success(
                  `Created folder "${result.name ?? 'New Folder'}" with URL segment "${result.pathSegment}" (the original was already in use)`,
                )
              } else {
                toast.success(`Created folder "${result.name ?? 'New Folder'}"`)
              }
              window.location.reload()
            }
          } catch (error) {
            console.error('Create folder failed:', error)
            const message = error instanceof Error ? error.message : 'Create failed'
            toast.error(message)
          }
          break

        case 'publish':
        case 'unpublish':
          if (node.type === 'page' && node.collection) {
            try {
              await apiCall('/page-tree/status', {
                method: 'POST',
                body: JSON.stringify({
                  id: rawId,
                  collection: node.collection,
                  status: action === 'publish' ? 'published' : 'draft',
                }),
              })
              setSaved((current) => updateNodeInTree(current, node.id, {
                status: action === 'publish' ? 'published' : 'draft',
              }))
              toast.success(action === 'publish' ? 'Page published' : 'Page unpublished')
            } catch (error) {
              console.error('Status update failed:', error)
              const message = error instanceof Error ? error.message : 'Status update failed'
              toast.error(message)
            }
          }
          break

        case 'expandAll':
          treeRef.current?.openAll()
          break

        case 'collapseAll':
          treeRef.current?.closeAll()
          break

        case 'regenerateSlugs':
          if (node.type === 'folder') {
            try {
              const { childPageCount } = await apiCall(`/page-tree/folder-impact?folderId=${rawId}`)
              if (childPageCount === 0) toast.info(`There are no pages in "${node.name}"`)
              else setPendingRegenerate({ node, pageCount: childPageCount })
            } catch (error) {
              console.error('Folder impact failed:', error)
              toast.error(error instanceof Error ? error.message : 'Regenerate URLs failed')
            }
          }
          break

        case 'urlHistory':
          if (node.type === 'page' && node.slugHistory && node.slugHistory.length > 0) {
            setUrlHistory({ node })
          }
          break

        case 'moveTo': {
          // Get all selected nodes from react-arborist (or just the right-clicked node)
          const selectedIds = treeRef.current?.selectedIds || new Set([node.id])
          const selectedNodes = Array.from(selectedIds)
            .map(id => findNode(data, id))
            .filter((n): n is TreeNodeType => n !== null)

          // If clicked node is not in selection, use just the clicked node
          const nodesToMove = selectedIds.has(node.id) ? selectedNodes : [node]

          // Calculate excluded folder IDs (can't move folder into itself or children)
          const excludeIds: string[] = []
          nodesToMove.forEach(n => {
            if (n.type === 'folder') {
              excludeIds.push(n.id)
              excludeIds.push(...getAllChildFolderIds(n))
            }
          })

          setMoveToModal({ nodes: nodesToMove, excludeIds })
          break
        }

        case 'editUrl': {
          // The path above it, for the preview. A page has it in its slug.
          let folderPath = ''
          if (node.type === 'page' && node.slug) {
            const slugParts = node.slug.split('/')
            if (slugParts.length > 1) {
              folderPath = slugParts.slice(0, -1).join('/')
            }
          } else if (node.type === 'folder' && node.folderId) {
            folderPath = getFolderPath(data, node.folderId)
          }
          setEditUrlState({ node, folderPath })
          break
        }
      }
    },
    [data, adminRoute, collections, selectedCollection, apiCall, puckEnabled, getEditUrl, inLanguage],
  )

  // Execute the actual delete operation
  const executeDelete = useCallback(
    async (node: TreeNodeType) => {
      const rawId = getRawId(node)
      try {
        const params = new URLSearchParams({ type: node.type, id: rawId, deleteChildren: 'true' })
        if (node.type === 'page') {
          if (!node.collection) throw new Error('Collection is required to delete a page')
          params.set('collection', node.collection)
        }
        await apiCall(
          `/page-tree/delete?${params}`,
          { method: 'DELETE' },
        )
        // Remove node and recalculate page counts
        setSaved((current) => recalculatePageCounts(removeNodeFromTree(current, node.id)))
        toast.success(`${node.type === 'folder' ? 'Folder' : 'Page'} deleted`)
      } catch (error) {
        console.error('Delete failed:', error)
        const message = error instanceof Error ? error.message : 'Delete failed'
        toast.error(message)
      }
    },
    [apiCall],
  )

  // Confirm delete operation
  const confirmDelete = useCallback(() => {
    if (pendingDelete) {
      executeDelete(pendingDelete.node)
      setPendingDelete(null)
    }
  }, [pendingDelete, executeDelete])

  // Cancel delete operation
  const cancelDelete = useCallback(() => {
    setPendingDelete(null)
  }, [])

  // Rebuild the addresses in a folder, once it is confirmed
  const confirmRegenerate = useCallback(async () => {
    if (!pendingRegenerate) return
    setPendingRegenerate(null)
    try {
      const result = await apiCall(
        `/page-tree/regenerate-slugs?folderId=${getRawId(pendingRegenerate.node)}`,
        { method: 'POST' },
      )
      toast.success(`Updated ${result.count} page URLs`)
      // Refresh to show updated slugs
      window.location.reload()
    } catch (error) {
      console.error('Regenerate slugs failed:', error)
      toast.error(error instanceof Error ? error.message : 'Regenerate slugs failed')
    }
  }, [pendingRegenerate, apiCall])

  const cancelRegenerate = useCallback(() => {
    setPendingRegenerate(null)
  }, [])

  // Handle URL history restore
  const handleRestoreSlug = useCallback(
    async (slug: string) => {
      if (!urlHistory) return

      const node = urlHistory.node
      const rawId = getRawId(node)

      try {
        const result = await apiCall('/page-tree/restore-slug', {
          method: 'POST',
          body: JSON.stringify({
            id: rawId,
            collection: node.collection,
            slug,
          }),
        })

        if (result.success) {
          toast.success(`URL restored to /${slug}`)
          setUrlHistory(null)
          // Refresh to show updated slug
          window.location.reload()
        }
      } catch (error) {
        console.error('Restore slug failed:', error)
        const message = error instanceof Error ? error.message : 'Failed to restore URL'
        toast.error(message)
      }
    },
    [urlHistory, apiCall],
  )

  // Close URL history modal
  const closeUrlHistory = useCallback(() => {
    setUrlHistory(null)
  }, [])

  // Handle edit URL save
  const handleEditUrlSave = useCallback(
    async (segment: string) => {
      if (!editUrlState) return

      const node = editUrlState.node
      const rawId = getRawId(node)
      const type = node.type

      try {
        await apiCall('/page-tree/edit-url', {
          method: 'POST',
          body: JSON.stringify({
            type,
            id: rawId,
            segment,
            collection: node.collection,
          }),
        })

        toast.success('URL updated')
        setEditUrlState(null)
        // Refresh to show updated slug
        window.location.reload()
      } catch (error) {
        console.error('Edit URL failed:', error)
        const message = error instanceof Error ? error.message : 'Failed to update URL'
        throw new Error(message)
      }
    },
    [editUrlState, apiCall],
  )

  // Close edit URL modal
  const closeEditUrl = useCallback(() => {
    setEditUrlState(null)
  }, [])

  // Handle folder selection from Move To modal
  const handleMoveToSelect = useCallback(
    (destinationFolderId: string | null) => {
      if (!moveToModal) return

      // Build move items (same structure as drag-drop)
      const itemsToMove: BulkMoveItem[] = moveToModal.nodes.map((node, i) => {
        const currentFolderId = node.folderId ?? null
        const folderChanging = currentFolderId !== destinationFolderId

        let requiresConfirmation = false
        let affectedCount = 0

        if (node.type === 'folder') {
          const { pages } = countNestedItems(node)
          requiresConfirmation = pages > 0 && folderChanging
          affectedCount = pages
        } else if (node.type === 'page') {
          requiresConfirmation = folderChanging
          affectedCount = 1
        }

        return {
          dragId: node.id,
          node,
          parentId: destinationFolderId,
          index: i,
          requiresConfirmation,
          affectedCount,
        }
      })

      // Close folder selection modal
      setMoveToModal(null)

      // Check if any items need confirmation
      const needsConfirmation = itemsToMove.some(item => item.requiresConfirmation)

      if (!needsConfirmation) {
        // Execute all moves immediately
        for (const item of itemsToMove) {
          executeMove([item.dragId], item.parentId, item.index, item.node, false)
        }
        toast.success(`Moved ${itemsToMove.length} item${itemsToMove.length > 1 ? 's' : ''}`)
        return
      }

      // Start confirmation flow
      if (itemsToMove.length === 1) {
        // Single item - use regular move confirmation
        const item = itemsToMove[0]
        setPendingMove({
          dragIds: [item.dragId],
          parentId: item.parentId,
          index: item.index,
          node: item.node,
          affectedCount: item.affectedCount,
        })
      } else {
        // Multiple items - use bulk move confirmation
        const firstConfirmIndex = itemsToMove.findIndex(item => item.requiresConfirmation)

        // Execute items before the first confirmation
        for (let i = 0; i < firstConfirmIndex; i++) {
          executeMove([itemsToMove[i].dragId], itemsToMove[i].parentId, itemsToMove[i].index, itemsToMove[i].node, false)
        }

        setPendingBulkMove({
          items: itemsToMove,
          currentIndex: firstConfirmIndex,
          parentId: destinationFolderId,
          baseIndex: 0,
        })
      }
    },
    [moveToModal, executeMove],
  )

  // Cancel Move To modal
  const cancelMoveToModal = useCallback(() => {
    setMoveToModal(null)
  }, [])

  // Handle node action from TreeNode component
  const handleNodeAction = useCallback(
    (nodeId: string, action: string) => {
      const node = findNode(data, nodeId)
      if (node) {
        handleContextAction(node, action as ContextMenuAction)
      }
    },
    [data, handleContextAction],
  )

  return (
    <ContextMenuProvider adminRoute={adminRoute} onAction={handleContextAction} puckEnabled={puckEnabled}>
      {/* Toast notifications */}
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            background: 'var(--theme-bg)',
            color: 'var(--theme-elevation-800)',
            border: '1px solid var(--theme-elevation-150)',
          },
        }}
      />

      <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        {/* Move Confirmation Modal (single item) */}
        <ConfirmationModal
          isOpen={pendingMove !== null}
          title={pendingMove?.node.type === 'folder' ? 'Move Folder' : 'Move Page'}
          message={
            pendingMove?.node.type === 'folder'
              ? `Moving "${pendingMove?.node.name}" - what should happen to page URLs?`
              : `Moving "${pendingMove?.node.name}" to a different folder - what should happen to the URL?`
          }
          details={
            pendingMove?.node.type === 'folder'
              ? `${pendingMove?.affectedCount} page${pendingMove?.affectedCount === 1 ? '' : 's'} in this folder.`
              : `Current URL: /${pendingMove?.node.slug || ''}`
          }
          onCancel={cancelMove}
          actions={[
            {
              label: 'Keep existing URL',
              onClick: () => confirmMove(false),
              variant: 'secondary',
            },
            {
              label: 'Update URL',
              onClick: () => confirmMove(true),
              variant: 'primary',
            },
          ]}
        />

        {/* Move Type-to-Confirm Modal (folder + Update URLs path) */}
        <ConfirmationModal
          isOpen={pendingMoveConfirmation !== null}
          title="Confirm URL Update"
          message={
            pendingMoveConfirmation
              ? `This will update URLs for ${pendingMoveConfirmation.pendingMove.affectedCount} child page${pendingMoveConfirmation.pendingMove.affectedCount === 1 ? '' : 's'}.`
              : ''
          }
          details={
            pendingMoveConfirmation
              ? `The folder's URL segment is: ${pendingMoveConfirmation.expectedSegment}`
              : undefined
          }
          onCancel={cancelMoveTypeGate}
          typeToConfirm={
            pendingMoveConfirmation
              ? {
                  expectedText: pendingMoveConfirmation.expectedSegment,
                  label: `Type "${pendingMoveConfirmation.expectedSegment}" to confirm:`,
                  placeholder: pendingMoveConfirmation.expectedSegment,
                }
              : undefined
          }
          actions={[
            {
              label: 'Confirm and Update URLs',
              onClick: confirmMoveTypeGate,
              variant: 'primary',
            },
          ]}
        />

        {/* Bulk Move Confirmation Modal — hides when the type-gate is active */}
        {pendingBulkMove && pendingBulkMoveTypeGate === null && (() => {
          const currentItem = pendingBulkMove.items[pendingBulkMove.currentIndex]
          const confirmCount = pendingBulkMove.items.filter(i => i.requiresConfirmation).length
          const currentConfirmNumber = pendingBulkMove.items.slice(0, pendingBulkMove.currentIndex + 1).filter(i => i.requiresConfirmation).length
          const remainingCount = confirmCount - currentConfirmNumber + 1

          return (
            <ConfirmationModal
              isOpen={true}
              title={`Move ${pendingBulkMove.items.length} Items`}
              message={`Moving "${currentItem.node.name}" (${currentConfirmNumber} of ${confirmCount} requiring confirmation)`}
              details={
                currentItem.node.type === 'folder'
                  ? `Contains ${currentItem.affectedCount} page${currentItem.affectedCount === 1 ? '' : 's'}.`
                  : `Current URL: /${currentItem.node.slug || ''}`
              }
              onCancel={cancelBulkMove}
              actions={[
                {
                  label: 'Keep existing URL',
                  onClick: () => confirmBulkMoveItem(false),
                  variant: 'secondary',
                },
                {
                  label: 'Update URL',
                  onClick: () => confirmBulkMoveItem(true),
                  variant: 'primary',
                },
                ...(remainingCount > 1 ? [
                  {
                    label: `Keep All URLs (${remainingCount})`,
                    onClick: () => confirmBulkMoveAll(false),
                    variant: 'secondary' as const,
                  },
                  {
                    label: `Update All URLs (${remainingCount})`,
                    onClick: () => confirmBulkMoveAll(true),
                    variant: 'primary' as const,
                  },
                ] : []),
              ]}
            />
          )
        })()}

        {/* Bulk Move Type-to-Confirm Modal */}
        {pendingBulkMoveTypeGate && (
          <ConfirmationModal
            isOpen={true}
            title={
              pendingBulkMoveTypeGate.queue.length > 0
                ? `Confirm URL Update (1 of ${pendingBulkMoveTypeGate.queue.length + 1})`
                : 'Confirm URL Update'
            }
            message={`Updating "${pendingBulkMoveTypeGate.current.node.name}" will rewrite URLs for ${pendingBulkMoveTypeGate.current.affectedCount} child page${pendingBulkMoveTypeGate.current.affectedCount === 1 ? '' : 's'}.`}
            details={
              pendingBulkMoveTypeGate.queue.length > 0
                ? `The folder's URL segment is: ${pendingBulkMoveTypeGate.expectedSegment}\n\n${pendingBulkMoveTypeGate.queue.length} more folder${pendingBulkMoveTypeGate.queue.length === 1 ? '' : 's'} will require confirmation after this.`
                : `The folder's URL segment is: ${pendingBulkMoveTypeGate.expectedSegment}`
            }
            onCancel={cancelBulkMoveTypeGate}
            typeToConfirm={{
              expectedText: pendingBulkMoveTypeGate.expectedSegment,
              label: `Type "${pendingBulkMoveTypeGate.expectedSegment}" to confirm:`,
              placeholder: pendingBulkMoveTypeGate.expectedSegment,
            }}
            actions={[
              {
                label: 'Confirm and Update URLs',
                onClick: confirmBulkMoveTypeGate,
                variant: 'primary',
              },
            ]}
          />
        )}

{/* Delete Confirmation Modal */}
        <ConfirmationModal
          isOpen={pendingDelete !== null}
          title={pendingDelete?.node.type === 'folder' ? 'Delete Folder' : 'Delete Page'}
          message={
            pendingDelete?.node.type === 'folder'
              ? `Are you sure you want to delete "${pendingDelete?.node.name}" and all its contents?`
              : `Are you sure you want to delete "${pendingDelete?.node.name}"?`
          }
          details={
            pendingDelete?.node.type === 'folder' && (pendingDelete.pageCount > 0 || pendingDelete.folderCount > 0)
              ? `${pendingDelete.pageCount} page${pendingDelete.pageCount === 1 ? '' : 's'} and ${pendingDelete.folderCount} folder${pendingDelete.folderCount === 1 ? '' : 's'} will be permanently deleted.`
              : 'This action cannot be undone.'
          }
          confirmLabel={pendingDelete?.node.type === 'folder' ? 'Delete All' : 'Delete'}
          danger
          onConfirm={confirmDelete}
          onCancel={cancelDelete}
        />

        {/* Regenerate Confirmation Modal */}
        <ConfirmationModal
          isOpen={pendingRegenerate !== null}
          title="Regenerate URLs"
          message={`Build the URLs of everything in "${pendingRegenerate?.node.name}" again from its folders?`}
          details={`This can change the URL of ${pendingRegenerate?.pageCount} page${pendingRegenerate?.pageCount === 1 ? '' : 's'}, including those you kept when you moved them.`}
          confirmLabel="Regenerate"
          onConfirm={confirmRegenerate}
          onCancel={cancelRegenerate}
        />

        {/* URL History Modal */}
        <SlugHistoryModal
          isOpen={urlHistory !== null}
          pageName={urlHistory?.node.name || ''}
          currentSlug={urlHistory?.node.slug || ''}
          history={urlHistory?.node.slugHistory || []}
          onRestore={handleRestoreSlug}
          onClose={closeUrlHistory}
        />

        {/* Move To Modal */}
        <FolderSelectModal
          isOpen={moveToModal !== null}
          title={moveToModal ? `Move ${moveToModal.nodes.length} item${moveToModal.nodes.length > 1 ? 's' : ''}` : ''}
          treeData={data}
          currentFolderIds={moveToModal?.nodes.map(n => n.folderId ?? null) || []}
          excludeIds={moveToModal?.excludeIds || []}
          onSelect={handleMoveToSelect}
          onCancel={cancelMoveToModal}
        />

        {/* Edit URL Modal */}
        <EditUrlModal
          isOpen={editUrlState !== null}
          node={editUrlState?.node ?? null}
          folderPath={editUrlState?.folderPath ?? ''}
          parentId={stripIdPrefix(editUrlState?.node?.folderId ?? null)}
          apiCall={apiCall}
          onSave={handleEditUrlSave}
          onCancel={closeEditUrl}
        />

        {/* Header with search and actions */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap', // Two or more rows on a phone
            gap: '12px',
            marginBottom: '16px',
            padding: '0 4px',
          }}
        >
          {/* Collection selector */}
          {collections.length > 1 && (
            <select
              value={selectedCollection}
              onChange={(e) => {
                // Navigate to same view with different collection param
                const url = new URL(window.location.href)
                url.searchParams.set('collection', e.target.value)
                window.location.href = url.toString()
              }}
              style={{
                padding: '8px 12px',
                border: '1px solid var(--theme-elevation-150)',
                borderRadius: '4px',
                fontSize: '14px',
                backgroundColor: 'var(--theme-input-bg)',
                color: 'var(--theme-elevation-800)',
                outline: 'none',
                cursor: 'pointer',
                minWidth: '140px',
              }}
            >
              {collections.map((col) => (
                <option key={col} value={col}>
                  {formatCollectionName(col)}
                </option>
              ))}
            </select>
          )}

          {/* Search input */}
          <div style={{ position: 'relative', flex: '1 1 200px' }}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--theme-elevation-400)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{
                position: 'absolute',
                left: '12px',
                top: '50%',
                transform: 'translateY(-50%)',
              }}
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              type="text"
              placeholder="Search pages and folders..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{
                width: '100%',
                padding: '8px 12px 8px 40px',
                border: '1px solid var(--theme-elevation-150)',
                borderRadius: '4px',
                fontSize: '14px',
                backgroundColor: 'var(--theme-input-bg)',
                color: 'var(--theme-elevation-800)',
                outline: 'none',
              }}
            />
          </div>

          {/* Sort dropdown */}
          <select
            value={sortOption}
            onChange={(e) => setSortOption(e.target.value as SortOption)}
            style={{
              padding: '8px 12px',
              border: '1px solid var(--theme-elevation-150)',
              borderRadius: '4px',
              fontSize: '14px',
              backgroundColor: 'var(--theme-input-bg)',
              color: 'var(--theme-elevation-800)',
              outline: 'none',
              cursor: 'pointer',
            }}
          >
            <option value="default">Sort: Default</option>
            <option value="name-asc">Sort: Name A-Z</option>
            <option value="name-desc">Sort: Name Z-A</option>
            <option value="slug-asc">Sort: Slug A-Z</option>
            <option value="slug-desc">Sort: Slug Z-A</option>
            <option value="status">Sort: Status</option>
          </select>

          {/* Expand/Collapse buttons */}
          <button
            onClick={() => treeRef.current?.openAll()}
            style={{
              padding: '8px 12px',
              border: '1px solid var(--theme-elevation-150)',
              borderRadius: '4px',
              backgroundColor: 'transparent',
              cursor: 'pointer',
              fontSize: '13px',
              color: 'var(--theme-elevation-600)',
            }}
          >
            Expand All
          </button>
          <button
            onClick={() => treeRef.current?.closeAll()}
            style={{
              padding: '8px 12px',
              border: '1px solid var(--theme-elevation-150)',
              borderRadius: '4px',
              backgroundColor: 'transparent',
              cursor: 'pointer',
              fontSize: '13px',
              color: 'var(--theme-elevation-600)',
            }}
          >
            Collapse All
          </button>

          {/* New buttons */}
          <button
            onClick={() =>
              handleContextAction(
                { id: 'root', type: 'folder', name: '', children: [], pageCount: 0, sortOrder: 0 },
                'newFolder',
              )
            }
            style={{
              padding: '8px 12px',
              border: '1px solid var(--theme-elevation-150)',
              borderRadius: '4px',
              backgroundColor: 'var(--theme-elevation-50)',
              cursor: 'pointer',
              fontSize: '13px',
              color: 'var(--theme-elevation-700)',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              <line x1="12" y1="11" x2="12" y2="17" />
              <line x1="9" y1="14" x2="15" y2="14" />
            </svg>
            New Folder
          </button>
          <button
            onClick={() =>
              handleContextAction(
                { id: 'root', type: 'folder', name: '', children: [], pageCount: 0, sortOrder: 0 },
                'newPage',
              )
            }
            style={{
              padding: '8px 12px',
              border: 'none',
              borderRadius: '4px',
              backgroundColor: 'var(--theme-success-500, #22c55e)',
              cursor: 'pointer',
              fontSize: '13px',
              color: 'white',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="12" y1="18" x2="12" y2="12" />
              <line x1="9" y1="15" x2="15" y2="15" />
            </svg>
            New Page
          </button>
        </div>

        {/* Tree content */}
        <div
          style={{
            flex: 1,
            border: '1px solid var(--theme-elevation-100)',
            borderRadius: '8px',
            backgroundColor: 'var(--theme-bg)',
            overflow: 'hidden',
          }}
        >
          {data.length === 0 ? (
            <div
              style={{
                padding: '40px',
                textAlign: 'center',
                color: 'var(--theme-elevation-500)',
              }}
            >
              No pages or folders yet. Create one to get started.
            </div>
          ) : (
            <Tree
              ref={treeRef}
              data={sortedData}
              childrenAccessor={getChildren}
              onMove={handleMove}
              onRename={handleRename}
              searchTerm={search}
              searchMatch={(node, term) =>
                node.data.name.toLowerCase().includes(term.toLowerCase()) ||
                (node.data.slug?.toLowerCase().includes(term.toLowerCase()) ?? false)
              }
              width="100%"
              height={600}
              rowHeight={36}
              indent={24}
              openByDefault={false}
              disableDrag={sortOption !== 'default'}
              disableDrop={sortOption !== 'default'}
            >
              {(props) => (
                <TreeNode {...props} adminRoute={adminRoute} onAction={handleNodeAction} puckEnabled={puckEnabled} />
              )}
            </Tree>
          )}
        </div>

        {/* Keyboard shortcuts hint */}
        <div
          style={{
            marginTop: '12px',
            padding: '8px 12px',
            fontSize: '12px',
            color: 'var(--theme-elevation-400)',
            display: 'flex',
            gap: '16px',
            flexWrap: 'wrap',
          }}
        >
          <span>
            <kbd style={kbdStyle}>Enter</kbd> Edit
          </span>
          <span>
            <kbd style={kbdStyle}>F2</kbd> Rename
          </span>
          <span>
            <kbd style={kbdStyle}>Delete</kbd> Delete
          </span>
          <span>
            <kbd style={kbdStyle}>Space</kbd> Toggle
          </span>
          <span>
            <kbd style={kbdStyle}>Arrows</kbd> Navigate
          </span>
          <span>Right-click for more options</span>
        </div>
      </div>
    </ContextMenuProvider>
  )
}

const kbdStyle: React.CSSProperties = {
  display: 'inline-block',
  padding: '2px 6px',
  backgroundColor: 'var(--theme-elevation-100)',
  borderRadius: '3px',
  fontSize: '11px',
  fontFamily: 'monospace',
}

// Helper functions for tree manipulation

function findNode(nodes: TreeNodeType[], id: string): TreeNodeType | null {
  for (const node of nodes) {
    if (node.id === id) return node
    const found = findNode(node.children, id)
    if (found) return found
  }
  return null
}

/** The path of a folder: its own segment and those of the folders above it. */
function getFolderPath(nodes: TreeNodeType[], id: string | null | undefined): string {
  const segments: string[] = []
  for (let folder = id ? findNode(nodes, id) : null; folder; folder = folder.folderId ? findNode(nodes, folder.folderId) : null) {
    if (folder.pathSegment) segments.unshift(folder.pathSegment)
  }
  return segments.join('/')
}

/**
 * Recalculate page counts for all folders in the tree
 * Returns a new tree with updated counts
 */
function recalculatePageCounts(nodes: TreeNodeType[]): TreeNodeType[] {
  return nodes.map((node) => {
    if (node.type === 'folder') {
      // Recursively process children first
      const updatedChildren = recalculatePageCounts(node.children)

      // Count pages in this folder (direct children + nested)
      let pageCount = 0
      for (const child of updatedChildren) {
        if (child.type === 'page') {
          pageCount++
        } else if (child.type === 'folder') {
          pageCount += child.pageCount
        }
      }

      return { ...node, children: updatedChildren, pageCount }
    }
    return node
  })
}

function removeNodeFromTree(nodes: TreeNodeType[], id: string): TreeNodeType[] {
  // Copies instead of changing the nodes: React still uses the old tree.
  return nodes
    .filter((node) => node.id !== id)
    .map((node) => ({ ...node, children: removeNodeFromTree(node.children, id) }))
}

function updateNodeInTree(
  nodes: TreeNodeType[],
  id: string,
  updates: Partial<TreeNodeType>,
): TreeNodeType[] {
  return nodes.map((node) => {
    if (node.id === id) {
      return { ...node, ...updates }
    }
    return {
      ...node,
      children: updateNodeInTree(node.children, id, updates),
    }
  })
}

interface Move {
  id: string
  parentId: string | null
  index: number
}

function applyMove(nodes: TreeNodeType[], { id, parentId, index }: Move): TreeNodeType[] {
  return recalculatePageCounts(moveNodeInTree(nodes, id, parentId, index))
}

function moveNodeInTree(
  nodes: TreeNodeType[],
  nodeId: string,
  newParentId: string | null,
  index: number,
): TreeNodeType[] {
  const nodeToMove = findNode(nodes, nodeId)
  if (!nodeToMove) return nodes
  const withoutNode = removeNodeFromTree(nodes, nodeId)
  // The folder can be gone by now
  if (newParentId !== null && !findNode(withoutNode, newParentId)) return nodes

  // Insert at new location
  if (newParentId === null) {
    // Insert at root level
    const result = [...withoutNode]
    result.splice(index, 0, { ...nodeToMove, folderId: null })
    return result
  }

  // Insert into parent folder
  return insertIntoParent(withoutNode, newParentId, nodeToMove, index)
}

function insertIntoParent(
  nodes: TreeNodeType[],
  parentId: string,
  nodeToInsert: TreeNodeType,
  index: number,
): TreeNodeType[] {
  return nodes.map((node) => {
    if (node.id === parentId) {
      const newChildren = [...node.children]
      newChildren.splice(index, 0, { ...nodeToInsert, folderId: parentId })
      return { ...node, children: newChildren }
    }
    return {
      ...node,
      children: insertIntoParent(node.children, parentId, nodeToInsert, index),
    }
  })
}

export default PageTreeClient
