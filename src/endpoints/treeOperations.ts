import { commitTransaction, initTransaction, killTransaction } from 'payload'
import type { PayloadHandler, CollectionSlug, PayloadRequest } from 'payload'
import { foldersAreCollections } from '../folders.js'
import type { MovePayload, ReorderPayload, CreatePayload, BuildSlugFn, FolderDocument, SlugHistoryEntry, TreeItemRef } from '../types.js'
import { trustedRead, userRead } from '../utils/readAccess.js'
import { slugify } from '../utils/getFolderPath.js'
import { getRedirectMap } from '../utils/redirectMap.js'
import { updatePage } from '../utils/updatePage.js'
import { FolderChanged, isOrder, orderContext, saveInPlace } from '../utils/order.js'
import { isBusy } from '../utils/turns.js'
import { namedLanguage } from '../utils/namedLanguage.js'
import {
  findAvailableSegment,
  isSegmentAvailable,
  countDescendantPages,
  slugifyName,
} from '../utils/segments.js'

interface TreeEndpointOptions {
  collections: string[]
  folderSlug: string
  segmentFieldName?: string
  pageSegmentFieldName?: string
  buildSlug?: BuildSlugFn
}

/** User operations must be able to read their target before mutating it. */
async function requireReadableTarget(req: PayloadRequest, collection: string, id: string | number) {
  return req.payload.findByID({
    collection: collection as CollectionSlug,
    id,
    depth: 0,
    ...userRead(req),
  })
}

/** Hidden and missing page targets share one response. */
async function resolveReadablePageCollection(
  req: PayloadRequest,
  collections: string[],
  id: string,
  targetCollection?: string,
): Promise<string> {
  let collection = targetCollection
  if (!collection) {
    // Legacy lookup selects the first existing ID, regardless of READ rights.
    // Never fall through from a hidden document to a same-id page elsewhere.
    for (const candidate of collections) {
      const { totalDocs } = await req.payload.find({
        collection: candidate as CollectionSlug,
        where: { id: { equals: id } },
        limit: 1,
        depth: 0,
        select: { id: true },
        ...trustedRead(req),
      })
      if (totalDocs > 0) {
        collection = candidate
        break
      }
    }
  }
  if (collection) {
    try {
      await requireReadableTarget(req, collection, id)
      return collection
    } catch (error) {
      const status = operationErrorStatus(error)
      if (status !== 403 && status !== 404) throw error
    }
  }
  throw Object.assign(new Error('Page not found'), { status: 404 })
}

function operationErrorStatus(error: unknown): number {
  const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
  return status === 403 || status === 404 ? status : 500
}

/**
 * MongoDB ends a transaction after a minute, or when it no longer fits in memory. The next write
 * then fails with the same code as after another change, so only the time tells them apart.
 */
function isTooLarge(error: unknown, startedAt: number): boolean {
  for (let cause = error; typeof cause === 'object' && cause !== null; cause = (cause as { cause?: unknown }).cause) {
    const { code } = cause as { code?: unknown }
    if (code === 290 || code === 388 || (code === 251 && Date.now() - startedAt > 30_000)) return true
  }
  return false
}

/** `folder`: for a change to a whole folder in one transaction, when it began and what to do if it is too large. */
function failure(error: unknown, fallback: string, folder?: { startedAt: number; advice: string }): Response {
  if (folder && isTooLarge(error, folder.startedAt)) {
    return Response.json({ error: `This folder has too many pages to change at once, so nothing was changed. ${folder.advice}` }, { status: 422 })
  }
  if (isBusy(error)) {
    return Response.json({ error: 'Someone else changed the same pages at that moment. Please try again.' }, { status: 503 })
  }
  if (error instanceof FolderChanged) return Response.json({ error: error.message }, { status: 409 })
  return Response.json({ error: error instanceof Error ? error.message : fallback }, { status: operationErrorStatus(error) })
}

function isItemRef(item: unknown, collections: string[]): item is TreeItemRef {
  if (!item || typeof item !== 'object') return false
  const { type, id, collection } = item as Partial<TreeItemRef>
  if (!id || (typeof id !== 'string' && typeof id !== 'number')) return false
  return type === 'folder' || (type === 'page' && collections.includes(collection as string))
}

/**
 * Folders used as a parent or impact target: hidden and missing folders share
 * one 404 so trusted lookups beneath them cannot be used to probe for them.
 */
async function requireReadableFolder(req: PayloadRequest, folderSlug: string, id: string | number) {
  return requireReadableOr404(req, folderSlug, id, 'Folder not found')
}

async function requireReadableOr404(req: PayloadRequest, collection: string, id: string | number, message: string) {
  try {
    return await requireReadableTarget(req, collection, id)
  } catch (error) {
    if (operationErrorStatus(error) === 500) throw error
    throw Object.assign(new Error(message), { status: 404 })
  }
}

/**
 * Update a target that already passed READ. A filtered UPDATE reports 404 for
 * a document the user can read but not update, so map that to 403.
 */
async function updateReadableTarget(update: () => Promise<unknown>) {
  try {
    await update()
  } catch (error) {
    if (operationErrorStatus(error) === 404) {
      throw Object.assign(new Error('Update denied'), { status: 403 })
    }
    throw error
  }
}

/**
 * Refuse someone who may not change this document, as the update itself does. For a write that has to come before
 * the update, so that nobody can cause one without the right to the other.
 */
async function requireUpdate(req: PayloadRequest, { collection, id }: { collection: string; id: string | number }, data: Record<string, unknown>) {
  // Payload 4 also tells the rule which collection it is for
  const args = { id, slug: collection as CollectionSlug, data, req }
  const allowed = await req.payload.collections[collection as CollectionSlug].config.access.update(args)
  const where = { and: [{ id: { equals: id } }, ...(typeof allowed === 'object' ? [allowed] : [])] }
  if (!allowed || !(await req.payload.count({ collection: collection as CollectionSlug, where, ...trustedRead(req) })).totalDocs) {
    throw Object.assign(new Error('Update denied'), { status: 403 })
  }
}

/**
 * Move a page or folder to a new parent and/or position, `before` or `after` one that is there
 *
 * When moving folders, accepts optional `updateSlugs` parameter:
 * - `true`: Cascade slug updates to all nested pages (matches new folder path)
 * - `false` (default): Keep existing slugs (organizational move only)
 */
export function createMoveHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug } = options

  return async (req) => {
    const startedAt = Date.now()
    try {
      const body = (await req.json?.()) as MovePayload & { updateSlugs?: boolean }

      if (!body?.type || !body?.id) {
        return Response.json({ error: 'Missing required fields: type, id' }, { status: 400 })
      }

      const { type, id, newParentId, newIndex, before, after, locale, updateSlugs = false, collection: targetCollection } = body
      if (type !== 'page' && type !== 'folder') {
        return Response.json({ error: 'type must be "page" or "folder"' }, { status: 400 })
      }
      if (type === 'page' && targetCollection !== undefined && !collections.includes(targetCollection)) {
        return Response.json({ error: 'collection must name a configured page collection' }, { status: 400 })
      }

      // Pages and folders can have the same number: a page's would put it in an unrelated folder
      if (body.newParentType !== undefined && body.newParentType !== 'folder') {
        return Response.json({ error: 'Pages and folders can only be moved into a folder' }, { status: 400 })
      }

      for (const neighbor of [before, after]) {
        if (neighbor !== undefined && !isItemRef(neighbor, collections)) {
          return Response.json({ error: 'before and after must name a page or folder, with its type, id and, for a page, a configured collection' }, { status: 400 })
        }
      }

      // Resolve the target first, then the destination: a hidden destination gets
      // the same 404 as a missing one, as for create.
      const collection = type === 'folder' ? folderSlug : await resolveReadablePageCollection(req, collections, id, targetCollection)
      if (type === 'folder') await requireReadableTarget(req, folderSlug, id)
      const parent = newParentId ? await requireReadableFolder(req, folderSlug, newParentId) : null

      const place = { before, after, index: typeof newIndex === 'number' ? newIndex : undefined }
      const { localization } = req.payload.config ?? {}
      const shown = localization && localization.localeCodes.includes(locale as string) ? locale : undefined
      const target = { collection, id }
      await saveInPlace(req, options, target, parent?.id ?? null, place, shown, {
        check: () => requireUpdate(req, target, { folder: newParentId || null }),
        save: async (sortOrder) => {
          const data = { folder: newParentId || null, sortOrder }
          const context = { updateSlugs, slugChangeReason: 'move', ...orderContext(collection, id) }
          if (type === 'folder') {
            const language = await namedLanguage(req, folderSlug, id, 'name')
            await updateReadableTarget(() => req.payload.update({
              collection: folderSlug as CollectionSlug,
              id,
              data,
              context,
              ...language,
              ...userRead(req),
            }))
          } else {
            await updateReadableTarget(() => updatePage(req, { collection, id, data, context, access: userRead(req) }))
          }
        },
      })

      return Response.json({ success: true })
    } catch (error) {
      console.error('[payload-page-tree] Move error:', error)
      return failure(error, 'Move failed', { startedAt, advice: 'Move it again with “Keep existing URL”, then choose “Regenerate URLs” in its menu.' })
    }
  }
}

/**
 * Reorder items within a folder (batch update sortOrder)
 */
export function createReorderHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug } = options

  return async (req) => {
    try {
      const body = (await req.json?.()) as ReorderPayload

      if (!body?.type || !Array.isArray(body?.items) || body.items.length === 0 || body.items.some(item => !item?.id)) {
        return Response.json({ error: 'Missing required fields: type, items' }, { status: 400 })
      }
      if (!body.items.every(({ sortOrder }) => isOrder(sortOrder))) {
        return Response.json({ error: 'sortOrder must be a whole number' }, { status: 400 })
      }

      const { type, items, collection: targetCollection } = body
      if (type !== 'page' && type !== 'folder') {
        return Response.json({ error: 'type must be "page" or "folder"' }, { status: 400 })
      }
      if (type === 'page' && targetCollection !== undefined && !collections.includes(targetCollection)) {
        return Response.json({ error: 'collection must name a configured page collection' }, { status: 400 })
      }

      if (type === 'folder') {
        // Sequential: concurrent operations must not share one request transaction.
        for (const item of items) {
          await req.payload.update({
            collection: folderSlug as CollectionSlug,
            id: item.id,
            data: { sortOrder: item.sortOrder },
            context: orderContext(folderSlug, item.id),
            ...(await namedLanguage(req, folderSlug, item.id, 'name')),
            ...userRead(req),
          })
        }
      } else {
        // Resolve every target before writing, including batches spanning collections.
        const targets: { collection: string; id: string; sortOrder: number }[] = []
        for (const item of items) {
          const collection = await resolveReadablePageCollection(req, collections, item.id, targetCollection)
          targets.push({ ...item, collection })
        }
        for (const target of targets) {
          await updateReadableTarget(() => updatePage(req, {
            collection: target.collection,
            id: target.id,
            data: { sortOrder: target.sortOrder },
            context: orderContext(target.collection, target.id),
            access: userRead(req),
          }))
        }
      }

      return Response.json({ success: true })
    } catch (error) {
      console.error('[payload-page-tree] Reorder error:', error)
      return failure(error, 'Reorder failed')
    }
  }
}

/**
 * Create a new page or folder
 */
export function createCreateHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug, segmentFieldName, pageSegmentFieldName = 'pageSegment', buildSlug } = options

  return async (req) => {
    try {
      const body = (await req.json?.()) as CreatePayload

      if (!body?.type || !body?.name) {
        return Response.json({ error: 'Missing required fields: type, name' }, { status: 400 })
      }

      const { type, name, parentId, collection: targetCollection } = body
      const baseSegment = slugifyName(name)
      // The trusted segment probe below must not reveal what a hidden parent contains.
      const parent = parentId ? (await requireReadableFolder(req, folderSlug, parentId)) as unknown as FolderDocument : null

      if (type === 'folder') {
        const pathSegment = await findAvailableSegment({
          segmentFieldName: options.segmentFieldName,
          pageSegmentFieldName: options.pageSegmentFieldName,
          payload: req.payload,
          ...trustedRead(req),
          parentId: parentId || null,
          type: 'folder',
          baseSegment,
          collections,
          folderSlug,
        })

        const result = await req.payload.create({
          collection: folderSlug as CollectionSlug,
          data: {
            name, // unchanged — display field is independent of segment
            [segmentFieldName ?? 'pathSegment']: pathSegment,
            folder: parentId || null,
            sortOrder: 0,
            // Payload refuses a folder that allows more collections than its parent
            ...(parent?.folderType?.length ? { folderType: parent.folderType } : {}),
          },
          ...userRead(req),
        })

        return Response.json({
          success: true,
          id: result.id,
          type: 'folder',
          name,
          pathSegment,
          collisionResolved: pathSegment !== baseSegment,
        })
      } else {
        const collectionSlug = targetCollection || collections[0]

        const pageSegment = await findAvailableSegment({
          payload: req.payload,
          ...trustedRead(req),
          parentId: parentId || null,
          type: 'page',
          collection: collectionSlug,
          baseSegment,
          collections,
          folderSlug,
          segmentFieldName,
          pageSegmentFieldName,
          buildSlug,
          doc: { title: name, folder: parentId || null, sortOrder: 0, _status: 'draft' },
        })

        const result = await req.payload.create({
          collection: collectionSlug as CollectionSlug,
          draft: true,
          data: {
            title: name, // unchanged — display field is independent of segment
            [pageSegmentFieldName]: pageSegment,
            folder: parentId || null,
            sortOrder: 0,
            _status: 'draft',
          },
          ...userRead(req),
        })

        return Response.json({
          success: true,
          id: result.id,
          type: 'page',
          collection: collectionSlug,
          title: name,
          pageSegment,
          collisionResolved: pageSegment !== baseSegment,
        })
      }
    } catch (error) {
      console.error('[payload-page-tree] Create error:', error)
      return failure(error, 'Create failed')
    }
  }
}

/**
 * Delete the full subtree in one transaction. Inventory is trusted so READ rules
 * cannot silently hide descendants; each inventoried document must then pass a
 * user READ, and every DELETE still enforces the user's DELETE rules.
 */
async function deleteFolderRecursive(
  req: PayloadRequest,
  folderId: string,
  collections: string[],
  folderSlug: string,
): Promise<void> {
  const trashOptions = (collection: string) =>
    req.payload.collections[collection]?.config.trash ? { trash: true } : {}
  const ownsTransaction = await initTransaction(req)
  if (!(await req.transactionID)) {
    // No transaction support (e.g. MongoDB without a replica set, or transactions
    // disabled). The READ preflight below still runs before any delete; only a
    // DELETE denied after earlier deletes can leave a partial subtree.
    delete req.transactionID
  }

  try {
    const folders: (string | number)[] = []
    const pages: { collection: string; id: string | number }[] = []
    const collect = async (id: string | number): Promise<void> => {
      folders.push(id)
      const { docs } = await req.payload.find({
        ...trustedRead(req),
        collection: folderSlug as CollectionSlug,
        ...trashOptions(folderSlug),
        where: { folder: { equals: id } },
        limit: 0,
        depth: 0,
      })
      for (const child of docs) await collect(child.id)
    }
    await collect(folderId)

    for (const collection of collections) {
      const { docs } = await req.payload.find({
        ...trustedRead(req),
        collection: collection as CollectionSlug,
        ...trashOptions(collection),
        where: { folder: { in: folders } },
        limit: 0,
        depth: 0,
      })
      pages.push(...docs.map(({ id }) => ({ collection, id })))
    }

    // Preflight READ on every document, including the root, before any deletion.
    const targets = [
      ...pages,
      ...folders.slice().reverse().map(id => ({ collection: folderSlug, id })),
    ]
    for (const target of targets) {
      try {
        await req.payload.findByID({
          ...target,
          collection: target.collection as CollectionSlug,
          ...trashOptions(target.collection),
          ...userRead(req),
          depth: 0,
        })
      } catch (error) {
        // Only access outcomes mean "unreadable"; database and other errors propagate.
        if (operationErrorStatus(error) === 500) throw error
        throw Object.assign(new Error('Cannot delete a folder containing unreadable documents'), { status: 403 })
      }
    }

    // Sequential deletes ensure no pending write survives a failure/rollback.
    for (const target of targets) {
      await req.payload.delete({
        ...target,
        collection: target.collection as CollectionSlug,
        ...trashOptions(target.collection),
        ...userRead(req),
      })
    }
    if (ownsTransaction) await commitTransaction(req)
  } catch (error) {
    // Also roll back an inherited transaction: this handler returns an HTTP error
    // instead of throwing to an outer operation that could roll it back for us.
    await killTransaction(req)
    throw error
  }
}

/**
 * Delete a page or folder
 */
export function createDeleteHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug } = options

  return async (req) => {
    const startedAt = Date.now()
    try {
      if (!req.url) {
        return Response.json({ error: 'Invalid request URL' }, { status: 400 })
      }
      const url = new URL(req.url)
      const type = url.searchParams.get('type')
      const id = url.searchParams.get('id')
      const deleteChildren = url.searchParams.get('deleteChildren') === 'true'
      const collection = url.searchParams.get('collection')

      if (!type || !id) {
        return Response.json({ error: 'Missing required params: type, id' }, { status: 400 })
      }
      if (type !== 'folder' && type !== 'page') {
        return Response.json({ error: 'type must be "page" or "folder"' }, { status: 400 })
      }
      if (type === 'page' && (!collection || !collections.includes(collection))) {
        return Response.json({ error: 'A configured collection is required for page deletion' }, { status: 400 })
      }

      if (type === 'folder') {
        if (deleteChildren) {
          await deleteFolderRecursive(req, id, collections, folderSlug)
        } else {
          // Just delete the folder itself (will fail if has children due to FK constraints)
          await requireReadableTarget(req, folderSlug, id)
          await req.payload.delete({
            collection: folderSlug as CollectionSlug,
            id,
            ...userRead(req),
          })
        }
      } else {
        await requireReadableTarget(req, collection!, id)
        await req.payload.delete({
          collection: collection as CollectionSlug,
          id,
          ...userRead(req),
        })
      }

      return Response.json({ success: true })
    } catch (error) {
      console.error('[payload-page-tree] Delete error:', error)
      return failure(error, 'Delete failed', { startedAt, advice: 'Delete the folders inside it first.' })
    }
  }
}

/**
 * Generate a unique title with (copy) / (copy N) suffix.
 * Used by the duplicate endpoint only — applies to TITLE not pageSegment.
 *
 * Examples:
 *   "Thank You" → "Thank You (copy)"
 *   "Thank You (copy)" → "Thank You (copy 2)"
 *   "Thank You (copy 2)" → "Thank You (copy 3)"
 */
function generateDuplicateTitle(baseTitle: string, existingTitles: string[]): string {
  const copyPattern = /^(.+?)\s*\(copy(?:\s+(\d+))?\)$/i
  const match = baseTitle.match(copyPattern)
  const cleanBase = match ? match[1].trim() : baseTitle

  const escapeRegex = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const copyRegex = new RegExp(
    `^${escapeRegex(cleanBase)}\\s*\\(copy(?:\\s+(\\d+))?\\)$`,
    'i',
  )

  let maxCopyNum = 0
  for (const title of existingTitles) {
    if (!title) continue
    if (title.toLowerCase() === cleanBase.toLowerCase()) {
      maxCopyNum = Math.max(maxCopyNum, 0)
      continue
    }
    const m = title.match(copyRegex)
    if (m) {
      const num = m[1] ? parseInt(m[1], 10) : 1
      maxCopyNum = Math.max(maxCopyNum, num)
    }
  }

  const nextNum = maxCopyNum + 1
  return nextNum === 1 ? `${cleanBase} (copy)` : `${cleanBase} (copy ${nextNum})`
}

/**
 * Duplicate a page
 */
export function createDuplicateHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug, segmentFieldName, pageSegmentFieldName = 'pageSegment', buildSlug } = options

  return async (req) => {
    try {
      if (!req.url) {
        return Response.json({ error: 'Invalid request URL' }, { status: 400 })
      }
      const url = new URL(req.url)
      const id = url.searchParams.get('id')
      const collection = url.searchParams.get('collection')

      if (!id || !collection) {
        return Response.json({ error: 'Missing required params: id, collection' }, { status: 400 })
      }

      const versions = req.payload.collections[collection]?.config.versions
      const draftsEnabled = Boolean(versions && versions.drafts)

      const language = await namedLanguage(req, collection, id, 'title')
      // Read the same version Payload duplicates (the latest draft when drafts are on).
      const original = await req.payload.findByID({
        collection: collection as CollectionSlug,
        id,
        ...language,
        ...(draftsEnabled ? { draft: true } : {}),
        ...userRead(req),
      })

      const originalTitle = (original.title as string) || 'Untitled'
      const rawFolder = original.folder
      const parentId = rawFolder
        ? typeof rawFolder === 'object' && rawFolder !== null
          ? String((rawFolder as { id: string | number }).id)
          : String(rawFolder)
        : null

      // Get existing titles in the same folder so we can compute (copy N)
      const { docs: siblings } = await req.payload.find({
        ...userRead(req),
        collection: collection as CollectionSlug,
        where: parentId
          ? { folder: { equals: parentId } }
          : { folder: { exists: false } },
        limit: 0,
        depth: 0,
      })
      const existingTitles = siblings
        .map((d: Record<string, unknown>) => d.title)
        .filter((t): t is string => typeof t === 'string')

      const newTitle = generateDuplicateTitle(originalTitle, existingTitles)

      // pageSegment uses the SHARED auto-increment rule (not "(copy)" suffix)
      const storedSegment = original[pageSegmentFieldName]
      const slugSegment = typeof original.slug === 'string' ? original.slug.split('/').pop() : ''
      const baseSegment =
        (typeof storedSegment === 'string' && storedSegment) || slugSegment || slugifyName(originalTitle)
      const newPageSegment = await findAvailableSegment({
        payload: req.payload,
        ...trustedRead(req),
        parentId,
        type: 'page',
        collection,
        baseSegment,
        collections,
        folderSlug,
        segmentFieldName,
        pageSegmentFieldName,
        buildSlug,
        doc: { ...original, title: newTitle, slugHistory: [], ...(draftsEnabled ? { _status: 'draft' } : {}) },
      })

      const result = await req.payload.duplicate({
        collection: collection as CollectionSlug,
        id,
        data: {
          title: newTitle,
          [pageSegmentFieldName]: newPageSegment,
          slugHistory: [],
        },
        ...language,
        ...(draftsEnabled ? { draft: true } : {}),
        ...userRead(req),
      })

      return Response.json({ success: true, id: result.id, title: newTitle, pageSegment: newPageSegment })
    } catch (error) {
      console.error('[payload-page-tree] Duplicate error:', error)
      return failure(error, 'Duplicate failed')
    }
  }
}

/**
 * A page can't be published while a language lacks what it needs, such as a translated title. Payload 4
 * looks at every language, Payload 3 at one. Its own message names the field, but not always the language.
 */
function incompleteLanguages(error: unknown, req: PayloadRequest, collection?: string): string | undefined {
  const errors = (error as { data?: { errors?: { label?: unknown; locale?: string; path: string }[] } } | null)?.data?.errors
  if (!Array.isArray(errors) || !collection) return
  const { localization } = req.payload.config
  const localized = (path: string) =>
    req.payload.collections[collection]?.config.flattenedFields?.some((field) => field.name === path && 'localized' in field && field.localized)
  const missing = errors.map(({ label, locale, path }) => ({
    field: typeof label === 'string' ? label : path,
    locale: locale ?? (localization && localized(path) ? (req.locale ?? localization.defaultLocale) : undefined),
  }))
  if (!missing.some(({ locale }) => locale)) return
  const fields = missing.map(({ field, locale }) => `${field}${locale ? ` (${locale})` : ''}`)
  return `The page was not published, because it is not complete in every language: ${fields.join(', ')}. Complete it, or open the page to publish one language.`
}

/**
 * Update page status (publish/unpublish)
 */
export function createStatusHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections } = options

  return async (req) => {
    let collection: string | undefined
    try {
      const body = (await req.json?.()) as { id: string; collection: string; status: 'draft' | 'published' }

      if (!body?.id || !body?.collection || !body?.status) {
        return Response.json({ error: 'Missing required fields: id, collection, status' }, { status: 400 })
      }

      collection = body.collection
      // The ID as it is stored: Payload 4 compares it, and takes the page for another one with the same
      // address when a number comes in as text.
      const { id } = (await requireReadableTarget(req, body.collection, body.id)) as { id: string | number }
      const language = body.status === 'draft' ? await namedLanguage(req, collection, id, 'title') : {}
      await updateReadableTarget(() => req.payload.update({
        collection: body.collection as CollectionSlug,
        id,
        data: { _status: body.status },
        ...language,
        // With localized fields, Payload 4 keeps a status per language. The tree shows
        // and changes one status for the whole page, as on Payload 3.
        ...(foldersAreCollections && (body.status === 'draft' ? { unpublishAllLocales: true } : { publishAllLocales: true })),
        ...userRead(req),
      }))

      return Response.json({ success: true })
    } catch (error) {
      const incomplete = incompleteLanguages(error, req, collection)
      if (incomplete) return Response.json({ error: incomplete }, { status: 400 })
      console.error('[payload-page-tree] Status update error:', error)
      return failure(error, 'Status update failed')
    }
  }
}

/**
 * Rename a page or folder — display field only.
 *
 * Renaming never touches pageSegment, pathSegment, or slug. Two pages or
 * folders in the same parent may share a display name. To change a URL
 * segment, use the Edit URL modal (which goes through createEditUrlHandler).
 */
export function createRenameHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug } = options

  return async (req) => {
    try {
      const body = (await req.json?.()) as {
        type: 'page' | 'folder'
        id: string
        name: string
        collection?: string
      }

      if (!body?.type || !body?.id || !body?.name) {
        return Response.json(
          { error: 'Missing required fields: type, id, name' },
          { status: 400 },
        )
      }

      const { type, id, name, collection } = body

      if (type === 'folder') {
        await requireReadableTarget(req, folderSlug, id)
        await updateReadableTarget(() => req.payload.update({
          collection: folderSlug as CollectionSlug,
          id,
          data: { name },
          ...userRead(req),
        }))
      } else if (collection) {
        if (!collections.includes(collection)) {
          return Response.json(
            { error: `Collection "${collection}" is not configured for page-tree` },
            { status: 400 },
          )
        }
        await requireReadableTarget(req, collection, id)
        await updateReadableTarget(() => updatePage(req, { collection, id, data: { title: name }, access: userRead(req) }))
      } else {
        return Response.json(
          { error: 'Collection is required for page type' },
          { status: 400 },
        )
      }

      return Response.json({ success: true })
    } catch (error) {
      console.error('[payload-page-tree] Rename error:', error)
      return failure(error, 'Rename failed')
    }
  }
}

function regenerateSlug(req: PayloadRequest, collection: string, id: string | number) {
  return updateReadableTarget(() => updatePage(req, {
    collection,
    id,
    data: {}, // The empty update runs the beforeChange hook, which builds the slug
    context: { updateSlugs: true, slugChangeReason: 'regenerate' },
    access: userRead(req),
  }))
}

/**
 * Regenerate slugs for pages based on their folder hierarchy
 *
 * Accepts optional `folderId` parameter:
 * - If provided: regenerates slugs for all pages in that folder and its subfolders
 * - If omitted: regenerates slugs for ALL pages in configured collections
 */
export function createRegenerateSlugsHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug } = options

  return async (req) => {
    try {
      if (!req.url) {
        return Response.json({ error: 'Invalid request URL' }, { status: 400 })
      }
      const url = new URL(req.url)
      const folderId = url.searchParams.get('folderId')

      let updatedCount = 0

      if (folderId) {
        // Get all folder IDs including nested children
        const childFolderIds = await getAllChildFolderIdsForRegenerate(folderId, req, folderSlug)
        const allFolderIds = [folderId, ...childFolderIds]

        // Update pages in all affected folders
        for (const collectionSlug of collections) {
          const { docs: pages } = await req.payload.find({
            ...userRead(req),
            collection: collectionSlug as CollectionSlug,
            where: {
              folder: { in: allFolderIds },
            },
            limit: 0,
            depth: 0,
          })

          for (const page of pages) {
            await regenerateSlug(req, collectionSlug, page.id)
            updatedCount++
          }
        }
      } else {
        // Regenerate ALL pages
        for (const collectionSlug of collections) {
          const { docs: pages } = await req.payload.find({
            ...userRead(req),
            collection: collectionSlug as CollectionSlug,
            limit: 0,
            depth: 0,
          })

          for (const page of pages) {
            await regenerateSlug(req, collectionSlug, page.id)
            updatedCount++
          }
        }
      }

      return Response.json({
        success: true,
        message: `Regenerated slugs for ${updatedCount} pages`,
        count: updatedCount,
      })
    } catch (error) {
      console.error('[payload-page-tree] Regenerate slugs error:', error)
      return failure(error, 'Regenerate URLs failed')
    }
  }
}

/**
 * Migrate existing folders by populating pathSegment from folder name
 *
 * This endpoint helps users who add the plugin to an existing project:
 * - Finds all folders where pathSegment is null or empty
 * - Sets pathSegment to slugify(name)
 * - Does NOT update page slugs (preserves existing URLs)
 */
export function createMigrateHandler(options: TreeEndpointOptions): PayloadHandler {
  const { folderSlug, segmentFieldName = 'pathSegment' } = options

  return async (req) => {
    try {
      // Find all folders without pathSegment
      const { docs: folders } = await req.payload.find({
        ...userRead(req),
        collection: folderSlug as CollectionSlug,
        where: {
          or: [
            { [segmentFieldName]: { exists: false } },
            { [segmentFieldName]: { equals: '' } },
            { [segmentFieldName]: { equals: null } },
          ],
        },
        limit: 0,
        depth: 0,
      })

      const updated: Array<{ id: string | number; name: string; pathSegment: string }> = []

      for (const folder of folders) {
        const folderDoc = folder as unknown as { id: string | number; name: string }
        if (folderDoc.name) {
          const newPathSegment = slugify(folderDoc.name)
          await req.payload.update({
            collection: folderSlug as CollectionSlug,
            id: folderDoc.id,
            data: { [segmentFieldName]: newPathSegment },
            // Don't trigger slug cascade - we want to preserve existing page slugs
            context: { updateSlugs: false },
            ...userRead(req),
          })
          updated.push({
            id: folderDoc.id,
            name: folderDoc.name,
            pathSegment: newPathSegment,
          })
        }
      }

      return Response.json({
        success: true,
        message: `Migrated ${updated.length} folders (page slugs preserved)`,
        count: updated.length,
        folders: updated,
      })
    } catch (error) {
      console.error('[payload-page-tree] Migrate error:', error)
      return failure(error, 'Migration failed')
    }
  }
}

/**
 * Get redirect mappings from slugHistory
 *
 * Returns all old→new URL mappings for SEO redirect setup.
 * Query param: collection (required) - which collection to get redirects for
 */
export function createRedirectsHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections } = options

  return async (req) => {
    try {
      if (!req.url) {
        return Response.json({ error: 'Invalid request URL' }, { status: 400 })
      }
      const url = new URL(req.url)
      const collection = url.searchParams.get('collection')

      if (!collection) {
        return Response.json({ error: 'Missing required param: collection' }, { status: 400 })
      }

      if (!collections.includes(collection)) {
        return Response.json(
          { error: `Collection "${collection}" is not configured for page-tree` },
          { status: 400 },
        )
      }

      const redirects = await getRedirectMap(req.payload, collection, userRead(req))

      return Response.json({
        redirects,
        count: redirects.length,
      })
    } catch (error) {
      console.error('[payload-page-tree] Redirects error:', error)
      return failure(error, 'Failed to get redirects')
    }
  }
}

/**
 * Restore a previous slug from history
 *
 * Body: { id, collection, slug } - the page ID, collection, and slug to restore
 */
export function createRestoreSlugHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, pageSegmentFieldName = 'pageSegment' } = options

  return async (req) => {
    try {
      const body = (await req.json?.()) as { id: string; collection: string; slug: string }

      if (!body?.id || !body?.collection || !body?.slug) {
        return Response.json(
          { error: 'Missing required fields: id, collection, slug' },
          { status: 400 },
        )
      }

      const { id, collection, slug: targetSlug } = body

      if (!collections.includes(collection)) {
        return Response.json(
          { error: `Collection "${collection}" is not configured for page-tree` },
          { status: 400 },
        )
      }

      const readPage = async (draft: boolean) =>
        (await req.payload.findByID({
          collection: collection as CollectionSlug,
          id,
          draft,
          ...userRead(req),
        })) as unknown as { slug: string; slugHistory?: SlugHistoryEntry[] }

      // Check if the target slug is in the history
      if (!(await readPage(false)).slugHistory?.some((h) => h.slug === targetSlug)) {
        return Response.json(
          { error: 'Target slug not found in history' },
          { status: 400 },
        )
      }

      // Update the page with restored slug
      await updateReadableTarget(() => updatePage(req, {
        collection,
        id,
        data: async (base) => {
          const { slug, slugHistory = [] } = await readPage(base === 'newest')
          return {
            slug: targetSlug,
            // The pageSegment is the last segment of the slug
            [pageSegmentFieldName]: targetSlug.split('/').pop(),
            // Remove the target entry, add the current slug
            slugHistory: [
              ...(slug === targetSlug ? [] : [{ slug, changedAt: new Date().toISOString(), reason: 'restore' as const }]),
              ...slugHistory.filter((h) => h.slug !== targetSlug),
            ].slice(0, 20),
          }
        },
        // Don't trigger the buildSlug hook - we're setting the slug directly
        context: { skipSlugGeneration: true },
        access: userRead(req),
      }))

      return Response.json({
        success: true,
        restoredSlug: targetSlug,
      })
    } catch (error) {
      console.error('[payload-page-tree] Restore slug error:', error)
      return failure(error, 'Failed to restore URL')
    }
  }
}

/**
 * Edit URL segment for a page or folder
 *
 * Updates pageSegment (for pages) or pathSegment (for folders) and triggers slug regeneration.
 */
export function createEditUrlHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug, segmentFieldName = 'pathSegment', pageSegmentFieldName = 'pageSegment' } = options

  return async (req) => {
    const startedAt = Date.now()
    try {
      const body = (await req.json?.()) as {
        type: 'page' | 'folder'
        id: string
        segment: string
        collection?: string
      }

      if (!body?.type || !body?.id || !body?.segment) {
        return Response.json(
          { error: 'Missing required fields: type, id, segment' },
          { status: 400 },
        )
      }

      const { type, id, segment, collection } = body
      const slugifiedSegment = slugifyName(segment)

      // Look up the source record so we can determine its parent for sibling
      // collision lookups
      const sourceCollection = type === 'folder' ? folderSlug : collection
      if (!sourceCollection) {
        return Response.json(
          { error: 'Collection is required for page type' },
          { status: 400 },
        )
      }
      if (type === 'page' && collection && !collections.includes(collection)) {
        return Response.json(
          { error: `Collection "${collection}" is not configured for page-tree` },
          { status: 400 },
        )
      }

      const record = await req.payload.findByID({
        collection: sourceCollection as CollectionSlug,
        id,
        depth: 0,
        ...userRead(req),
      })
      const rawParent = (record as { folder?: unknown }).folder
      const parentId = rawParent
        ? typeof rawParent === 'object' && rawParent !== null
          ? String((rawParent as { id: string | number }).id)
          : String(rawParent)
        : null

      // Server-side guarantee — client should already have caught this via
      // the live availability check, but we don't trust the client.
      const available = await isSegmentAvailable({
        segmentFieldName: options.segmentFieldName,
        pageSegmentFieldName: options.pageSegmentFieldName,
        payload: req.payload,
        ...trustedRead(req),
        parentId,
        type,
        segment: slugifiedSegment,
        excludeId: id,
        collection,
        collections,
        folderSlug,
      })

      if (!available) {
        return Response.json(
          { error: `"${slugifiedSegment}" is already used in this folder` },
          { status: 409 },
        )
      }

      if (type === 'folder') {
        await req.payload.update({
          collection: folderSlug as CollectionSlug,
          id,
          data: { [segmentFieldName]: slugifiedSegment },
          context: { updateSlugs: true, slugChangeReason: 'edit-url' },
          ...(await namedLanguage(req, folderSlug, id, 'name')),
          ...userRead(req),
        })
      } else {
        await updatePage(req, {
          collection: sourceCollection,
          id,
          data: { [pageSegmentFieldName]: slugifiedSegment },
          context: { updateSlugs: true, slugChangeReason: 'edit-url' },
          access: userRead(req),
        })
      }

      return Response.json({ success: true })
    } catch (error) {
      console.error('[payload-page-tree] Edit URL error:', error)
      return failure(error, 'Edit URL failed', { startedAt, advice: 'Change “Part of the URL” on the folder\'s own edit screen, then choose “Regenerate URLs” in its menu here.' })
    }
  }
}

/**
 * GET /api/page-tree/check-segment
 *
 * Lightweight availability check used by the EditUrlModal's debounced live check.
 * Query params:
 *   - type: 'page' | 'folder'
 *   - parentId: string | (omitted for root)
 *   - segment: string (will be slugified server-side)
 *   - excludeId: string (the record being edited, so its own segment doesn't count as taken)
 *   - collection: string (required when type === 'page')
 */
export function createCheckSegmentHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug } = options

  return async (req) => {
    try {
      if (!req.url) {
        return Response.json({ error: 'Invalid request URL' }, { status: 400 })
      }
      const url = new URL(req.url)
      const type = url.searchParams.get('type') as 'page' | 'folder' | null
      const parentIdParam = url.searchParams.get('parentId')
      const segment = url.searchParams.get('segment')
      const excludeIdParam = url.searchParams.get('excludeId')
      const collection = url.searchParams.get('collection')

      if (!type || !segment) {
        return Response.json(
          { error: 'Missing required params: type, segment' },
          { status: 400 },
        )
      }
      if (type !== 'folder' && type !== 'page') {
        return Response.json({ error: 'type must be "page" or "folder"' }, { status: 400 })
      }
      if (type === 'page' && !collection) {
        return Response.json(
          { error: 'collection is required when type is "page"' },
          { status: 400 },
        )
      }
      if (type === 'page' && collection && !collections.includes(collection)) {
        return Response.json(
          { error: `Collection "${collection}" is not configured for page-tree` },
          { status: 400 },
        )
      }

      const slugifiedSegment = slugifyName(segment)
      const parentId = parentIdParam || null
      const excludeId = excludeIdParam || undefined
      // The trusted segment probe below must not reveal what a hidden parent contains.
      if (parentId) await requireReadableFolder(req, folderSlug, parentId)
      // Excluding a hidden document would reveal whether it holds the segment.
      if (excludeId) {
        await requireReadableOr404(req, type === 'folder' ? folderSlug : collection!, excludeId, 'Not found')
      }

      const available = await isSegmentAvailable({
        segmentFieldName: options.segmentFieldName,
        pageSegmentFieldName: options.pageSegmentFieldName,
        payload: req.payload,
        ...trustedRead(req),
        parentId,
        type,
        segment: slugifiedSegment,
        excludeId,
        collection: collection || undefined,
        collections,
        folderSlug,
      })

      return Response.json({ available, slugifiedSegment })
    } catch (error) {
      console.error('[payload-page-tree] Check segment error:', error)
      return failure(error, 'The URL could not be checked')
    }
  }
}

/**
 * GET /api/page-tree/folder-impact?folderId=123
 *
 * Returns the count of pages whose slugs would be rewritten if this folder's
 * pathSegment changed. Includes pages in nested subfolders.
 *
 * Used by the EditUrlModal cascade-impact warning and the folder-move
 * "Update URLs" type-to-confirm step.
 */
export function createFolderImpactHandler(options: TreeEndpointOptions): PayloadHandler {
  const { collections, folderSlug } = options

  return async (req) => {
    try {
      if (!req.url) {
        return Response.json({ error: 'Invalid request URL' }, { status: 400 })
      }
      const url = new URL(req.url)
      const folderId = url.searchParams.get('folderId')

      if (!folderId) {
        return Response.json({ error: 'Missing required param: folderId' }, { status: 400 })
      }

      // Hidden descendants are counted below, but only for a folder the user can read.
      await requireReadableFolder(req, folderSlug, folderId)

      const childPageCount = await countDescendantPages({
        payload: req.payload,
        ...trustedRead(req),
        folderId,
        collections,
        folderSlug,
      })

      return Response.json({ childPageCount })
    } catch (error) {
      console.error('[payload-page-tree] Folder impact error:', error)
      return failure(error, 'The pages could not be counted')
    }
  }
}

/**
 * Helper to get all child folder IDs for regenerate endpoint
 */
async function getAllChildFolderIdsForRegenerate(
  parentId: string,
  req: PayloadRequest,
  folderSlug: string,
): Promise<string[]> {
  const result = await req.payload.find({
    ...userRead(req),
    collection: folderSlug as CollectionSlug,
    where: {
      folder: { equals: parentId },
    },
    limit: 0,
    depth: 0,
  })

  const childIds = result.docs.map((doc: any) => String(doc.id))

  // Recursively get grandchildren
  const grandchildIds: string[] = []
  for (const childId of childIds) {
    const descendants = await getAllChildFolderIdsForRegenerate(childId, req, folderSlug)
    grandchildIds.push(...descendants)
  }

  return [...childIds, ...grandchildIds]
}
