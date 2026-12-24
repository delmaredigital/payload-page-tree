import { commitTransaction, initTransaction, killTransaction } from 'payload'
import type { CollectionBeforeChangeHook, CollectionSlug, PayloadRequest, TypedLocale, Where } from 'payload'
import type { TreeItemRef } from '../types.js'
import { compareInLevel } from './buildTree.js'
import { holdRow, takeTurn } from './holdPage.js'
import { trustedRead, userRead } from './readAccess.js'
import { writeOrder } from './writeOrder.js'

/** The distance between two neighbors when a folder is numbered: room for ten moves into the same gap. */
const STEP = 1024

/**
 * Tells the hook below that the tree itself gives this document a number. It names the document, because
 * Payload keeps the context of one update for the next one on the same request.
 */
export const orderContext = (collection: string, id: string | number) => ({ pageTreeOrder: `${collection}:${id}` })

/**
 * The order is that of the live document. Every save brings a number along: from an older draft or
 * version, or from an edit screen that was opened before the last move. Only the tree changes it.
 */
export function createKeepOrderHook(collection: string): CollectionBeforeChangeHook {
  return async ({ context, data, operation, originalDoc, req }) => {
    const id = originalDoc?.id
    if (operation !== 'update' || id === undefined || context?.pageTreeOrder === orderContext(collection, id).pageTreeOrder) return data
    // Otherwise a move could number the folder between this read and the save
    if (await req.transactionID) await holdRow(req, collection, id)
    const live = await req.payload.db.findOne<{ id: string | number; sortOrder?: number | null }>({
      collection: collection as CollectionSlug,
      req,
      select: { sortOrder: true },
      where: { id: { equals: id } },
    })
    return live ? { ...data, sortOrder: live.sortOrder ?? 0 } : data
  }
}

/** Where a page or folder goes: next to another one, at an index as older tabs send it, or else at the end. */
export interface Place {
  before?: TreeItemRef
  after?: TreeItemRef
  index?: number
}

/** The neighbor is gone, moved away, or was never visible to this user. All three look the same. */
export class FolderChanged extends Error {
  constructor() {
    super('This folder has changed in the meantime. Please try again.')
  }
}

interface LevelOptions {
  collections: string[]
  folderSlug: string
}
interface Item {
  type: 'folder' | 'page'
  collection: string
  id: string | number
  /** Read only where it decides, which is between items with the same number. */
  name: string
  sortOrder: number
}
type Moved = Pick<Item, 'collection' | 'id'>
const isSame = (a: Moved, b: Moved) => a.collection === b.collection && String(a.id) === String(b.id)

/**
 * The folders and pages of every collection in a folder, with their numbers. Straight from the database, so no hook
 * of the site runs on them. What this user can't see is there too, because it keeps its place. None of it is ever sent back.
 */
async function readLevel(req: PayloadRequest, { collections, folderSlug }: LevelOptions, parentId: string | number | null): Promise<Item[]> {
  const level: Item[] = []
  for (const collection of [folderSlug, ...collections]) {
    const { docs } = await req.payload.db.find<{ id: string | number; sortOrder?: number | null }>({
      collection: collection as CollectionSlug,
      limit: 0,
      pagination: false,
      req,
      select: { sortOrder: true },
      where: { and: [{ folder: { equals: parentId } }, ...(req.payload.collections[collection as CollectionSlug]?.config.trash ? [{ deletedAt: { exists: false } }] : [])] },
    })
    level.push(...docs.map(({ id, sortOrder }): Item => ({ type: collection === folderSlug ? 'folder' : 'page', collection, id, name: '', sortOrder: sortOrder ?? 0 })))
  }
  return level.sort(compareInLevel)
}

const kindOf = ({ sortOrder, type }: Item) => `${type} ${sortOrder}`

/** The same, in the order the tree shows those with the same number: by name, read as the tree reads it. */
async function sortByName(req: PayloadRequest, { folderSlug }: LevelOptions, level: Item[], parentId: string | number | null, locale?: string): Promise<Item[]> {
  const count = new Map<string, number>()
  for (const item of level) count.set(kindOf(item), (count.get(kindOf(item)) ?? 0) + 1)
  const same = level.filter((item) => count.get(kindOf(item))! > 1)
  const { locale: requested, fallbackLocale } = req
  const named: Item[] = []
  const done = new Set<Item>()
  try {
    for (const collection of new Set(same.map((item) => item.collection))) {
      const items = new Map(same.filter((item) => item.collection === collection).map((item) => [String(item.id), item]))
      const orders = [...new Set([...items.values()].map(({ sortOrder }) => sortOrder))]
      const isFolder = collection === folderSlug
      // Whole documents: a hook of the site can make the title, and would not expect half of one
      const { docs } = await req.payload.find({
        collection: collection as CollectionSlug,
        depth: isFolder ? 1 : 0,
        limit: 0,
        pagination: false,
        where: { and: [{ folder: { equals: parentId } }, { or: [{ sortOrder: { in: orders } }, ...(orders.includes(0) ? [{ sortOrder: { exists: false } }] : [])] }] } as Where,
        ...(locale ? { locale: locale as TypedLocale } : {}),
        // Trusted on purpose, as above
        ...trustedRead(req),
      })
      for (const doc of docs as { id: string | number; name?: string; title?: string }[]) {
        const item = items.get(String(doc.id))
        if (!item) continue
        named.push({ ...item, name: (isFolder ? doc.name : doc.title) || `Page ${doc.id}` })
        done.add(item)
      }
    }
  } finally {
    // Payload leaves the language of the last read on the request
    req.locale = requested
    req.fallbackLocale = fallbackLocale
  }
  // Those with the same name too stay as they were read, which is how the tree has them
  return [...named, ...level.filter((item) => !done.has(item))].sort(compareInLevel)
}

/** Whether the user can see it. Counts, so that no hook of the site runs on it. */
async function isVisible(req: PayloadRequest, { collection, id }: Moved): Promise<boolean> {
  try {
    return (await req.payload.count({ collection: collection as CollectionSlug, where: { id: { equals: id } }, ...userRead(req) })).totalDocs > 0
  } catch (error) {
    if ((error as { status?: number } | null)?.status === 403) return false
    throw error
  }
}

/** The one that a tab from before this version means: it counts the rows it shows, the folders and one collection, with the moved row. */
async function findAtIndex(req: PayloadRequest, { collections, folderSlug }: LevelOptions, level: Item[], moved: Moved, parentId: string | number | null, index: number): Promise<Item | undefined> {
  const visible = new Set<string>()
  const shown = [folderSlug, moved.collection === folderSlug ? collections[0] : moved.collection]
  for (const collection of shown) {
    const { docs } = await req.payload.find({ collection: collection as CollectionSlug, depth: 0, limit: 0, pagination: false, where: { folder: { equals: parentId } } as Where, ...userRead(req) })
    for (const { id } of docs) visible.add(`${collection} ${id}`)
  }
  return level.filter(({ collection, id }) => visible.has(`${collection} ${id}`)).slice(Math.max(0, index)).find((item) => !isSame(item, moved))
}

/**
 * The number that puts a page or folder in its place. Usually there is room between its neighbors.
 * If not, the whole folder gets new numbers: call `makeRoom` once the move itself was allowed and saved.
 */
export async function findOrder(
  req: PayloadRequest,
  options: LevelOptions,
  moved: Moved,
  parentId: string | number | null,
  place: Place,
  locale?: string,
): Promise<{ sortOrder: number; makeRoom: () => Promise<void> }> {
  await takeTurn(req, options.folderSlug, parentId)
  let level = await readLevel(req, options, parentId)
  let isSorted = new Set(level.map(kindOf)).size === level.length
  const sort = async () => {
    if (!isSorted) level = await sortByName(req, options, level, parentId, locale)
    isSorted = true
  }

  const neighbor = place.before ?? place.after
  const ref = neighbor && { collection: neighbor.type === 'folder' ? options.folderSlug : neighbor.collection!, id: neighbor.id }
  const found = ref && level.find((item) => isSame(item, ref) && !isSame(item, moved))
  if (ref && (!found || !(await isVisible(req, found)))) throw new FolderChanged()
  // Among items with the same number, the names say which ones are in front of it
  if (place.index !== undefined || (found && level.some((item) => item !== found && kindOf(item) === kindOf(found)))) await sort()

  /** Its place among the others, and the number for it if there is room. */
  const findRoom = async () => {
    const others = level.filter((item) => !isSame(item, moved))
    let next: Item | undefined
    if (found) next = others[others.findIndex((item) => isSame(item, found)) + (place.before ? 0 : 1)]
    else if (place.index !== undefined) next = await findAtIndex(req, options, level, moved, parentId, place.index)
    const at = next ? others.indexOf(next) : others.length
    // New pages have 0, so everything else stays above that
    const low = others[at - 1]?.sortOrder ?? 0
    const between = next ? Math.floor((low + next.sortOrder) / 2) : Math.floor(low) + STEP
    return { others, at, sortOrder: between > low && (!next || between < next.sortOrder) ? between : undefined }
  }
  const room = await findRoom()
  if (room.sortOrder !== undefined) return { sortOrder: room.sortOrder, makeRoom: async () => {} }

  await sort()
  const { others, at } = await findRoom()
  return {
    sortOrder: (at + 1) * STEP,
    makeRoom: async () => {
      for (const collection of [options.folderSlug, ...options.collections]) {
        const numbers = new Map<string | number, number>()
        for (const [index, item] of others.entries()) {
          const sortOrder = (index < at ? index + 1 : index + 2) * STEP
          if (item.collection === collection && item.sortOrder !== sortOrder) numbers.set(item.id, sortOrder)
        }
        await writeOrder(req, collection, parentId, numbers)
      }
    },
  }
}

/** The last move on each site whose database has no transactions. */
const lastMove = new WeakMap<object, Promise<unknown>>()

/** All of a move or none of it. Without transactions, moves at least wait for each other. */
export async function moveTogether<T>(req: PayloadRequest, move: () => Promise<T>): Promise<T> {
  const ownsTransaction = await initTransaction(req)
  // Without transaction support Payload can leave an empty ID behind.
  if (!(await req.transactionID)) {
    delete req.transactionID
    const turn = (lastMove.get(req.payload) ?? Promise.resolve()).then(move)
    lastMove.set(req.payload, turn.catch(() => {}))
    return turn
  }
  try {
    const result = await move()
    if (ownsTransaction) await commitTransaction(req)
    return result
  } catch (error) {
    if (ownsTransaction) await killTransaction(req)
    throw error
  }
}
