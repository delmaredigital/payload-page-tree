import type { Config, CollectionConfig, Field, TextField, NumberField, ArrayField, PayloadHandler } from 'payload'
import type { PageTreePluginConfig } from './types.js'
import { createKeepOrderHook } from './utils/order.js'
import { createBuildSlugHook } from './hooks/buildSlugFromFolder.js'
import { createCascadeSlugPreflightHook, createCascadeSlugUpdatesHook } from './hooks/cascadeSlugUpdates.js'
import { configureFolders, FOLDER_FIELD, foldersAreCollections, refuseAnotherPayload, withFolderField } from './folders.js'
import { slugify } from './utils/getFolderPath.js'
import {
  createMoveHandler,
  createReorderHandler,
  createCreateHandler,
  createDeleteHandler,
  createDuplicateHandler,
  createStatusHandler,
  createRenameHandler,
  createRegenerateSlugsHandler,
  createMigrateHandler,
  createRedirectsHandler,
  createRestoreSlugHandler,
  createEditUrlHandler,
  createCheckSegmentHandler,
  createFolderImpactHandler,
} from './endpoints/treeOperations.js'
import { defaultPageTreeAccess, withPageTreeAccess } from './endpoints/access.js'

export type { PageTreePluginConfig, BuildSlugFn, BuildSlugArgs, PageTreeAccess, PageTreeAccessArgs } from './types.js'
export { defaultPageTreeAccess, withPageTreeAccess } from './endpoints/access.js'
export type { TreeNode, FolderDocument, PageDocument, SlugHistoryEntry, SlugChangeReason } from './types.js'
export { getFolderPath, slugify } from './utils/getFolderPath.js'
export { buildTreeStructure } from './utils/buildTree.js'
export type { BuildTreeOptions } from './utils/buildTree.js'
export { getRedirectMap } from './utils/redirectMap.js'
export { getFolderPages } from './utils/folderPages.js'
export type { FolderPage, FolderPagesOptions } from './utils/folderPages.js'
export type { ReadAccessOptions } from './utils/readAccess.js'
// Components are exported via /client and /rsc subpaths for proper import map resolution

/**
 * Payload Page Tree Plugin
 *
 * Extends Payload's built-in folders to auto-generate hierarchical URL slugs.
 * Folders define URL structure, pages pick a folder, and slugs are auto-generated.
 *
 * @example
 * ```ts
 * import { pageTreePlugin } from '@delmaredigital/payload-page-tree'
 *
 * export default buildConfig({
 *   plugins: [
 *     // Uses default collections: ['pages', 'posts']
 *     pageTreePlugin(),
 *   ],
 * })
 * ```
 */
export function pageTreePlugin(pluginOptions: PageTreePluginConfig = {}) {
  const {
    collections = ['pages', 'posts'],
    folderSlug = 'payload-folders',
    segmentFieldName = 'pathSegment',
    pageSegmentFieldName = 'pageSegment',
    disabled = false,
    buildSlug,
    adminView = {},
    customizeFolderCollection,
    access = defaultPageTreeAccess,
  } = pluginOptions

  const {
    enabled: adminViewEnabled = true,
    path: adminViewPath = '/page-tree',
    navLabel,
  } = adminView

  const folderFieldName = FOLDER_FIELD

  return (config: Config): Config => {
    // Even if disabled, we need to add fields to maintain schema consistency
    const shouldAddHooks = !disabled

    // Auto-filter collections to only include ones that actually exist in the config
    // This allows defaulting to ['pages', 'posts'] without errors if 'posts' doesn't exist
    const existingCollectionSlugs = new Set(
      (config.collections || []).map(c => c.slug)
    )
    const validCollections = collections.filter(slug => existingCollectionSlugs.has(slug))

    // Warn about missing collections - this usually means plugin order is wrong
    const missingCollections = collections.filter(slug => !existingCollectionSlugs.has(slug))
    if (missingCollections.length > 0) {
      console.warn(
        `[payload-page-tree] Collections not found: ${missingCollections.join(', ')}. ` +
        `If using payload-puck with autoGenerateCollection, ensure createPuckPlugin() runs BEFORE pageTreePlugin(). ` +
        `See: https://plugins.delmaredigital.com/docs/page-tree/guides/plugin-order`
      )
    }

    // If no valid collections, skip plugin setup but still add folder fields
    if (validCollections.length === 0) {
      console.warn('[payload-page-tree] No matching collections found. Plugin will only add folder fields.')
    }

    // Extend folders with pathSegment, sortOrder and the cascade hooks
    configureFolders(config, folderSlug, (collection) => {
      const existingFields = collection.fields || []

      // Add pathSegment field to folders
      const pathSegmentField: TextField = {
        name: segmentFieldName,
        label: 'Part of the URL',
        type: 'text',
        admin: {
          position: 'sidebar',
          description: 'For example "appeals" in /appeals/...',
        },
        hooks: {
          beforeValidate: [
            // Auto-slugify the segment
            ({ value, data }: { value?: string; data?: Record<string, unknown> }) => {
              if (value) return slugify(String(value))
              if (data?.name) return slugify(String(data.name))
              return value
            },
          ],
        },
      }

      // Add sortOrder field for tree ordering
      const sortOrderField: NumberField = {
        name: 'sortOrder',
        type: 'number',
        defaultValue: 0,
        admin: {
          hidden: true,
        },
      }

      // Create cascade hook for folder changes
      const cascadeHook = shouldAddHooks
        ? createCascadeSlugUpdatesHook({
            collections: validCollections,
            folderSlug,
            segmentFieldName,
            folderFieldName,
          })
        : undefined

      // Build the folder collection with plugin fields
      const folderCollection = {
        ...collection,
        fields: [...existingFields, pathSegmentField, sortOrderField],
        hooks: {
          ...collection.hooks,
          beforeChange: [
            ...(collection.hooks?.beforeChange || []),
            ...(cascadeHook ? [createCascadeSlugPreflightHook({
              collections: validCollections,
              folderSlug,
              segmentFieldName,
              folderFieldName,
            })] : []),
            ...(shouldAddHooks ? [createKeepOrderHook(folderSlug)] : []),
          ],
          afterChange: [
            ...(collection.hooks?.afterChange || []),
            ...(cascadeHook ? [cascadeHook] : []),
          ],
        },
      }

      // Apply custom folder collection modifications if provided
      // This allows adding org scoping, custom fields, or access control
      if (customizeFolderCollection) {
        return customizeFolderCollection(folderCollection as unknown as Parameters<typeof customizeFolderCollection>[0]) as typeof folderCollection
      }

      return folderCollection
    })

    refuseAnotherPayload(config, validCollections)

    // Process each collection that should have folder-based slugs
    if (config.collections) {
      config.collections = config.collections.map((collection) => {
        // Skip if this collection isn't in the validated list
        if (!validCollections.includes(collection.slug as string)) {
          return collection
        }

        // Enable folders on this collection
        const updatedCollection: CollectionConfig = { ...withFolderField(collection, folderSlug) }

        // Add pageSegment field
        const pageSegmentField: TextField = {
          name: pageSegmentFieldName,
          label: 'Last Part of the URL',
          type: 'text',
          admin: {
            position: 'sidebar',
            description: 'Left empty, it comes from the title',
          },
          hooks: {
            beforeValidate: [
              // Auto-slugify if provided, otherwise leave empty (will be generated from title)
              ({ value }: { value?: string }) => {
                if (value) return slugify(String(value))
                return value
              },
            ],
          },
        }

        // Add sortOrder field for tree ordering
        const pageSortOrderField: NumberField = {
          name: 'sortOrder',
          type: 'number',
          defaultValue: 0,
          admin: {
            hidden: true,
          },
        }

        // Add slugHistory field for audit trail (max 20 entries)
        const slugHistoryField: ArrayField = {
          name: 'slugHistory',
          label: 'Previous URLs',
          type: 'array',
          maxRows: 20,
          admin: {
            readOnly: true,
            position: 'sidebar',
            initCollapsed: true,
            components: { RowLabel: '@delmaredigital/payload-page-tree/client#SlugHistoryRowLabel' },
          },
          fields: [
            {
              name: 'slug',
              type: 'text',
              required: true,
            },
            {
              name: 'changedAt',
              type: 'date',
              required: true,
              admin: {
                date: {
                  displayFormat: 'MMM d, yyyy HH:mm',
                },
              },
            },
            {
              name: 'reason',
              type: 'select',
              options: [
                { label: 'Moved', value: 'move' },
                { label: 'Renamed', value: 'rename' },
                { label: 'Regenerated', value: 'regenerate' },
                { label: 'Restored', value: 'restore' },
                { label: 'Manual', value: 'manual' },
                { label: 'URL Edited', value: 'edit-url' },
              ],
            },
          ],
        }

        // Find and modify the slug field to be read-only
        const modifiedFields: Field[] = updatedCollection.fields.map((field) => {
          if ('name' in field && field.name === 'slug' && field.type === 'text') {
            const textField = field as TextField
            return {
              ...textField,
              admin: {
                ...textField.admin,
                readOnly: true,
                description: buildSlug
                  ? 'Set automatically'
                  : 'Comes from the folder and the last part of the URL below',
              },
            } satisfies TextField
          }
          return field
        })

        // The field that people can change goes right after the one it makes
        const slugIndex = modifiedFields.findIndex((field) => 'name' in field && field.name === 'slug')
        modifiedFields.splice(slugIndex < 0 ? modifiedFields.length : slugIndex + 1, 0, pageSegmentField)
        updatedCollection.fields = [...modifiedFields, pageSortOrderField, slugHistoryField]

        // Add beforeChange hook for slug generation
        if (shouldAddHooks) {
          const buildSlugHook = createBuildSlugHook({
            folderSlug,
            segmentFieldName,
            pageSegmentFieldName,
            folderFieldName,
            buildSlug,
          })

          updatedCollection.hooks = {
            ...updatedCollection.hooks,
            beforeChange: [...(updatedCollection.hooks?.beforeChange || []), buildSlugHook, createKeepOrderHook(collection.slug)],
          }
        }

        return updatedCollection
      })
    }

    // Store plugin config for admin view to access
    config.custom = {
      ...config.custom,
      pageTree: {
        collections: validCollections,
        folderSlug,
        segmentFieldName,
        pageSegmentFieldName,
        customUrls: Boolean(buildSlug),
      },
    }

    // Register admin view if enabled
    if (adminViewEnabled) {
      config.admin = {
        ...config.admin,
        components: {
          ...config.admin?.components,
          // Add nav link after existing nav links (client component)
          afterNavLinks: [
            ...(config.admin?.components?.afterNavLinks || []),
            {
              path: '@delmaredigital/payload-page-tree/client#PageTreeNavLink',
              clientProps: { navLabel, viewPath: adminViewPath },
            },
          ],
          // Add custom view (server component)
          views: {
            ...config.admin?.components?.views,
            pageTree: {
              // The admin template moved to another package in Payload 4
              Component: `@delmaredigital/payload-page-tree/rsc${foldersAreCollections ? '/payload-4' : ''}#PageTreeView`,
              path: adminViewPath as `/${string}`,
            },
          },
        },
      }
    }

    // Register API endpoints for tree operations
    const endpointOptions = { collections: validCollections, folderSlug, segmentFieldName, pageSegmentFieldName, buildSlug }
    const guard = (handler: PayloadHandler) => withPageTreeAccess(handler, access)
    config.endpoints = [
      ...(config.endpoints || []),
      {
        path: '/page-tree/move',
        method: 'post',
        handler: guard(createMoveHandler(endpointOptions)),
      },
      {
        path: '/page-tree/reorder',
        method: 'post',
        handler: guard(createReorderHandler(endpointOptions)),
      },
      {
        path: '/page-tree/create',
        method: 'post',
        handler: guard(createCreateHandler(endpointOptions)),
      },
      {
        path: '/page-tree/delete',
        method: 'delete',
        handler: guard(createDeleteHandler(endpointOptions)),
      },
      {
        path: '/page-tree/duplicate',
        method: 'post',
        handler: guard(createDuplicateHandler(endpointOptions)),
      },
      {
        path: '/page-tree/status',
        method: 'post',
        handler: guard(createStatusHandler(endpointOptions)),
      },
      {
        path: '/page-tree/rename',
        method: 'post',
        handler: guard(createRenameHandler(endpointOptions)),
      },
      {
        path: '/page-tree/regenerate-slugs',
        method: 'post',
        handler: guard(createRegenerateSlugsHandler(endpointOptions)),
      },
      {
        path: '/page-tree/migrate',
        method: 'post',
        handler: guard(createMigrateHandler(endpointOptions)),
      },
      {
        path: '/page-tree/redirects',
        method: 'get',
        handler: guard(createRedirectsHandler(endpointOptions)),
      },
      {
        path: '/page-tree/restore-slug',
        method: 'post',
        handler: guard(createRestoreSlugHandler(endpointOptions)),
      },
      {
        path: '/page-tree/edit-url',
        method: 'post',
        handler: guard(createEditUrlHandler(endpointOptions)),
      },
      {
        path: '/page-tree/check-segment',
        method: 'get',
        handler: guard(createCheckSegmentHandler(endpointOptions)),
      },
      {
        path: '/page-tree/folder-impact',
        method: 'get',
        handler: guard(createFolderImpactHandler(endpointOptions)),
      },
    ]

    return config
  }
}

export default pageTreePlugin
