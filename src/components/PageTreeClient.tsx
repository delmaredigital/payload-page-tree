'use client'

import { createContext, useState, useCallback, useContext, useEffect, useRef, useMemo } from 'react'
import { useRouter } from 'next/navigation.js'
import { Tree, type NodeRendererProps, type TreeApi } from 'react-arborist'
import { Toaster, toast } from 'sonner'
import type { TreeNode as TreeNodeType, ContextMenuAction } from '../types.js'
import { TreeNode } from './TreeNode.js'
import { ContextMenuProvider, useContextMenu } from './ContextMenu.js'
import { ConfirmationModal, UrlChange } from './ConfirmationModal.js'
import { SlugHistoryModal } from './SlugHistoryModal.js'
import { FolderSelectModal } from './FolderSelectModal.js'
import { EditUrlModal } from './EditUrlModal.js'
import { editUrlOf, type GetEditUrlFn } from './editUrl.js'
import { isNewNode, newNodeId } from './newNode.js'
import { findNode, urlChangeOf } from './urls.js'
import { TREE_CSS } from './treeStyles.js'

export type { GetEditUrlFn }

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
  /** What people call one document and several of a collection, by its slug. Made from the slug if left out. */
  collectionLabels?: Record<string, { singular: string; plural: string }>
  /** The site builds its URLs with `buildSlug`, so the tree can't tell what a new URL would be. */
  customUrls?: boolean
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
  /** The row it goes in front of. `null` for the end. */
  before: TreeNodeType | null
  node: TreeNodeType
  affectedCount: number
}

/** A question that needs the number of pages in a folder. It is there from the start, so that nothing else can be asked or typed until then. */
interface Counting {
  title: string
  danger?: boolean
  actions: { label: string; variant: 'primary' | 'secondary' | 'danger' }[]
}

interface PendingMoveConfirmation {
  /** The original pending move that was confirmed for "Update URLs" */
  pendingMove: PendingMove
  /** The folder's pathSegment, which the user must type to confirm */
  expectedSegment: string
}

/** A page or folder that is being named. It is created once it has a name, so that its URL comes from it. */
interface NewItem {
  id: string
  type: 'page' | 'folder'
  parentId: string | null
  /** The name it was given. Set while the server creates it. */
  name?: string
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
  before: TreeNodeType | null
  requiresConfirmation: boolean
  affectedCount: number
}

interface PendingBulkMove {
  items: BulkMoveItem[]
  currentIndex: number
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

export function PageTreeClient({ treeData, collections, selectedCollection, adminRoute, puckEnabled = false, getEditUrl, locale, collectionLabels, customUrls = false }: PageTreeClientProps) {
  // The tree as the server has it, and the moves it has not answered yet. A move that fails only
  // has to leave the list: those made before and after it stay.
  const [saved, setSaved] = useState(treeData)
  const [moves, setMoves] = useState<Move[]>([])
  const [newItems, setNewItems] = useState<NewItem[]>([])
  const nextNewItem = useRef(1)
  const data = useMemo(() => {
    const tree = moves.reduce(applyMove, saved)
    return newItems.reduce(insertNew, tree)
  }, [moves, saved, newItems])
  // For what goes on after waiting for the server: the tree can have changed by then
  const latest = useRef(data)
  latest.current = data
  const labels = collectionLabels?.[selectedCollection]
  const singular = labels?.singular ?? formatCollectionName(selectedCollection).replace(/s$/, '')
  const [search, setSearch] = useState('')
  const term = search.trim().toLowerCase()
  const [sortOption, setSortOption] = useState<SortOption>('default')
  const treeRef = useRef<TreeApi<TreeNodeType>>(null)
  const [counting, setCounting] = useState<Counting | null>(null)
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
  // How many changes the server has answered, and how many it had when the tree was last asked for
  const answered = useRef(0)
  const answeredAtRefresh = useRef(0)
  const router = useRouter()
  const refresh = useCallback(() => {
    answeredAtRefresh.current = answered.current
    router.refresh()
  }, [router])
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (waiting.current > 0) event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  // Take the tree the server sends after a refresh. While changes are on their way it can be from before them.
  useEffect(() => {
    if (unanswered.current > 0) {
      outdated.current = true
      return
    }
    // One that was asked for before a change was answered can be from before it too
    if (answeredAtRefresh.current !== answered.current) {
      refresh()
      return
    }
    setSaved(treeData)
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
    if (!options.method) {
      // A question is about the tree on screen, so the changes made there go first
      let last
      do {
        last = lastChange.current
        await last
      } while (last !== lastChange.current)
      return answer(send())
    }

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
    } catch (error) {
      // Someone else may have changed the folder, or it was saved and only the answer got lost
      if (endpoint === '/page-tree/move') outdated.current = true
      throw error
    } finally {
      answered.current++
      if (--unanswered.current === 0 && outdated.current) {
        outdated.current = false
        refresh()
      }
    }
  }, [refresh])

  // Execute the actual move operation
  const executeMove = useCallback(
    async (
      dragIds: string[],
      parentId: string | null,
      before: TreeNodeType | null,
      node: TreeNodeType,
      updateSlugs: boolean = false,
    ) => {
      const move: Move = { id: dragIds[0], parentId, before: before?.id ?? null }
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
            ...(before ? { before: { type: before.type, id: getRawId(before), collection: before.collection } } : {}),
            ...(locale ? { locale } : {}),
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
    [apiCall, locale],
  )

  // Ask how many pages folders have, in every collection. The answer only counts while its question is still open.
  const asked = useRef<Counting | null>(null)
  const stopCounting = useCallback(() => {
    asked.current = null
    setCounting(null)
  }, [])
  const countPages = useCallback(
    async (folders: TreeNodeType[], question: Counting, then: (counts: Map<string, number>) => void) => {
      asked.current = question
      setCounting(question)
      try {
        const counts = await Promise.all(folders.map(async (folder) =>
          [folder.id, (await apiCall(`/page-tree/folder-impact?folderId=${getRawId(folder)}`)).childPageCount as number] as const))
        if (asked.current !== question) return
        stopCounting()
        then(new Map(counts))
      } catch (error) {
        if (asked.current !== question) return
        stopCounting()
        console.error('Folder impact failed:', error)
        toast.error(error instanceof Error ? error.message : 'The pages could not be counted')
      }
    },
    [apiCall, stopCounting],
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
      if (parentId && (isNewNode(parentId) || findNode(latest.current, parentId)?.type === 'page')) return
      const rows = () => dragIds.flatMap((id) => (isNewNode(id) ? [] : (findNode(latest.current, id) ?? [])))
      const nodes = rows()
      if (nodes.length === 0) return
      const goesElsewhere = (node: TreeNodeType) => (node.folderId ?? null) !== parentId
      const before = rowFrom(latest.current, parentId, index, dragIds)
      if (nodes.length === 1 && !goesElsewhere(nodes[0])) {
        const level = levelOf(latest.current, parentId)
        // Dropped where it was
        if (rowFrom(latest.current, parentId, level.indexOf(nodes[0]) + 1, dragIds) === before) return
      }

      const move = (pagesIn: Map<string, number>) => {
        const itemsToMove: BulkMoveItem[] = rows().map((node) => {
          const affectedCount = node.type === 'page' ? 1 : (pagesIn.get(node.id) ?? 0)
          return {
            dragId: node.id,
            node,
            parentId,
            // The same for all of them, which keeps them in their order
            before,
            affectedCount,
            // Its order alone never changes a URL
            requiresConfirmation: goesElsewhere(node) && affectedCount > 0 &&
              (customUrls || urlChangeOf(latest.current, node, parentId, affectedCount).changes),
          }
        })

        if (itemsToMove.length === 1) {
          const [{ node, requiresConfirmation, affectedCount }] = itemsToMove
          if (requiresConfirmation) setPendingMove({ dragIds: [node.id], parentId, before, node, affectedCount })
          else executeMove([node.id], parentId, before, node)
          return
        }

        // Those before the first question need none
        const firstQuestion = itemsToMove.findIndex(item => item.requiresConfirmation)
        for (const item of firstQuestion < 0 ? itemsToMove : itemsToMove.slice(0, firstQuestion)) {
          executeMove([item.dragId], item.parentId, item.before, item.node, false)
        }
        if (firstQuestion >= 0) setPendingBulkMove({ items: itemsToMove, currentIndex: firstQuestion })
        else if (itemsToMove.length > 0) toast.success(`Moved ${itemsToMove.length} items`)
      }

      // The tree shows one collection, but the URLs of a folder's pages change in all of them
      const folders = nodes.filter((node) => node.type === 'folder' && goesElsewhere(node))
      if (folders.length === 0) return move(new Map())
      void countPages(folders, {
        title: nodes.length === 1 ? `Move "${nodes[0].name}"` : `Move ${nodes.length} items`,
        actions: [{ label: 'Keep existing URL', variant: 'secondary' }, { label: 'Update URL', variant: 'primary' }],
      }, move)
    },
    [countPages, executeMove, customUrls],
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
            `Cannot update URLs: "${pendingMove.node.name}" has no URL of its own`,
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
        pendingMove.before,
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
    executeMove(pm.dragIds, pm.parentId, pm.before, pm.node, true)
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
        executeMove([item.dragId], item.parentId, item.before, item.node, false)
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
            `Cannot update URLs: "${currentItem.node.name}" has no URL of its own`,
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
        currentItem.before,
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
          executeMove([item.dragId], item.parentId, item.before, item.node, false)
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
              `Cannot update URLs: "${item.node.name}" has no URL of its own, so it stays where it is`,
            )
            continue
          }
          itemsToGate.push(item)
        } else {
          const shouldUpdate = item.requiresConfirmation ? true : false
          executeMove([item.dragId], item.parentId, item.before, item.node, shouldUpdate)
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
    executeMove([current.dragId], current.parentId, current.before, current.node, true)

    // Pop next from gate queue
    if (queue.length > 0) {
      const [next, ...rest] = queue
      const seg = getValidatedSegment(next.node)
      if (!seg) {
        // Should be unreachable since we pre-validated, but defensive
        toast.error(`Cannot update URLs: "${next.node.name}" has no URL of its own`)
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

  // Create the page or folder that was just named. Several can be on their way at once.
  const createItem = useCallback(
    async ({ id, type, parentId }: NewItem, name: string) => {
      const done = () => setNewItems((current) => current.filter((item) => item.id !== id))
      setNewItems((current) => current.map((item) => (item.id === id ? { ...item, name } : item)))
      outdated.current = true
      try {
        const result = await apiCall(`/page-tree/create${inLanguage}`, {
          method: 'POST',
          body: JSON.stringify({
            type,
            name,
            parentId: stripIdPrefix(parentId),
            ...(type === 'page' ? { collection: selectedCollection } : {}),
          }),
        })
        const segment = result.pageSegment ?? result.pathSegment
        // It is a row like any other now. The refresh that follows brings its URL.
        const node: TreeNodeType = {
          id: `${type}-${result.id}`, rawId: String(result.id), type, name, pathSegment: segment, folderId: parentId, children: [], pageCount: 0, sortOrder: 0,
          ...(type === 'page' ? { collection: selectedCollection } : {}),
        }
        setSaved((current) => recalculatePageCounts(findNode(current, node.id) ? current : insertAt(current, parentId, node, 0)))
        done()
        toast.success(
          result.collisionResolved
            ? `Created "${name}". Its URL ends in "${segment}", because the first choice was taken.`
            : `Created "${name}"`,
        )
      } catch (error) {
        console.error('Create failed:', error)
        done()
        toast.error(error instanceof Error ? error.message : 'Create failed')
      }
    },
    [apiCall, inLanguage, selectedCollection],
  )

  // Open the folder a new page or folder goes into, and let it be named
  const naming = newItems.find(({ name }) => name === undefined)
  useEffect(() => {
    const tree = treeRef.current
    if (!naming || !tree) return
    const { id, parentId } = naming
    if (parentId) tree.open(parentId)
    let current = true
    // The row is only there once the folder has opened
    const timeout = setTimeout(() => {
      void tree.edit(id).then((result) => {
        if (current && result.cancelled) setNewItems((items) => items.filter((item) => item.id !== id))
      })
    })
    return () => {
      current = false
      clearTimeout(timeout)
    }
  }, [naming?.id])

  // Handle rename — display field only, no slug impact. Returns at once: react-arborist ends the
  // editing of whatever row is being named by the time this is done.
  const handleRename = useCallback(
    ({ id, name }: { id: string; name: string }) => {
      const newName = name.trim()
      const item = newItems.find((other) => other.id === id)
      if (item) {
        if (newName) void createItem(item, newName)
        else setNewItems((current) => current.filter((other) => other !== item))
        return
      }
      const node = findNode(data, id)
      if (!node || !newName || newName === node.name) return
      void executeRename(node, newName)
    },
    [data, newItems, executeRename, createItem],
  )

  // Handle context menu actions
  const handleContextAction = useCallback(
    async (node: TreeNodeType, action: ContextMenuAction) => {
      // The Tab key can still reach what is behind the question
      if (asked.current) return
      const rawId = getRawId(node)

      switch (action) {
        case 'edit': {
          const editUrl = editUrlOf(node, { adminRoute, puckEnabled, getEditUrl })
          if (editUrl) window.location.href = editUrl
          break
        }

        case 'editInNewTab':
          window.open(editUrlOf(node, { adminRoute, puckEnabled, getEditUrl }), '_blank')
          break

        case 'editInPayload':
          // Always open in Payload collection editor (for field-level editing)
          window.location.href = `${adminRoute}/collections/${node.collection}/${rawId}`
          break

        case 'viewOnSite':
          if (node.slug) {
            window.open(`/${node.slug}`, '_blank')
          }
          break

        case 'copySlug':
          if (node.slug) {
            navigator.clipboard.writeText(`/${node.slug}`).then(
              () => toast.success('URL copied'),
              () => toast.error('The URL could not be copied'),
            )
          }
          break

        case 'rename':
          treeRef.current?.focus(node.id)
          treeRef.current?.edit(node.id)
          break

        case 'delete':
          if (node.type === 'folder') {
            // The tree shows one collection, but deleting a folder deletes the pages of all of them
            await countPages([node], { title: `Delete "${node.name}"?`, danger: true, actions: [{ label: 'Delete', variant: 'danger' }] }, (counts) =>
              setPendingDelete({ node, pageCount: counts.get(node.id) ?? 0, folderCount: countNestedItems(findNode(latest.current, node.id) ?? node).folders }))
          } else {
            setPendingDelete({ node, pageCount: 0, folderCount: 0 })
          }
          break

        case 'duplicate':
          if (node.type === 'page' && node.collection) {
            outdated.current = true
            try {
              const { title } = await apiCall(
                `/page-tree/duplicate?id=${rawId}&collection=${node.collection}`,
                { method: 'POST' },
              )
              toast.success(`Created "${title}"`)
            } catch (error) {
              console.error('Duplicate failed:', error)
              const message = error instanceof Error ? error.message : 'Duplicate failed'
              toast.error(message)
            }
          }
          break

        case 'newPage':
        case 'newFolder': {
          // A search could hide the new row
          setSearch('')
          const id = newNodeId(nextNewItem.current++)
          setNewItems((current) => [...current.filter(({ name }) => name !== undefined), {
            id,
            type: action === 'newPage' ? 'page' : 'folder',
            parentId: node.id === 'root' ? null : node.type === 'folder' ? node.id : (node.folderId ?? null),
          }])
          break
        }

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
              toast.success(`${action === 'publish' ? 'Published' : 'Unpublished'} "${node.name}"`)
            } catch (error) {
              console.error('Status update failed:', error)
              const message = error instanceof Error ? error.message : 'Status update failed'
              toast.error(message)
            }
          }
          break

        case 'regenerateSlugs':
          if (node.type === 'folder') {
            await countPages([node], { title: `Regenerate the URLs in "${node.name}"?`, actions: [{ label: 'Regenerate', variant: 'primary' }] }, (counts) => {
              const pageCount = counts.get(node.id) ?? 0
              if (pageCount === 0) toast.info(`There are no pages in "${node.name}"`)
              else setPendingRegenerate({ node, pageCount })
            })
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
          setEditUrlState({ node })
          break
        }
      }
    },
    [data, adminRoute, apiCall, countPages, puckEnabled, getEditUrl],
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
        toast.success(`Deleted "${node.name}"`)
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
    outdated.current = true
    try {
      const result = await apiCall(
        `/page-tree/regenerate-slugs?folderId=${getRawId(pendingRegenerate.node)}`,
        { method: 'POST' },
      )
      toast.success(`Regenerated ${result.count} URL${result.count === 1 ? '' : 's'}`)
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

      outdated.current = true
      try {
        await apiCall('/page-tree/restore-slug', {
          method: 'POST',
          body: JSON.stringify({
            id: rawId,
            collection: node.collection,
            slug,
          }),
        })

        toast.success(`URL restored to /${slug}`)
        setUrlHistory(null)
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

      outdated.current = true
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
      setMoveToModal(null)
      handleMove({ dragIds: moveToModal.nodes.map(({ id }) => id), parentId: destinationFolderId, index: 0 })
      if (destinationFolderId) treeRef.current?.open(destinationFolderId)
    },
    [moveToModal, handleMove],
  )

  // Cancel Move To modal
  const cancelMoveToModal = useCallback(() => {
    setMoveToModal(null)
  }, [])

  const rowOptions = useMemo(() => ({ adminRoute, puckEnabled, getEditUrl }), [adminRoute, puckEnabled, getEditUrl])

  const newInRoot = (action: 'newPage' | 'newFolder') =>
    handleContextAction({ id: 'root', type: 'folder', name: '', children: [], pageCount: 0, sortOrder: 0 }, action)

  /** A dialog can be open while an earlier change arrives. */
  const asItIsNow = (node: TreeNodeType) => findNode(data, node.id) ?? node
  const editUrlNode = editUrlState && asItIsNow(editUrlState.node)

  /** What a move does to the URL, for the dialogs that ask about it. */
  const urlQuestion = (node: TreeNodeType, parentId: string | null, pageCount: number) => {
    const { from, to } = urlChangeOf(data, asItIsNow(node), parentId, pageCount)
    return (
      <>
        {node.type === 'folder'
          ? `Update the URL${pageCount === 1 ? '' : 's'} of the ${pageCount === 1 ? 'page' : `${pageCount} pages`} in it too?`
          : 'Update its URL too?'}
        {customUrls ? node.type === 'page' && <UrlChange from={from} /> : <UrlChange from={from} to={to} />}
      </>
    )
  }
  const urlWarning = (node: TreeNodeType, pageCount: number) =>
    `This changes the URL${pageCount === 1 ? '' : 's'} of ${pageCount === 1 ? 'the page' : `${pageCount} pages`} in "${node.name}".`

  const matches = (node: TreeNodeType) => node.name.toLowerCase().includes(term) || Boolean(node.slug?.toLowerCase().includes(term))
  const anyMatch = (nodes: TreeNodeType[]): boolean => nodes.some((node) => matches(node) || anyMatch(node.children))
  const nothingFound = term !== '' && !anyMatch(data)
  const emptyStyle: React.CSSProperties = { padding: '40px', textAlign: 'center', color: 'var(--theme-elevation-600)' }

  return (
    <ContextMenuProvider adminRoute={adminRoute} onAction={handleContextAction} puckEnabled={puckEnabled} singular={singular}>
      <style>{TREE_CSS}</style>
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

      <div>
        {/* A question about a folder, until its pages are counted */}
        <ConfirmationModal
          isOpen={counting !== null}
          title={counting?.title ?? ''}
          message="Counting…"
          waiting
          danger={counting?.danger}
          onCancel={stopCounting}
          actions={counting?.actions.map((action) => ({ ...action, onClick: () => {} }))}
        />

        {/* Move Confirmation Modal (single item) */}
        <ConfirmationModal
          isOpen={pendingMove !== null}
          title={`Move "${pendingMove?.node.name}"`}
          message={pendingMove && urlQuestion(pendingMove.node, pendingMove.parentId, pendingMove.affectedCount)}
          onCancel={cancelMove}
          actions={[
            { label: 'Keep existing URL', onClick: () => confirmMove(false), variant: 'secondary' },
            { label: 'Update URL', onClick: () => confirmMove(true), variant: 'primary' },
          ]}
        />

        {/* Move Type-to-Confirm Modal (folder + Update URLs path) */}
        <ConfirmationModal
          isOpen={pendingMoveConfirmation !== null}
          title="Update URLs"
          message={pendingMoveConfirmation && urlWarning(pendingMoveConfirmation.pendingMove.node, pendingMoveConfirmation.pendingMove.affectedCount)}
          onCancel={cancelMoveTypeGate}
          typeToConfirm={pendingMoveConfirmation?.expectedSegment}
          confirmLabel="Update URLs"
          onConfirm={confirmMoveTypeGate}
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
              title={`Move "${currentItem.node.name}"${confirmCount > 1 ? ` (${currentConfirmNumber} of ${confirmCount})` : ''}`}
              message={urlQuestion(currentItem.node, currentItem.parentId, currentItem.affectedCount)}
              onCancel={cancelBulkMove}
              actions={[
                { label: 'Keep existing URL', onClick: () => confirmBulkMoveItem(false), variant: 'secondary' },
                { label: 'Update URL', onClick: () => confirmBulkMoveItem(true), variant: 'primary' },
                ...(remainingCount > 1 ? [
                  { label: `Keep All (${remainingCount})`, onClick: () => confirmBulkMoveAll(false), variant: 'secondary' as const },
                  { label: `Update All (${remainingCount})`, onClick: () => confirmBulkMoveAll(true), variant: 'primary' as const },
                ] : []),
              ]}
            />
          )
        })()}

        {/* Bulk Move Type-to-Confirm Modal */}
        {pendingBulkMoveTypeGate && (
          <ConfirmationModal
            isOpen={true}
            title={pendingBulkMoveTypeGate.queue.length > 0 ? `Update URLs (${pendingBulkMoveTypeGate.queue.length + 1} folders left)` : 'Update URLs'}
            message={urlWarning(pendingBulkMoveTypeGate.current.node, pendingBulkMoveTypeGate.current.affectedCount)}
            onCancel={cancelBulkMoveTypeGate}
            typeToConfirm={pendingBulkMoveTypeGate.expectedSegment}
            confirmLabel="Update URLs"
            onConfirm={confirmBulkMoveTypeGate}
          />
        )}

        {/* Delete Confirmation Modal */}
        <ConfirmationModal
          isOpen={pendingDelete !== null}
          title={`Delete "${pendingDelete?.node.name}"?`}
          message={pendingDelete && (
            pendingDelete.pageCount + pendingDelete.folderCount > 0
              ? `${[
                  pendingDelete.pageCount > 0 && `${pendingDelete.pageCount} page${pendingDelete.pageCount === 1 ? '' : 's'}`,
                  pendingDelete.folderCount > 0 && `${pendingDelete.folderCount} folder${pendingDelete.folderCount === 1 ? '' : 's'}`,
                ].filter(Boolean).join(' and ')} in it will be deleted too. This can't be undone.`
              : "This can't be undone."
          )}
          confirmLabel={pendingDelete && pendingDelete.pageCount + pendingDelete.folderCount > 0 ? 'Delete All' : 'Delete'}
          danger
          onConfirm={confirmDelete}
          onCancel={cancelDelete}
        />

        {/* Regenerate Confirmation Modal */}
        <ConfirmationModal
          isOpen={pendingRegenerate !== null}
          title={`Regenerate the URLs in "${pendingRegenerate?.node.name}"?`}
          message={`This can change the URL of ${pendingRegenerate?.pageCount} page${pendingRegenerate?.pageCount === 1 ? '' : 's'}, including those you kept when you moved them.`}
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
          title={moveToModal?.nodes.length === 1 ? `Move "${moveToModal.nodes[0].name}" to...` : `Move ${moveToModal?.nodes.length} items to...`}
          treeData={data}
          currentFolderIds={moveToModal?.nodes.map(n => n.folderId ?? null) || []}
          excludeIds={moveToModal?.excludeIds || []}
          onSelect={handleMoveToSelect}
          onCancel={cancelMoveToModal}
        />

        {/* Edit URL Modal */}
        <EditUrlModal
          isOpen={editUrlState !== null}
          node={editUrlNode}
          change={editUrlNode && !customUrls ? (segment, pageCount) => urlChangeOf(data, editUrlNode, editUrlNode.folderId ?? null, pageCount, segment) : undefined}
          parentId={stripIdPrefix(editUrlNode?.folderId ?? null)}
          apiCall={apiCall}
          onSave={handleEditUrlSave}
          onCancel={closeEditUrl}
        />

        {/* Header with search and actions */}
        <div className="page-tree__toolbar">
          {/* Collection selector */}
          {collections.length > 1 && (
            <select
              aria-label="Collection"
              value={selectedCollection}
              onChange={(e) => {
                // Navigate to same view with different collection param
                const url = new URL(window.location.href)
                url.searchParams.set('collection', e.target.value)
                window.location.href = url.toString()
              }}
            >
              {collections.map((col) => (
                <option key={col} value={col}>
                  {collectionLabels?.[col]?.plural ?? formatCollectionName(col)}
                </option>
              ))}
            </select>
          )}

          {/* Search input */}
          <div className="page-tree__search">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--theme-elevation-500)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
              style={{ position: 'absolute', left: '12px', top: '11px' }}
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              type="text"
              aria-label="Search"
              placeholder="Search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {/* Sort dropdown */}
          <select
            className="page-tree__sort"
            aria-label="Sort"
            value={sortOption}
            onChange={(e) => setSortOption(e.target.value as SortOption)}
          >
            <option value="default">Manual order</option>
            <option value="name-asc">Name A-Z</option>
            <option value="name-desc">Name Z-A</option>
            <option value="slug-asc">URL A-Z</option>
            <option value="slug-desc">URL Z-A</option>
            <option value="status">Published first</option>
          </select>

          <button type="button" className="page-tree__wide" onClick={() => treeRef.current?.openAll()}>
            Expand All
          </button>
          <button type="button" className="page-tree__wide" onClick={() => treeRef.current?.closeAll()}>
            Collapse All
          </button>
          <button type="button" onClick={() => newInRoot('newFolder')}>
            New Folder
          </button>
          <button type="button" className="page-tree__primary" onClick={() => newInRoot('newPage')}>
            New {singular}
          </button>
        </div>

        {/* Tree content */}
        <TreeFrame treeRef={treeRef} onAction={handleContextAction}>
          {data.length === 0 ? (
            <div style={emptyStyle}>Nothing here yet.</div>
          ) : (
            <>
              {nothingFound && <div role="status" style={emptyStyle}>Nothing matches &quot;{search}&quot;.</div>}
              {/* Stays there while nothing matches, because it knows which folders are open */}
              <div style={nothingFound ? { display: 'none' } : undefined}>
               <RowOptions.Provider value={rowOptions}>
                <Tree
                  ref={treeRef}
                  data={sortedData}
                  childrenAccessor={getChildren}
                  onMove={handleMove}
                  onRename={handleRename}
                  searchTerm={term}
                  searchMatch={(node) => matches(node.data)}
                  width="100%"
                  height={600}
                  rowHeight={36}
                  indent={24}
                  openByDefault={false}
                  disableDrag={sortOption !== 'default'}
                  disableDrop={sortOption !== 'default'}
                >
                  {Row}
                </Tree>
               </RowOptions.Provider>
              </div>
            </>
          )}
        </TreeFrame>

        {data.length > 0 && !nothingFound && (
          <div className="page-tree__hints">
            <span><kbd>Enter</kbd> Open</span>
            <span><kbd>F2</kbd> Rename</span>
            <span><kbd>Delete</kbd> Delete</span>
            <span>Right-click for more</span>
          </div>
        )}
      </div>
    </ContextMenuProvider>
  )
}

const RowOptions = createContext<Pick<PageTreeClientProps, 'adminRoute' | 'puckEnabled' | 'getEditUrl'>>({ adminRoute: '/admin' })

/** Outside the tree's component: a new function on every render would replace every row, and end what is typed in one. */
function Row(props: NodeRendererProps<TreeNodeType>) {
  return <TreeNode {...props} {...useContext(RowOptions)} />
}

/** The box around the tree. It has the shortcuts, because react-arborist does other things with some of these keys. */
function TreeFrame({ treeRef, onAction, children }: {
  treeRef: React.RefObject<TreeApi<TreeNodeType> | null>
  onAction: (node: TreeNodeType, action: ContextMenuAction) => void
  children: React.ReactNode
}) {
  const { openMenu } = useContextMenu()

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const tree = treeRef.current
    const target = e.target as Element
    if (!tree || target.closest('input, button')) return
    // The row that has the focus. react-arborist's own idea of it is behind after a right-click or Cmd-click.
    const id = target.closest('[role="treeitem"]')?.querySelector<HTMLElement>('[data-id]')?.dataset.id
    const node = id ? tree.get(id) : tree.focusedNode
    if (!node || isNewNode(node.id)) return
    if (node.id !== tree.focusedNode?.id) tree.focus(node.id, { scroll: false })
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) openMenu(e, node.data)
    else if (e.key === 'Enter' && node.isInternal) node.toggle()
    else if (e.key === 'Enter') onAction(node.data, 'edit')
    else if (e.key === 'F2') void node.edit()
    else if (e.key === 'Delete' || e.key === 'Backspace') onAction(node.data, 'delete')
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <div
      className="page-tree"
      onKeyDownCapture={handleKeyDown}
      style={{
        border: '1px solid var(--theme-elevation-100)',
        borderRadius: '8px',
        backgroundColor: 'var(--theme-bg)',
        overflow: 'hidden',
      }}
    >
      {children}
    </div>
  )
}

// Helper functions for tree manipulation

/** Put what is being named first in its folder. */
function insertNew(nodes: TreeNodeType[], { id, type, parentId, name = '' }: NewItem): TreeNodeType[] {
  return insertAt(nodes, parentId, { id, type, name, children: [], pageCount: 0, sortOrder: 0 }, 0)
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
  /** The row it goes in front of. `null` for the end. */
  before: string | null
}

const levelOf = (nodes: TreeNodeType[], parentId: string | null) => (parentId === null ? nodes : findNode(nodes, parentId)?.children ?? [])

/**
 * The first row from this index on that a moved one can go in front of. Not one that moves along or does not
 * exist yet, nor one that is only shown at the top because this user can't see its folder.
 */
function rowFrom(nodes: TreeNodeType[], parentId: string | null, index: number, dragIds: string[]): TreeNodeType | null {
  return levelOf(nodes, parentId).slice(index).find(({ id, folderId }) => !dragIds.includes(id) && !isNewNode(id) && (folderId ?? null) === parentId) ?? null
}

function applyMove(nodes: TreeNodeType[], { id, parentId, before }: Move): TreeNodeType[] {
  return recalculatePageCounts(moveNodeInTree(nodes, id, parentId, before))
}

function moveNodeInTree(
  nodes: TreeNodeType[],
  nodeId: string,
  newParentId: string | null,
  before: string | null,
): TreeNodeType[] {
  const nodeToMove = findNode(nodes, nodeId)
  if (!nodeToMove) return nodes
  const withoutNode = removeNodeFromTree(nodes, nodeId)
  // The folder can be gone by now
  if (newParentId !== null && !findNode(withoutNode, newParentId)) return nodes

  const level = levelOf(withoutNode, newParentId)
  const at = level.findIndex(({ id }) => id === before)
  return insertAt(withoutNode, newParentId, nodeToMove, at < 0 ? level.length : at)
}

function insertAt(nodes: TreeNodeType[], parentId: string | null, node: TreeNodeType, index: number): TreeNodeType[] {
  if (parentId !== null) return insertIntoParent(nodes, parentId, node, index)
  const result = [...nodes]
  result.splice(index, 0, { ...node, folderId: null })
  return result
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
