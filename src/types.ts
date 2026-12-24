import type { PayloadRequest } from 'payload'

/**
 * Arguments passed to the custom slug builder function
 */
export interface BuildSlugArgs {
  /** Full folder path (e.g., "appeals/2024"), or an empty string at root */
  folderPath: string
  /** The page's own URL segment */
  pageSegment: string
  /** The document data being saved */
  doc: Record<string, unknown>
  /** Whether this is a create or update operation */
  operation: 'create' | 'update'
}

/**
 * Custom slug builder function.
 * Return the desired slug string. Can be async.
 *
 * @example
 * ```ts
 * // Flat slugs (ignore folder hierarchy)
 * buildSlug: ({ pageSegment }) => pageSegment
 *
 * // Random IDs
 * buildSlug: ({ doc }) => doc.customId as string || nanoid()
 * ```
 */
export type BuildSlugFn = (args: BuildSlugArgs) => string | Promise<string>

export interface PageTreePluginConfig {
  /**
   * Gate for the `/api/page-tree/*` endpoints (move, create, delete, rename,
   * publish, regenerate slugs, and so on).
   *
   * Runs before every tree endpoint. Return `false` to deny: the request gets
   * a `401` when there is no user and a `403` otherwise. Independently of this
   * gate, document reads for user operations and user writes enforce collection
   * access rules, including cascade writes. Slug ancestry, cascade inventories,
   * URL availability, and impact summaries use trusted access within the same
   * request to keep stored paths consistent. Cascades preflight descendant READ
   * access; server calls without a user retain trusted cascade writes.
   *
   * @default ({ req }) => Boolean(req.user)
   * @example
   * ```ts
   * // Admins only
   * access: ({ req }) => req.user?.role === 'admin'
   * ```
   */
  access?: PageTreeAccess

  /**
   * Collections to add folder-based slugs to
   * @default ['pages', 'posts']
   * @example ['pages', 'posts', 'articles']
   */
  collections?: string[]

  /**
   * Custom slug for the folders collection
   * @default 'payload-folders'
   */
  folderSlug?: string

  /**
   * Field name for the URL path segment on folders
   * @default 'pathSegment'
   */
  segmentFieldName?: string

  /**
   * Field name for the page's own URL segment
   * @default 'pageSegment'
   */
  pageSegmentFieldName?: string

  /**
   * Disable the plugin while preserving schema for migrations
   * @default false
   */
  disabled?: boolean

  /**
   * Custom slug builder function.
   * When provided, replaces the default `folderPath/pageSegment` concatenation.
   * Receives folder path, page segment, document data, and operation type.
   *
   * @example
   * ```ts
   * // Flat slugs — tree is organizational only
   * buildSlug: ({ pageSegment }) => pageSegment
   * ```
   */
  buildSlug?: BuildSlugFn

  /**
   * Admin view configuration
   */
  adminView?: {
    /**
     * Enable the Page Tree admin view
     * @default true
     */
    enabled?: boolean
    /**
     * Label of a navigation group for the Page Tree link.
     * Without one the link stands by itself.
     */
    navLabel?: string
    /**
     * Path for the Page Tree view
     * @default '/page-tree'
     */
    path?: string
  }

  /**
   * Customize the folders collection.
   * Use this to add organization scoping, custom fields, or access control.
   * Called after the plugin adds its own fields (pathSegment, sortOrder).
   *
   * **Note:** If adding organization scoping to an existing app that already
   * has folders, you'll need to migrate existing folder data to assign them
   * to organizations.
   *
   * @example
   * // Add organization scoping
   * import { orgScopedAccess, createOrganizationField } from './access/organization'
   *
   * pageTreePlugin({
   *   customizeFolderCollection: (collection) => ({
   *     ...collection,
   *     access: orgScopedAccess,
   *     fields: [...collection.fields, createOrganizationField()],
   *   }),
   * })
   */
  customizeFolderCollection?: CustomizeFolderCollection
}

/**
 * Callback to customize the folders collection.
 * Receives the collection config after the plugin has added its fields.
 * Must return a valid collection config.
 */
export type CustomizeFolderCollection = (
  collection: FolderCollectionInput
) => FolderCollectionInput

/**
 * Folder collection config type - uses generic record to avoid
 * tight coupling to specific Payload versions.
 */
export type FolderCollectionInput = Record<string, unknown> & {
  slug: string
  fields: unknown[]
}

/**
 * Tree node for displaying folders and pages (react-arborist compatible)
 */
export interface TreeNode {
  /** Unique ID for react-arborist (prefixed: 'folder-1' or 'page-1') */
  id: string
  /** Raw database ID without prefix (for API calls) */
  rawId?: string
  type: 'folder' | 'page'
  name: string
  slug?: string
  /** Its own part of the URL, of a folder or a page */
  pathSegment?: string
  status?: 'draft' | 'published'
  children: TreeNode[]
  pageCount: number
  folderId?: string | null
  sortOrder: number
  collection?: string
  /** Audit trail of previous slugs (pages only) */
  slugHistory?: SlugHistoryEntry[]
}

/**
 * Slug change reason for audit trail
 */
export type SlugChangeReason = 'move' | 'rename' | 'regenerate' | 'restore' | 'manual' | 'edit-url'

/**
 * Entry in the slug history audit trail
 */
export interface SlugHistoryEntry {
  /** The previous slug value */
  slug: string
  /** When this slug was replaced */
  changedAt: Date | string
  /** Why the slug was changed */
  reason?: SlugChangeReason
}

/**
 * Page document with minimal fields for tree view
 */
export interface PageDocument {
  id: number | string
  title?: string
  slug?: string
  folder?: number | string | FolderDocument | null
  _status?: 'draft' | 'published'
  sortOrder?: number
  /** Audit trail of previous slugs (max 20 entries) */
  slugHistory?: SlugHistoryEntry[]
}

export interface FolderDocument {
  id: number | string
  name: string
  pathSegment?: string
  folder?: number | string | FolderDocument | null
  sortOrder?: number
  /**
   * Restrict which collection types can be added to this folder.
   * If null/undefined/empty, all collections are allowed.
   */
  folderType?: string[] | null
}

/**
 * Move operation payload
 */
export interface MovePayload {
  type: 'page' | 'folder'
  /** Optional page collection; omitted for legacy callers. */
  collection?: string
  id: string
  newParentId: string | null
  /** What `newParentId` is the ID of. Only a folder can be a parent; omitted for legacy callers. */
  newParentType?: 'folder'
  /** The neighbor it goes in front of or behind. Without one it goes to the end. */
  before?: TreeItemRef
  after?: TreeItemRef
  /** The language of the names on screen, which is the order of pages that were never moved. */
  locale?: string
  /** From tabs that were opened before 0.6.0: the row it goes to, counted as that tab shows them. */
  newIndex?: number
}

/** A page or folder in the tree, by its own ID and collection. */
export interface TreeItemRef {
  type: 'page' | 'folder'
  /** Required for a page. */
  collection?: string
  id: string
}

/**
 * Reorder operation payload
 */
export interface ReorderPayload {
  type: 'page' | 'folder'
  /** Optional page collection shared by the batch; omitted for legacy callers. */
  collection?: string
  items: Array<{ id: string; sortOrder: number }>
}

/**
 * Create operation payload
 */
export interface CreatePayload {
  type: 'page' | 'folder'
  parentId: string | null
  name: string
  collection?: string
}

/**
 * Context menu action types
 */
export type ContextMenuAction =
  | 'edit'
  | 'editInNewTab'
  | 'editInPayload'
  | 'rename'
  | 'duplicate'
  | 'delete'
  | 'newPage'
  | 'newFolder'
  | 'viewOnSite'
  | 'copySlug'
  | 'publish'
  | 'unpublish'
  | 'expandAll'
  | 'collapseAll'
  | 'regenerateSlugs'
  | 'urlHistory'
  | 'moveTo'
  | 'editUrl'

/**
 * Arguments passed to the plugin's endpoint access gate.
 */
export interface PageTreeAccessArgs {
  req: PayloadRequest
}

/**
 * Endpoint access gate for the `/api/page-tree/*` endpoints.
 * Return `true` to allow the request. Can be async.
 */
export type PageTreeAccess = (args: PageTreeAccessArgs) => boolean | Promise<boolean>
