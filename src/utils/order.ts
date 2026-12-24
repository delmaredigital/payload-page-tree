import type { CollectionBeforeChangeHook, CollectionSlug, PayloadRequest, TypedLocale, Where } from 'payload'
import type { TreeItemRef } from '../types.js'
import { compareInLevel } from './buildTree.js'
import { holdNumbers, holdRow } from './holdPage.js'
import { trustedRead, userRead } from './readAccess.js'
import { InUse, inTurn, isBusy, together, whenFree } from './turns.js'
import { writeOrder } from './writeOrder.js'

/** The distance between two neighbors when a folder is numbered: room for ten moves into the same gap. */
const STEP = 1024
/** The highest number the tree gives. Far below where whole numbers stop being exact, with room for any folder. */
const HIGHEST = 2 ** 40

/** Whether this can be a number for the order. A site can store any other in a page, and numbering its folder then replaces it. */
export const isOrder = (value: unknown): value is number => Number.isInteger(value) && Math.abs(value as number) <= HIGHEST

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
    // Not all at once: a function takes only so many arguments, and a folder can hold more pages than that
    for (const { id, sortOrder } of docs) {
      level.push({ type: collection === folderSlug ? 'folder' : 'page', collection, id, name: '', sortOrder: sortOrder ?? 0 })
    }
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

/** What a move is based on: the folder as it was read, and the number for the moved one. */
interface Plan {
  level: Item[]
  /** `undefined` when there is no room at that place. */
  sortOrder: number | undefined
}

/** Find the number that puts a page or folder in its place. Outside a transaction, because it can run hooks of the site. */
async function planMove(req: PayloadRequest, options: LevelOptions, moved: Moved, parentId: string | number | null, place: Place, locale?: string): Promise<Plan> {
  let level = await readLevel(req, options, parentId)
  const isSorted = new Set(level.map(kindOf)).size === level.length

  const neighbor = place.before ?? place.after
  const ref = neighbor && { collection: neighbor.type === 'folder' ? options.folderSlug : neighbor.collection!, id: neighbor.id }
  const found = ref && level.find((item) => isSame(item, ref) && !isSame(item, moved))
  if (ref && (!found || !(await isVisible(req, found)))) throw new FolderChanged()
  // Among items with the same number, the names say which ones are in front of it
  if (!isSorted && (place.index !== undefined || (found && level.some((item) => item !== found && kindOf(item) === kindOf(found))))) {
    level = await sortByName(req, options, level, parentId, locale)
  }

  const others = level.filter((item) => !isSame(item, moved))
  let next: Item | undefined
  if (found) next = others[others.findIndex((item) => isSame(item, found)) + (place.before ? 0 : 1)]
  else if (place.index !== undefined) next = await findAtIndex(req, options, level, moved, parentId, place.index)
  const at = next ? others.indexOf(next) : others.length
  const low = others[at - 1]?.sortOrder ?? 0
  const between = next ? Math.floor((low + next.sortOrder) / 2) : Math.floor(low) + STEP
  // New pages have 0, so what is moved always gets more than that
  const isRoom = isOrder(between) && between > Math.max(low, 0) && (!next || between < next.sortOrder)
  return { level, sortOrder: isRoom ? between : undefined }
}

/** Whether the folder still holds the same, with the same numbers. The names can not change where something goes any more. */
async function isAsRead(req: PayloadRequest, options: LevelOptions, parentId: string | number | null, { level }: Plan): Promise<boolean> {
  const list = (items: Item[]) => items.map(({ collection, id, sortOrder }) => `${collection} ${id} ${sortOrder}`).sort().join('\n')
  return list(await readLevel(req, options, parentId)) === list(level)
}

/**
 * Give everything in a folder a number with room around it, and leave the order as it is. In a short transaction
 * of its own, in which nothing of the site runs. If the move that needed it is refused later, this did no harm.
 */
async function makeRoom(req: PayloadRequest, options: LevelOptions, parentId: string | number | null, plan: Plan, locale?: string): Promise<void> {
  const level = await sortByName(req, options, plan.level, parentId, locale)
  // Never a lower number than before, so that what is written from the end on is in order at any moment, also
  // where there are no transactions. Unless that is out of range: then from the beginning.
  let start = level.reduce((highest, { sortOrder }, index) => Math.max(highest, Math.ceil(sortOrder) - (index + 1) * STEP), 0)
  if (!isOrder(start + (level.length + 1) * STEP)) start = 0
  const items = level
    .map(({ collection, id, sortOrder }, index) => ({ collection, id, from: sortOrder, to: start + (index + 1) * STEP }))
    .filter(({ from, to }) => from !== to)
    .reverse()
  await whenFree(async () => {
    try {
      await together(req, async () => {
        await holdNumbers(req, options.folderSlug, parentId, 'to change them')
        if (!(await isAsRead(req, options, parentId, plan))) return
        if (req.transactionID) {
          for (const collection of [options.folderSlug, ...options.collections]) {
            await writeOrder(req, collection, parentId, items.filter((item) => item.collection === collection))
          }
          return
        }
        // Without a transaction it can stop halfway, so from the end on, also across collections
        for (let from = 0, to = 0; from < items.length; from = to) {
          while (items[to]?.collection === items[from].collection) to++
          await writeOrder(req, items[from].collection, parentId, items.slice(from, to))
        }
      })
    } catch (error) {
      // Nothing of the site has run, so it can simply be tried again
      throw isBusy(error) ? new InUse() : error
    }
  })
}

/** How often to begin again when the folder was changed since it was read. */
const ROUNDS = 8

/**
 * Save a move with the number that puts it in its place. Usually there is room between its neighbors. If not, the
 * folder is numbered first, and then the move begins again. `check` must refuse someone who may not change the moved one.
 */
export async function saveInPlace(
  req: PayloadRequest,
  options: LevelOptions,
  moved: Moved,
  parentId: string | number | null,
  place: Place,
  locale: string | undefined,
  { check, save }: { check: () => Promise<void>; save: (sortOrder: number) => Promise<void> },
): Promise<void> {
  await inTurn(req.payload, String(parentId ?? 'top level'), async () => {
    for (let round = 0; round < ROUNDS; round++) {
      // A read replica can lag behind the numbers of the last round. Payload reads from the primary for a moment after a write.
      Object.assign(req.payload.db, { lastWriteTimestamp: Date.now() })
      const plan = await planMove(req, options, moved, parentId, place, locale)
      const { sortOrder } = plan
      if (sortOrder === undefined) {
        await check()
        await makeRoom(req, options, parentId, plan, locale)
        continue
      }
      const isSaved = await whenFree(() => together(req, async () => {
        await holdNumbers(req, options.folderSlug, parentId, 'as they are')
        if (!(await isAsRead(req, options, parentId, plan))) return false
        await save(sortOrder)
        return true
      }))
      if (isSaved) return
    }
    throw new InUse()
  })
}
