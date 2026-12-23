import * as payload from 'payload'
import type { Access, CollectionConfig, Config, Field } from 'payload'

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

/** Payload 3's own default for its folder collection. */
const adminPanelUsers: Access = ({ req }) =>
  Boolean(req.user) && req.user?.collection === req.payload.config.admin.user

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
  const own = collections.find((collection) => collection.slug === slug)
  const parent = (own as { folders?: { parentFieldName?: string } } | undefined)?.folders?.parentFieldName
  if (own && parent !== FOLDER_FIELD) {
    throw new Error(
      `[payload-page-tree] Your "${slug}" collection must keep each folder's parent in "${FOLDER_FIELD}": ` +
      `set folders: { parentFieldName: '${FOLDER_FIELD}' } on it, or remove it and the plugin adds one.`
    )
  }
  config.collections = own
    ? collections.map((collection) => (collection === own ? (extend(own) as CollectionConfig) : collection))
    : [...collections, extend(newFolderCollection(slug)) as CollectionConfig]
}

/** Let a collection's documents be kept in folders. */
export function withFolderField(collection: CollectionConfig, slug: string): CollectionConfig {
  if (!createFolderField) return { ...collection, folders: true } as CollectionConfig

  // `folders: true` meant "kept in folders" on Payload 3. On Payload 4 it would
  // turn the pages themselves into folders.
  const { folders, ...rest } = collection as CollectionConfig & { folders?: unknown }
  const target = (folders === true ? rest : collection) as CollectionConfig

  // Payload 4 finds this field by its default name, then renames it after the
  // folder collection's `parentFieldName`: it is stored and read as `folder`.
  const field = createFolderField({ relationTo: slug })
  const exists = target.fields.some((other) => 'name' in other && 'name' in field && other.name === field.name)
  return exists ? target : { ...target, fields: [...target.fields, field] }
}
