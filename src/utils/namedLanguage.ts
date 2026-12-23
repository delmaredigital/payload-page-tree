import type { CollectionSlug, PayloadRequest, TypedLocale } from 'payload'

type Field = { name?: string; localized?: boolean; required?: boolean }

/** The language to work in: the one asked for or, if the document has no name in it, one that has. */
export function pickLanguage(req: PayloadRequest, names: unknown): string | undefined {
  const { localization } = req.payload.config ?? {}
  if (!localization) return
  const { defaultLocale, localeCodes } = localization
  const asked = req.locale && req.locale !== 'all' ? req.locale : defaultLocale
  if (!names || typeof names !== 'object') return asked
  return [asked, defaultLocale, ...localeCodes].find((locale) => (names as Record<string, unknown>)[locale]) ?? asked
}

const nameField = (req: PayloadRequest, collection: string, field: 'name' | 'title') =>
  (req.payload.config?.localization && (req.payload.collections[collection]?.config?.flattenedFields as Field[] | undefined)?.find(({ name }) => name === field)) || undefined

/** Whether a name is kept per language and required. Payload then refuses every change in a language without it. */
export function needsName(req: PayloadRequest, collection: string, field: 'name' | 'title'): boolean {
  const config = nameField(req, collection, field)
  return Boolean(config?.localized && config.required)
}

/** `{ locale }` for work on a document that may be written in another language than the one asked for. */
export async function namedLanguage(req: PayloadRequest, collection: string, id: string | number, field: 'name' | 'title') {
  if (!nameField(req, collection, field)?.localized) return {}
  const doc = await req.payload.db.findOne<Record<string, unknown> & { id: string | number }>({
    collection: collection as CollectionSlug,
    req,
    where: { id: { equals: id } },
  })
  return { locale: pickLanguage(req, doc?.[field]) as TypedLocale }
}
