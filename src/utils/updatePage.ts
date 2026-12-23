import { appendVersionToQueryKey, commitTransaction, deepCopyObjectSimple, Forbidden, initTransaction, killTransaction } from 'payload'
import type { CollectionSlug, PayloadRequest, TypedLocale, TypeWithID, TypeWithVersion, Where } from 'payload'
import { foldersAreCollections } from '../folders.js'
import { holdPage } from './holdPage.js'
import { namedLanguage, needsName, pickLanguage } from './namedLanguage.js'

type Data = Record<string, unknown>
/** Payload keeps one status per page, or one per language. */
type Status = string | Record<string, string> | null | undefined
type Version = TypeWithVersion<Data & { _status?: Status }> & {
  autosave?: boolean
  /** Payload 3 keeps the other languages in a hidden draft when one language is published. */
  snapshot?: boolean
}

/** Whether a page has this status, in some language. */
const has = (status: Status, value: string) =>
  status && typeof status === 'object' ? Object.values(status).includes(value) : status === value

interface PageUpdate {
  collection: string
  id: string | number
  /** The fields to change, or a function that works them out from the live page or its newest version. */
  data: Data | ((base: 'live' | 'newest') => Promise<Data>)
  context?: Data
  trash?: boolean
  /** Whose rights apply: `userRead(req)`, or `cascadeAccess(req)` for the pages of a changed folder. */
  access: { req?: PayloadRequest; overrideAccess: boolean }
}

/**
 * Whether a page is live, in some language, while its newest version is a draft.
 *
 * With a status per language, Payload 4 marks every language a draft when a field
 * changes that all of them share. Payload 3, where this is an experiment, marks only
 * the language of the editor, so there a draft in any language counts.
 */
function hasNewerDraft(live: Status, newest: Status): boolean {
  if (foldersAreCollections && live && newest && typeof live === 'object' && typeof newest === 'object') {
    return Object.keys(live).some((locale) => live[locale] === 'published' && newest[locale] === 'draft')
  }
  return has(live, 'published') && has(newest, 'draft')
}

/**
 * Change a few fields of a page and nothing else.
 *
 * Payload builds every update on the newest version. For a published page with
 * a newer draft, a plain update would put the draft's content on the live page
 * and take it offline. There the change is saved twice: to the live page, which
 * stays published, and to the draft, which stays the newest version.
 */
export async function updatePage(req: PayloadRequest, { collection: slug, id, data, context, trash, access }: PageUpdate): Promise<void> {
  const { db } = req.payload
  const collection = slug as CollectionSlug
  const config = req.payload.collections[slug]?.config
  // Saving "all" languages would also set the status of all of them.
  const { localization } = req.payload.config ?? {}
  let locale = req.locale === 'all' && localization ? localization.defaultLocale : req.locale
  // Moving a page that was only written in Spanish must not ask for its English title.
  const anyLanguage = !(typeof data === 'object' && 'title' in data) && needsName(req, slug, 'title')
  const save = async (base: 'live' | 'newest', { draft = false, autosave = false, liveSlug }: { draft?: boolean; autosave?: boolean; liveSlug?: unknown } = {}) => {
    const requested = req.locale
    if (locale !== requested && anyLanguage) req.locale = locale
    try {
      await req.payload.update({
        collection,
        id,
        data: typeof data === 'function' ? await data(base) : data,
        ...(draft ? { draft, autosave } : {}),
        // Always set: Payload keeps the context of one update for the next one on the same request
        context: { ...context, livePage: { id, slug: liveSlug } },
        ...(trash ? { trash } : {}),
        ...(locale !== requested ? { locale: locale as TypedLocale } : {}),
        ...access,
      })
    } finally {
      req.locale = requested
    }
  }

  if (!config?.versions || !config.versions.drafts) {
    if (anyLanguage) locale = (await namedLanguage(req, slug, id, 'title')).locale ?? locale
    return save('live')
  }

  const ownsTransaction = await initTransaction(req)
  // Without transaction support Payload can leave an empty ID behind.
  if (!(await req.transactionID)) delete req.transactionID
  const inTransaction = Boolean(req.transactionID)

  // Below, the versions are read and marked directly, as Payload itself does. Access is checked by both saves.
  const findVersions = async (where: Where, language?: string) => {
    const { docs } = await db.findVersions<Version['version']>({
      collection,
      limit: 0,
      ...(language ? { locale: language } : {}),
      pagination: false,
      req,
      sort: '-updatedAt',
      where: { and: [{ parent: { equals: id } }, where] },
    })
    return docs as Version[]
  }
  /** Payload marks one version as the latest, or more when it saved them in the same moment. */
  const findLatest = () => findVersions({ latest: { equals: true } })
  /** Writes only these columns, so that text an editor saves at the same time is never overwritten. */
  const mark = (version: Version, latest: boolean, updatedAt = version.updatedAt) =>
    db.updateVersion({ collection, id: version.id, req, versionData: { latest, updatedAt } as TypeWithVersion<Data & TypeWithID> })
  const findLive = () => db.findOne<Version['version'] & TypeWithID>({ collection, req, where: { id: { equals: id } } })

  try {
    const asked = Date.now()
    // Changes to one page take turns: a second one waits here until the first is
    // saved. Without a transaction there is nothing to hold the page with.
    if (inTransaction) await holdPage(req, slug, id)
    const live = await findLive()
    let [draft] = await findLatest()
    if (anyLanguage) locale = (pickLanguage(req, live?.title) as typeof locale) ?? locale
    // What we save gets the time of this request, not the time it was saved. What an editor
    // saved while waiting for us is then newer, and stays the newest version. That save can
    // have begun just before this request, so take a second off, but never go back in time.
    const after = (date: unknown) => (date ? new Date(date as string).getTime() + 1 : 0)
    let time = Math.max(asked - 1000, after(live?.updatedAt), after(draft?.updatedAt))
    /** The admin only offers to publish a draft that is newer than the live page. */
    const dateLivePage = async () => {
      const saved = inTransaction && config.timestamps !== false && (await findLive())
      // The whole page: before Payload 3.48 an update of one column emptied every array and block field.
      if (saved && has(saved._status, 'published')) {
        await db.updateOne({ collection, id, req, data: { ...saved, updatedAt: new Date(time++).toISOString() } })
      }
    }
    const dateNewVersions = async () => {
      // Without a transaction they could be an editor's
      if (!inTransaction) return
      // Payload saves two at once when it keeps the other languages in a hidden draft
      const added = await findVersions({ updatedAt: { greater_than_equal: new Date(time).toISOString() } })
      for (const version of added.reverse()) await mark(version, Boolean(version.latest), new Date(time++).toISOString())
    }

    if (!draft || !hasNewerDraft(live?._status, draft.version._status)) {
      await save('newest')
      await dateLivePage()
      await dateNewVersions()
    } else {
      // Where the rules do not allow the draft, Payload would save a copy of the live page over it.
      const args = { id, slug: collection, data: typeof data === 'function' ? {} : data, req }
      const allowed = access.overrideAccess || (await config.access.update(args))
      // A rule can name a localized field, such as the status on Payload 4. Without the language it would match any page.
      const theirs = typeof allowed !== 'object' || (await findVersions({ and: [{ id: { equals: draft.id } }, appendVersionToQueryKey(allowed)] }, locale ?? undefined)).length
      if (!allowed || !theirs) {
        throw new Forbidden(req.t)
      }

      const unmarkLatest = async () => {
        const versions = await findLatest()
        for (const version of versions) await mark(version, false)
        return versions
      }
      /** Make the draft the newest version again, after the live page was saved or could not be. */
      const putBack = async (updatedAt?: string) => {
        await unmarkLatest()
        const [kept] = await findVersions({ id: { equals: draft.id } })
        if (kept) return mark(kept, true, updatedAt)
        // Saving the live page removed the draft, because `maxPerDoc` allows no more versions.
        await db.createVersion({
          autosave: Boolean(draft.autosave),
          collectionSlug: collection,
          createdAt: draft.createdAt,
          parent: draft.parent,
          req,
          updatedAt: updatedAt ?? draft.updatedAt,
          versionData: deepCopyObjectSimple(draft.version),
        })
      }

      // While no version is marked as the latest, Payload builds the update on the live page.
      const [newest = draft] = await unmarkLatest()
      // From here a transaction holds the draft. Take what an editor may have saved in it just before.
      ;[draft = newest] = await findVersions({ id: { equals: newest.id } })
      try {
        await save('live')
        await dateLivePage()
        await dateNewVersions()
        // An autosaved draft is saved in place, as the editor does. Payload looks for it by date.
        const autosave = Boolean(draft.autosave)
        await putBack(autosave ? new Date(inTransaction ? time++ : Date.now() + 1).toISOString() : undefined)
        await save('newest', { draft: true, autosave, liveSlug: (await findLive())?.slug })
        await dateNewVersions()
      } catch (error) {
        // A transaction undoes everything. Without one, a saved live page stays as it is,
        // published, and the draft is given the later date so that it is still the newest.
        if (!inTransaction) {
          const [newest] = await findLatest()
          const now = new Date().toISOString()
          if (newest && hasNewerDraft(live?._status, newest.version._status)) await mark(newest, true, now)
          else await putBack(newest ? now : undefined)
        }
        throw error
      }

      // The new draft is a draft in every language, and never hidden. Keep it as the one before it was.
      const { snapshot, version: { _status } } = draft
      if (snapshot || typeof _status === 'object') {
        const [saved] = await findLatest()
        if (saved) {
          // A whole version: the database adapters cannot write part of a localized one. They also change what they are given.
          const { id: versionID, ...versionData } = deepCopyObjectSimple({ ...saved, ...(snapshot ? { snapshot } : {}), version: { ...saved.version, _status } })
          await db.updateVersion({ collection, id: versionID, req, versionData })
        }
      }
    }
    if (ownsTransaction) await commitTransaction(req)
  } catch (error) {
    if (ownsTransaction) await killTransaction(req)
    throw error
  }
}
