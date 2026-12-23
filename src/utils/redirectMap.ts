import type { Payload, CollectionSlug } from 'payload'
import type { SlugHistoryEntry } from '../types.js'
import { readAccessOptions, type ReadAccessOptions } from './readAccess.js'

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
  const { fields = [], versions } = (payload.collections?.[collection as CollectionSlug]?.config ?? {}) as { fields?: { name?: string; localized?: boolean }[]; versions?: { drafts?: unknown } }
  // Payload 4 keeps a status per language. A page is live when one of them is published.
  const { localization } = payload.config ?? {}
  const perLanguage = Boolean(versions?.drafts && localization && fields.some(({ name, localized }) => name === '_status' && localized))
  const requested = options.req?.locale
  const inLanguage = (value: unknown) => {
    if (!perLanguage || !localization || !value || typeof value !== 'object' || Array.isArray(value)) return value
    const values = value as Record<string, unknown>
    return values[requested ?? ''] ?? values[localization.defaultLocale]
  }

  // Every page and not only those with a history: another page can have an old address by now
  const { docs } = await payload.find({
    ...readAccessOptions(options),
    collection: collection as CollectionSlug,
    where: { slug: { exists: true } },
    select: { slug: true, slugHistory: true, ...(versions?.drafts ? { _status: true } : {}) } as never,
    ...(perLanguage ? { locale: 'all' as never } : {}),
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const path = (slug: string) => (slug.startsWith('/') ? slug : `/${slug}`)
  const pages = (docs as unknown as Record<string, unknown>[]).flatMap((page) => {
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
