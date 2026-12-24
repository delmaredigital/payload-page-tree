import type { TreeNode } from '../types.js'

/**
 * Function to generate custom edit URLs for pages
 * @param collection - The collection slug (e.g., 'pages')
 * @param id - The raw document ID
 * @param adminRoute - The admin route prefix (e.g., '/admin')
 * @returns The full URL path to edit the document
 */
export type GetEditUrlFn = (collection: string, id: string, adminRoute: string) => string

/** Where a page is edited: where the site says, else in Puck if it is there, else in Payload. */
export function editUrlOf(node: TreeNode, options: { adminRoute: string; puckEnabled?: boolean; getEditUrl?: GetEditUrlFn }): string | undefined {
  const { adminRoute, puckEnabled, getEditUrl } = options
  if (!node.collection) return undefined
  const id = node.rawId || node.id.replace(/^page-/, '')
  if (getEditUrl) return getEditUrl(node.collection, id, adminRoute)
  return `${adminRoute}/${puckEnabled ? 'puck-editor' : 'collections'}/${node.collection}/${id}`
}
