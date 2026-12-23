import { commitTransaction, deepCopyObjectSimple, initTransaction, killTransaction } from 'payload'
import type { CollectionSlug, PayloadRequest, TypeWithID, TypeWithVersion } from 'payload'

type Data = Record<string, unknown>
/** Payload keeps one status per page, or one per language. */
type Status = string | Record<string, string> | null | undefined
type Version = TypeWithVersion<Data & { _status?: Status }> & {
  autosave?: boolean
  /** Payload 3 keeps the other languages in a hidden draft when one language is published. */
  snapshot?: boolean
}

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

/** Whether a page is live, in some language, while its newest version is a draft there. */
function hasNewerDraft(live: Status, newest: Status): boolean {
  if (live && newest && typeof live === 'object' && typeof newest === 'object') {
    return Object.keys(live).some((locale) => live[locale] === 'published' && newest[locale] === 'draft')
  }
  return live === 'published' && newest === 'draft'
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
  const save = async (base: 'live' | 'newest', draft = false) => {
    await req.payload.update({
      collection,
      id,
      data: typeof data === 'function' ? await data(base) : data,
      ...(draft ? { draft } : {}),
      ...(context ? { context } : {}),
      ...(trash ? { trash } : {}),
      ...access,
    })
  }

  const versions = req.payload.collections[slug]?.config.versions
  if (!versions || !versions.drafts) return save('live')

  const ownsTransaction = await initTransaction(req)
  // Without transaction support Payload can leave an empty ID behind.
  if (!(await req.transactionID)) delete req.transactionID
  const inTransaction = Boolean(req.transactionID)

  // Below, the versions are read and marked directly, as Payload itself does. Access is checked by both saves.
  const findVersions = async (field: 'id' | 'latest', value: unknown) => {
    const { docs } = await db.findVersions<Version['version']>({
      collection,
      limit: 0,
      pagination: false,
      req,
      sort: '-updatedAt',
      where: { and: [{ parent: { equals: id } }, { [field]: { equals: value } }] },
    })
    return docs as Version[]
  }
  /** Payload marks one version as the latest, or two when it saved both in the same moment. */
  const findLatest = () => findVersions('latest', true)
  const changeVersion = async (version: Version, change: Partial<Version>) => {
    // Whole versions only: the database adapters do not support partial ones. They also change what they are given.
    const { id: versionID, ...versionData } = deepCopyObjectSimple({ ...version, ...change })
    await db.updateVersion({ collection, id: versionID, req, versionData })
  }

  try {
    const live = await db.findOne<Version['version'] & TypeWithID>({ collection, req, where: { id: { equals: id } } })
    const [draft] = await findLatest()

    if (!draft || !hasNewerDraft(live?._status, draft.version._status)) {
      await save('newest')
    } else {
      const unmarkLatest = async () => {
        for (const version of await findLatest()) await changeVersion(version, { latest: false })
      }
      /** Make the draft the newest version again, after the live page was saved or could not be. */
      const putBack = async (updatedAt = draft.updatedAt) => {
        await unmarkLatest()
        if ((await findVersions('id', draft.id)).length) return changeVersion(draft, { latest: true, updatedAt })
        // Saving the live page removed the draft, because `maxPerDoc` allows no more versions.
        await db.createVersion({
          autosave: Boolean(draft.autosave),
          collectionSlug: collection,
          createdAt: draft.createdAt,
          parent: draft.parent,
          req,
          updatedAt,
          versionData: deepCopyObjectSimple(draft.version),
        })
      }

      // While no version is marked as the latest, Payload builds the update on the live page.
      await unmarkLatest()
      try {
        await save('live')
        await putBack()
        await save('newest', true)
      } catch (error) {
        // A transaction undoes everything. Without one, a saved live page stays as it is,
        // published, and the draft is given the later date so that it is still the newest.
        if (!inTransaction) {
          const [newest] = await findLatest()
          const now = new Date().toISOString()
          if (newest && hasNewerDraft(live?._status, newest.version._status)) await changeVersion(newest, { updatedAt: now })
          else await putBack(newest ? now : undefined)
        }
        throw error
      }

      // The new draft is a draft in every language, and never hidden. Keep it as the one before it was.
      const { snapshot, version: { _status } } = draft
      if (snapshot || typeof _status === 'object') {
        const [saved] = await findLatest()
        if (saved) await changeVersion(saved, { ...(snapshot ? { snapshot } : {}), version: { ...saved.version, _status } })
      }
    }
    if (ownsTransaction) await commitTransaction(req)
  } catch (error) {
    if (ownsTransaction) await killTransaction(req)
    throw error
  }
}
