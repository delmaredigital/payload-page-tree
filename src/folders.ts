import * as payload from 'payload'
import type { Access, CollectionBeforeValidateHook, CollectionConfig, CollectionSlug, Config, Field } from 'payload'

/**
 * Where folders come from, on each major.
 *
 * Payload 3 has one folder collection, switched on by `config.folders`, and adds
 * a `folder` field to every collection with `folders: true`.
 *
 * Payload 4 removed both. There a folder collection is an ordinary collection
 * marked with `folders`, and documents point to it with `createFolderField()`.
 * The plugin registers that collection itself, under Payload 3's names (the
 * `payload-folders` collection, its `folder` parent and `folderType`), so a site
 * keeps its folders when it upgrades, and gets Payload 4's own folder screens.
 */

type CreateFolderField = (options: { relationTo: string }) => Field

/**
 * Payload 4's field helper. Payload 3 has none, which is how the majors are told
 * apart. `Reflect.get`, so a bundler does not report the missing export there.
 */
const createFolderField = Reflect.get(payload, 'createFolderField') as CreateFolderField | undefined

/** True on Payload 4, where folders are collections in the config. */
export const foldersAreCollections = typeof createFolderField === 'function'

export const FOLDER_FIELD = 'folder'

type FolderCollection = Omit<CollectionConfig, 'trash'>
export type ExtendFolderCollection = (collection: FolderCollection) => FolderCollection

interface Payload3Folders {
  collectionOverrides?: ((args: { collection: FolderCollection }) => FolderCollection | Promise<FolderCollection>)[]
}

/**
 * Who may use folders when the site sets no access of its own: people who can sign
 * in to the admin panel. The same default as Payload 3.95 and later; before
 * that, any signed-in user, of any collection, could read and change folders.
 */
const adminPanelUsers: Access = ({ req }) =>
  Boolean(req.user) && req.user?.collection === req.payload.config.admin.user

/**
 * Payload 3's folder field takes a folder's id as text on databases that number
 * their ids; Payload 4 refuses it. The tree, and any editor that keeps the id in
 * a form, sends text.
 */
function acceptTextFolderIds(slug: string): CollectionBeforeValidateHook {
  return ({ data, req }) => {
    const id = data?.[FOLDER_FIELD]
    if (typeof id !== 'string' || id.trim() === '' || Number.isNaN(Number(id))) return data
    const type = req.payload.collections[slug as CollectionSlug]?.customIDType ?? req.payload.db.defaultIDType
    return type === 'number' ? { ...data, [FOLDER_FIELD]: Number(id) } : data
  }
}

function withTextFolderIds<T extends Pick<CollectionConfig, 'hooks'>>(collection: T, slug: string): T {
  const { hooks } = collection
  return { ...collection, hooks: { ...hooks, beforeValidate: [...(hooks?.beforeValidate || []), acceptTextFolderIds(slug)] } }
}

function newFolderCollection(slug: string): CollectionConfig {
  return {
    slug,
    labels: { singular: 'Folder', plural: 'Folders' },
    access: {
      create: adminPanelUsers,
      delete: adminPanelUsers,
      read: adminPanelUsers,
      readVersions: adminPanelUsers,
      update: adminPanelUsers,
    },
    admin: { useAsTitle: 'name' },
    fields: [{ name: 'name', type: 'text', index: true, required: true }],
    folders: { parentFieldName: FOLDER_FIELD, collectionSpecific: { fieldName: 'folderType' } },
    typescript: { interface: 'FolderInterface' },
  } as unknown as CollectionConfig
}

const MULTI_TENANT = '@payloadcms/plugin-multi-tenant'

/**
 * On Payload 4 the multi-tenant plugin only limits collections that exist when it
 * runs. Listed before this plugin it leaves folders open to every tenant, though
 * the site asked for the opposite. On Payload 3 it hooked into `config.folders`,
 * where the order made no difference.
 */
function refuseTenantsWithoutFolders(config: Config, slug: string): void {
  const plugins = (config.plugins || []) as { slug?: string; options?: { collections?: Record<string, unknown> } }[]
  const tenants = plugins.find((plugin) => plugin.slug === MULTI_TENANT)
  const alreadyRan = JSON.stringify(config.admin?.components?.providers ?? []).includes(MULTI_TENANT)
  const exists = config.collections?.some((collection) => collection.slug === slug)
  if (tenants?.options?.collections?.[slug] && alreadyRan && !exists) {
    throw new Error(
      `[payload-page-tree] On Payload 4, put multiTenantPlugin() after pageTreePlugin() in \`plugins\`. ` +
      `In this order "${slug}" gets no tenant, and everyone could use the folders of every tenant.`
    )
  }
}

/**
 * Stop a site whose Payload is not the one this plugin loaded, such as in an npm
 * workspace where a Payload 3 app and a Payload 4 app share one copy of it. The
 * folders are then set up for the wrong major: the site would start, with other
 * columns and no usable folders. Payload asks for the database adapter before it
 * connects, so nothing has been written yet.
 */
export function refuseAnotherPayload(config: Config, collections: string[]): void {
  const db = config.db
  if (!db?.init) return
  config.db = {
    ...db,
    init: (args) => {
      const site = args.payload.config
      const { folders } = site as { folders?: { fieldName?: string } | false }
      const field = (folders && folders.fieldName) || FOLDER_FIELD
      const wrong = site.collections.find(({ slug, flattenedFields }) =>
        collections.includes(slug) && !flattenedFields.some((other) => other.name === field))
      if (wrong) {
        throw new Error(
          `[payload-page-tree] "${wrong.slug}" has no "${field}" field, because this plugin loaded another version of Payload ` +
          `(${foldersAreCollections ? '4' : '3'}) than your site runs on. If several apps share one node_modules, ` +
          'give each app its own copy of the plugin. Nothing was written to the database.'
        )
      }
      return db.init(args)
    },
  }
}

/** Turn on folders and extend the folder collection with the plugin's fields and hooks. */
export function configureFolders(config: Config, slug: string, extend: ExtendFolderCollection): void {
  if (!foldersAreCollections) {
    const target = config as { folders?: Payload3Folders | false }
    const existing = target.folders && typeof target.folders === 'object' ? target.folders : {}
    target.folders = {
      ...existing,
      collectionOverrides: [...(existing.collectionOverrides || []), ({ collection }) => extend(collection)],
    }
    return
  }

  // Payload 4 ignores `config.folders`. Overrides there may restrict who sees which
  // folders, so refuse to start without them instead of opening the folders up.
  if ((config as { folders?: Payload3Folders }).folders?.collectionOverrides?.length) {
    throw new Error(
      '[payload-page-tree] Payload 4 has no `folders.collectionOverrides`. ' +
      "Move your changes to the plugin's `customizeFolderCollection` option."
    )
  }

  const collections = config.collections || []
  refuseTenantsWithoutFolders(config, slug)
  const own = collections.find((collection) => collection.slug === slug)
  const parent = (own as { folders?: { parentFieldName?: string } } | undefined)?.folders?.parentFieldName
  if (own && parent !== FOLDER_FIELD) {
    throw new Error(
      `[payload-page-tree] Your "${slug}" collection must keep each folder's parent in "${FOLDER_FIELD}": ` +
      `set folders: { parentFieldName: '${FOLDER_FIELD}' } on it, or remove it and the plugin adds one.`
    )
  }
  const folders = extend(withTextFolderIds(own ?? newFolderCollection(slug), slug)) as CollectionConfig
  config.collections = own
    ? collections.map((collection) => (collection === own ? folders : collection))
    : [...collections, folders]
}

/** Let a collection's documents be kept in folders. */
export function withFolderField(collection: CollectionConfig, slug: string): CollectionConfig {
  if (!createFolderField) return { ...collection, folders: true } as CollectionConfig

  // `folders: true` meant "kept in folders" on Payload 3. On Payload 4 it would
  // turn the pages themselves into folders.
  const { folders, ...rest } = collection as CollectionConfig & { folders?: unknown }
  const target = withTextFolderIds((folders === true ? rest : collection) as CollectionConfig, slug)

  // Payload 4 finds this field by its default name, then renames it after the
  // folder collection's `parentFieldName`: it is stored and read as `folder`.
  const field = createFolderField({ relationTo: slug })
  const exists = target.fields.some((other) => 'name' in other && 'name' in field && other.name === field.name)
  return exists ? target : { ...target, fields: [...target.fields, field] }
}
