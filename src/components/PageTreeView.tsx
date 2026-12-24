import { userRead } from '../utils/readAccess.js'
import type { ComponentType, ReactNode } from 'react'
import type { AdminViewProps, Locale, VisibleEntities } from 'payload'
import type { FolderDocument, PageDocument } from '../types.js'
import { SetStepNav } from '@payloadcms/ui'
import { PageTreeClient } from './PageTreeClient.js'
import { buildTreeStructure } from '../utils/buildTree.js'
import { redirect } from 'next/navigation.js'

export type PageTreeViewProps = AdminViewProps

/** What the view passes to Payload's admin template, which lives in a different package on each major. */
export type AdminTemplate = ComponentType<
  Pick<AdminViewProps, 'params' | 'searchParams'> &
  Pick<AdminViewProps['initPageResult'], 'permissions' | 'req'> &
  Pick<AdminViewProps['initPageResult']['req'], 'i18n' | 'payload'> & {
    children?: ReactNode
    locale?: Locale
    user?: NonNullable<AdminViewProps['initPageResult']['req']['user']>
    visibleEntities: VisibleEntities
  }
>

/** A name from a collection's config, in the language of the admin panel. */
function labelIn(label: unknown, i18n: AdminViewProps['initPageResult']['req']['i18n']): string | undefined {
  if (typeof label === 'function') return labelIn(label({ i18n, t: i18n.t }), i18n)
  if (typeof label === 'string') return label
  const byLanguage = label as Record<string, string> | null | undefined
  return byLanguage?.[i18n.language] ?? byLanguage?.[i18n.fallbackLanguage as string] ?? Object.values(byLanguage ?? {})[0]
}

/** The Page Tree view, inside the admin template of the Payload that runs it. */
export async function renderPageTreeView(
  { initPageResult, params, searchParams }: PageTreeViewProps,
  DefaultTemplate: AdminTemplate,
) {
  // Get payload instance from initPageResult
  const { req, visibleEntities } = initPageResult
  const { payload } = req

  // Get admin route from config
  const adminRoute = req.payload.config.routes?.admin || '/admin'

  // Redirect to login if not authenticated
  if (!req.user) {
    redirect(`${adminRoute}/login`)
  }

  // Get plugin config from payload.config.custom
  const pageTreeConfig = payload.config.custom?.pageTree as {
    collections: string[]
    folderSlug: string
    segmentFieldName?: string
    pageSegmentFieldName?: string
    customUrls?: boolean
  } | undefined

  // Fallback to defaults if config not found (shouldn't happen if plugin is properly configured)
  const collections = pageTreeConfig?.collections || ['pages']
  const folderSlug = pageTreeConfig?.folderSlug || 'payload-folders'

  // Get selected collection from URL params, default to first configured collection
  const selectedCollection =
    (searchParams?.collection as string) ||
    collections[0]

  // Validate selected collection is in configured list
  const validSelectedCollection = collections.includes(selectedCollection)
    ? selectedCollection
    : collections[0]

  // Fetch all folders and filter by folderType for the selected collection
  let folders: FolderDocument[] = []
  try {
    const result = await payload.find({
      collection: folderSlug as 'payload-folders',
      limit: 0,
      depth: 1,
      ...userRead(req),
    })
    const allFolders = result.docs as unknown as FolderDocument[]

    // Filter folders to only show those that allow the selected collection
    // A folder allows a collection if:
    // 1. folderType is null/undefined/empty (allows all collections)
    // 2. folderType array includes the selected collection
    folders = allFolders.filter(folder => {
      if (!folder.folderType || folder.folderType.length === 0) {
        return true // No restriction, allow all
      }
      return folder.folderType.includes(validSelectedCollection)
    })
  } catch (error) {
    console.error('[payload-page-tree] Error fetching folders:', error)
  }

  // Fetch pages from ONLY the selected collection
  let allPages: Array<PageDocument & { _collection?: string }> = []
  try {
    const result = await payload.find({
      collection: validSelectedCollection as 'pages',
      limit: 0,
      depth: 0,
      ...userRead(req),
    })
    // Add collection slug to each page for context menu actions
    const pagesWithCollection = (result.docs as unknown as PageDocument[]).map(page => ({
      ...page,
      _collection: validSelectedCollection,
    }))
    allPages = pagesWithCollection
  } catch (error) {
    console.error(
      `[payload-page-tree] Error fetching ${validSelectedCollection}:`,
      error,
    )
  }

  // Build tree structure
  const treeData = buildTreeStructure(folders, allPages, {
    collections: [validSelectedCollection],
    segmentFieldName: pageTreeConfig?.segmentFieldName,
    pageSegmentFieldName: pageTreeConfig?.pageSegmentFieldName,
  })

  const collectionLabels = Object.fromEntries(collections.flatMap((slug) => {
    const { singular, plural } = payload.config.collections.find((collection) => collection.slug === slug)?.labels ?? {}
    const labels = { singular: labelIn(singular, req.i18n), plural: labelIn(plural, req.i18n) }
    return labels.singular && labels.plural ? [[slug, labels as { singular: string; plural: string }]] : []
  }))

  // Detect if Puck visual editor is installed by checking for puckData field
  // We check the currently selected collection
  // Check both top-level fields and flattenedFields (handles SEO plugin tabbedUI wrapping)
  let puckEnabled = false
  const currentCollection = payload.config.collections.find(c => c.slug === validSelectedCollection)
  if (currentCollection) {
    const hasPuckData = currentCollection.fields.some(
      f => 'name' in f && f.name === 'puckData'
    ) || currentCollection.flattenedFields?.some(f => f.name === 'puckData')
    puckEnabled = hasPuckData
  }

  return (
    <DefaultTemplate
      i18n={req.i18n}
      locale={req.locale as Locale | undefined}
      params={params}
      payload={payload}
      permissions={initPageResult.permissions}
      req={req}
      searchParams={searchParams}
      user={req.user ?? undefined}
      // A copy, as Payload does itself: React does not let the template change the object it gets
      visibleEntities={{ collections: visibleEntities?.collections, globals: visibleEntities?.globals }}
    >
      <div
        style={{
          maxWidth: '1200px',
          margin: '0 auto',
          padding: '20px',
        }}
      >
        <SetStepNav nav={[{ label: 'Page Tree' }]} />
        <h1
          style={{
            fontSize: '24px',
            fontWeight: 600,
            lineHeight: 1.25,
            color: 'var(--theme-elevation-800)',
            margin: '0 0 20px',
          }}
        >
          Page Tree
        </h1>

        <PageTreeClient
          treeData={treeData}
          collections={collections}
          selectedCollection={validSelectedCollection}
          locale={payload.config.localization ? req.locale ?? undefined : undefined}
          adminRoute={adminRoute}
          puckEnabled={puckEnabled}
          collectionLabels={collectionLabels}
          customUrls={pageTreeConfig?.customUrls}
        />
      </div>
    </DefaultTemplate>
  )
}
