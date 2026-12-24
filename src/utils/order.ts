import { commitTransaction, initTransaction, killTransaction } from 'payload'
import type { CollectionBeforeChangeHook, CollectionSlug, PayloadRequest, TypedLocale, Where } from 'payload'
import type { TreeItemRef } from '../types.js'
import { compareInLevel } from './buildTree.js'
import { holdInOrder } from './holdPage.js'
import { trustedRead, userRead } from './readAccess.js'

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
    // Otherwise a move could number the folder between this read and the save. Saving a draft leaves the live document alone.
    if (data._status !== 'draft' && (await req.transactionID)) await holdInOrder(req, collection, [id])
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
  name: string
  sortOrder: number
}
type Moved = Pick<Item, 'collection' | 'id'>
const isSame = (a: Moved, b: Moved) => a.collection === b.collection && String(a.id) === String(b.id)

/** The folders and pages of every collection in a folder, in the order the tree shows them. */
async function readLevel(req: PayloadRequest, { collections, folderSlug }: LevelOptions, parentId: string | number | null, locale?: string): Promise<Item[]> {
  const { locale: requested, fallbackLocale } = req
  const level: Item[] = []
  try {
    for (const collection of [folderSlug, ...collections]) {
      const isFolder = collection === folderSlug
      const { docs } = await req.payload.find({
        collection: collection as CollectionSlug,
        depth: 0,
        limit: 0,
        pagination: false,
        select: { [isFolder ? 'name' : 'title']: true, sortOrder: true } as never,
        where: { folder: { equals: parentId } } as Where,
        ...(locale ? { locale: locale as TypedLocale } : {}),
        // Trusted on purpose: what this user can't see keeps its place too. None of it is ever sent back.
        ...trustedRead(req),
      })
      for (const doc of docs as { id: string | number; name?: string; title?: string; sortOrder?: number | null }[]) {
        level.push({ type: isFolder ? 'folder' : 'page', collection, id: doc.id, name: (isFolder ? doc.name : doc.title) || `Page ${doc.id}`, sortOrder: doc.sortOrder ?? 0 })
      }
    }
  } finally {
    // Payload leaves the language of the last read on the request
    req.locale = requested
    req.fallbackLocale = fallbackLocale
  }
  return level.sort(compareInLevel)
}

/** Which of these the user can see, asked the way the tree does. */
async function readVisible(req: PayloadRequest, collection: string, ids: (string | number)[]): Promise<Set<string>> {
  const { docs } = await req.payload.find({
    collection: collection as CollectionSlug,
    depth: 0,
    limit: 0,
    pagination: false,
    select: { sortOrder: true } as never,
    where: { id: { in: ids } },
    ...userRead(req),
  })
  return new Set(docs.map(({ id }) => String(id)))
}

/** The one it goes in front of. `undefined` for the end. */
async function findNext(req: PayloadRequest, { collections, folderSlug }: LevelOptions, level: Item[], moved: Moved, place: Place): Promise<Item | undefined> {
  const others = level.filter((item) => !isSame(item, moved))
  const neighbor = place.before ?? place.after
  if (neighbor) {
    const collection = neighbor.type === 'folder' ? folderSlug : neighbor.collection!
    const at = others.findIndex((item) => isSame(item, { collection, id: neighbor.id }))
    if (at < 0 || !(await readVisible(req, collection, [others[at].id])).size) throw new FolderChanged()
    return others[place.before ? at : at + 1]
  }
  if (place.index === undefined) return undefined
  // A tab from before this version counts the rows it shows: the folders and one collection, with the moved row
  const shown: Item[] = []
  for (const collection of [folderSlug, moved.collection === folderSlug ? collections[0] : moved.collection]) {
    const items = level.filter((item) => item.collection === collection)
    const visible = items.length ? await readVisible(req, collection, items.map(({ id }) => id)) : new Set()
    shown.push(...items.filter(({ id }) => visible.has(String(id))))
  }
  return level.filter((item) => shown.includes(item)).slice(Math.max(0, place.index)).find((item) => !isSame(item, moved))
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
  if (req.payload.db.name === 'postgres' && (await req.transactionID)) {
    // Moves into one folder take turns, and everyone takes the rows in the same order. What is read after that stays true.
    if (parentId !== null) await holdInOrder(req, options.folderSlug, [parentId])
    const items: Moved[] = await readLevel(req, options, parentId)
    if (!items.some((item) => isSame(item, moved))) items.push(moved)
    for (const collection of [options.folderSlug, ...options.collections]) {
      await holdInOrder(req, collection, items.filter((item) => item.collection === collection).map(({ id }) => id))
    }
  }

  const level = await readLevel(req, options, parentId, locale)
  const others = level.filter((item) => !isSame(item, moved))
  const next = await findNext(req, options, level, moved, place)
  const at = next ? others.indexOf(next) : others.length
  // New pages have 0, so everything else stays above that
  const low = others[at - 1]?.sortOrder ?? 0
  const between = next ? Math.floor((low + next.sortOrder) / 2) : Math.floor(low) + STEP
  if (between > low && (!next || between < next.sortOrder)) return { sortOrder: between, makeRoom: async () => {} }

  return {
    sortOrder: (at + 1) * STEP,
    makeRoom: async () => {
      for (const [index, item] of others.entries()) {
        const sortOrder = (index < at ? index + 1 : index + 2) * STEP
        if (item.sortOrder === sortOrder) continue
        // Straight to the live row, whoever may change it: only its number, so no hooks and no version.
        // `null` leaves the date alone. Before Payload 3.54 the SQL databases set it all the same.
        await req.payload.db.updateOne({
          collection: item.collection as CollectionSlug,
          id: item.id,
          data: { sortOrder, updatedAt: null },
          req,
          returning: false,
        })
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
