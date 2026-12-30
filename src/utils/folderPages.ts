import { Forbidden, type CollectionSlug, type Payload, type PayloadRequest, type Where } from 'payload'
import { FOLDER_FIELD } from '../folders.js'
import { compareInLevel } from './buildTree.js'

export interface FolderPagesOptions {
  /** Only from these of the plugin's collections. Default: all of them. */
  collections?: string[]
  /** The language of the titles and addresses. Default: the site's own. */
  locale?: string
  /** Who the pages are for. Default: a visitor. */
  user?: PayloadRequest['user']
  /** Also pages that aren't published, as `user` may see them. Never cache the result. */
  draft?: boolean
  /** More fields to read into `doc`, such as `{ isHomepage: true }`. */
  select?: Record<string, true>
}

export interface FolderPage {
  id: number | string
  collection: string
  title: string
  /** The address without the first slash. In a folder it has the folder's part too. */
  slug: string
  /** The fields that were read. */
  doc: Record<string, unknown>
}

/**
 * The pages right inside a folder, in the order of the tree: for a menu, a list of
 * a section's pages, or breadcrumbs. `null` for the pages that are in no folder.
 *
 * Read as a visitor: with the collection's read access, and only what is published,
 * also if that access would allow more. Pages without an address are left out.
 * It says nothing about the folder itself, whose name only editors can read.
 *
 * @example
 * ```ts
 * const pages = await getFolderPages(payload, folderId, { locale: 'de' })
 * // [{ id: 3, collection: 'pages', title: 'Preise', slug: 'angebot/preise', doc: {…} }, …]
 * ```
 */
export async function getFolderPages(
  payload: Payload,
  folder: number | string | null,
  { collections, locale, user = null, draft = false, select }: FolderPagesOptions = {},
): Promise<FolderPage[]> {
  if (draft && !user) throw new Error('[payload-page-tree] getFolderPages: drafts are only for a signed-in `user`')
  const { pageTree } = (payload.config.custom ?? {}) as { pageTree?: { collections?: string[]; folderSlug?: string } }
  const own = pageTree?.collections ?? []
  const idType = payload.collections[(pageTree?.folderSlug ?? 'payload-folders') as CollectionSlug]?.customIDType ?? payload.db.defaultIDType
  // Page data often keeps an id as text, which Payload 4 does not take for a number
  const id = idType === 'number' && typeof folder === 'string' ? Number(folder) : folder
  if (Number.isNaN(id) || id === '') return []

  const found = await Promise.all(own.filter((slug) => !collections || collections.includes(slug)).map(async (collection) => {
    const config = payload.collections[collection as CollectionSlug]?.config
    const drafts = config?.versions && config.versions.drafts
    const where: Where[] = [
      { [FOLDER_FIELD]: id === null ? { exists: false } : { equals: id } },
      ...(drafts && !draft ? [{ _status: { equals: 'published' } }] : []),
    ]
    try {
      const { docs } = await payload.find({
        collection: collection as CollectionSlug,
        where: { and: where },
        select: { ...select, title: true, slug: true, sortOrder: true } as never,
        locale: locale as never,
        limit: 0,
        pagination: false,
        depth: 0,
        overrideAccess: false,
        user,
        draft,
      })
      return (docs as unknown as Record<string, unknown>[]).map((doc) => ({ collection, doc }))
    } catch (error) {
      // Visitors may not read this collection at all
      if (error instanceof Forbidden) return []
      throw error
    }
  }))
  return found.flat()
    .filter(({ doc }) => typeof doc.slug === 'string' && doc.slug)
    .map(({ collection, doc }) => ({
      page: { id: doc.id as number | string, collection, title: String(doc.title ?? ''), slug: doc.slug as string, doc },
      // As in the tree, which has no title for a page that has none
      place: { type: 'page' as const, name: String(doc.title || `Page ${doc.id}`), sortOrder: Number(doc.sortOrder ?? 0) },
    }))
    .sort((a, b) => compareInLevel(a.place, b.place))
    .map(({ page }) => page)
}
