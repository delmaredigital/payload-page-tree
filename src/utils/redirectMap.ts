import type { Payload, CollectionSlug } from 'payload'
import type { SlugHistoryEntry } from '../types.js'
import { readAccessOptions, type ReadAccessOptions } from './readAccess.js'

type Field = { name?: string; localized?: boolean }

interface RedirectEntry {
  from: string
  to: string
}

/**
 * Generate a redirect map from slugHistory entries across all pages in a collection.
 * An old address that a live page has now is left out, and no redirect leads to another.
 *
 * @param payload - The Payload instance
 * @param collection - Collection slug to get redirects for (e.g., 'pages')
 * @param options - Optional req/overrideAccess. Pass { req } for request-scoped reads:
 * READ access defaults to enforced when req is supplied. Without req, the legacy
 * trusted server behavior (overrideAccess: true) is preserved. Explicit
 * overrideAccess takes precedence; false without req applies anonymous READ rules.
 * With localized slugs, the redirects lead to the address in the language of req, and without
 * req to the one in the default language. The history does not say which language an address was in.
 * @returns Array of redirect entries mapping old URLs to new URLs
 *
 * @example
 * ```typescript
 * import { getRedirectMap } from '@delmaredigital/payload-page-tree'
 *
 * const redirects = await getRedirectMap(payload, 'pages')
 * // Returns: [{ from: '/old-url', to: '/new-url' }, ...]
 *
 * // Use in Next.js middleware:
 * const redirect = redirects.find(r => r.from === pathname)
 * if (redirect) {
 *   return NextResponse.redirect(new URL(redirect.to, request.url), 301)
 * }
 * ```
 */
export async function getRedirectMap(
  payload: Payload,
  collection: string,
  options: ReadAccessOptions = {},
): Promise<RedirectEntry[]> {
  const config = (payload.collections?.[collection as CollectionSlug]?.config ?? {}) as { fields?: Field[]; flattenedFields?: Field[]; versions?: { drafts?: unknown } }
  const { versions, fields = [] } = config
  // Payload 4 keeps a status per language. A page is live when one of them is published.
  const { localization } = payload.config ?? {}
  const perLanguage = Boolean(versions?.drafts && localization && fields.some(({ name, localized }) => name === '_status' && localized))
  const requested = options.req?.locale
  const inLanguage = (value: unknown) => {
    if (!perLanguage || !localization || !value || typeof value !== 'object' || Array.isArray(value)) return value
    const values = value as Record<string, unknown>
    return values[requested ?? ''] ?? values[localization.defaultLocale]
  }

  const select = { slug: true, slugHistory: true, ...(versions?.drafts ? { _status: true } : {}) }
  const read = async (query: object) => {
    const { req } = options
    const asked = req && { locale: req.locale, fallbackLocale: req.fallbackLocale }
    try {
      const { docs } = await payload.find({
        ...readAccessOptions(options),
        collection: collection as CollectionSlug,
        select: select as never,
        limit: 0,
        pagination: false,
        depth: 0,
        ...query,
      })
      return docs as unknown as Record<string, unknown>[]
    } finally {
      // Payload changes the language of the request to that of the query
      if (req) Object.assign(req, asked)
    }
  }

  /**
   * MongoDB finds nothing when a query for all languages has a condition on a localized field, and a
   * read rule often has one: `_status` equals `published`. So ask once per language, and put the
   * answers together as Payload returns all languages.
   */
  const readEachLanguage = async (languages: string[]) => {
    const localized = new Set((config.flattenedFields ?? fields).filter((field) => field.localized).map(({ name }) => name))
    const pages = new Map<string, Record<string, unknown>>()
    for (const locale of languages) {
      for (const doc of await read({ locale, fallbackLocale: false })) {
        const page = pages.get(String(doc.id)) ?? { id: doc.id }
        for (const name of Object.keys(select)) {
          page[name] = localized.has(name) ? { ...(page[name] as object), [locale]: doc[name] } : doc[name]
        }
        pages.set(String(doc.id), page)
      }
    }
    return [...pages.values()]
  }

  // Every page and not only those with a history: another page can have an old address by now.
  // Pages without an address are skipped below.
  const ruled = readAccessOptions(options).overrideAccess === false
  const docs = !perLanguage || !localization
    ? await read({
        where: { slug: { exists: true } },
        ...(localization && requested === 'all' ? { locale: localization.defaultLocale } : {}),
      })
    : ruled && payload.db.name === 'mongoose'
      ? await readEachLanguage(localization.localeCodes)
      : await read({ locale: 'all' })
  const path = (slug: string) => (slug.startsWith('/') ? slug : `/${slug}`)
  const pages = docs.flatMap((page) => {
    const slug = inLanguage(page.slug) as string | undefined
    const status = page._status && typeof page._status === 'object' ? Object.values(page._status) : [page._status]
    // Without drafts there is no status, and every page is live
    const live = !page._status || status.includes('published')
    return slug ? [{ address: path(slug), live, history: (inLanguage(page.slugHistory) ?? []) as SlugHistoryEntry[] }] : []
  })
  const live = new Set(pages.filter((page) => page.live).map(({ address }) => address))

  // An address that a live page has now shows that page. When several pages had an
  // address, it leads to a live one if there is one, and then to the last that had it.
  const found = new Map<string, { to: string; live: boolean; changedAt: number }>()
  for (const page of pages) {
    for (const { slug, changedAt } of page.history) {
      const from = slug && path(slug)
      if (!from || from === page.address || live.has(from)) continue
      const entry = { to: page.address, live: page.live, changedAt: changedAt ? new Date(changedAt).getTime() : 0 }
      const other = found.get(from)
      if (!other || (entry.live !== other.live ? entry.live : entry.changedAt > other.changedAt)) found.set(from, entry)
    }
  }

  // A redirect never leads to another one, or two drafts that swapped addresses would go round in circles
  return [...found].filter(([, { to }]) => !found.has(to)).map(([from, { to }]) => ({ from, to }))
}

export default getRedirectMap
