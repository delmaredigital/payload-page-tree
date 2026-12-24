import type { TreeNode } from '../types.js'

export function findNode(nodes: TreeNode[], id: string): TreeNode | null {
  for (const node of nodes) {
    if (node.id === id) return node
    const found = findNode(node.children, id)
    if (found) return found
  }
  return null
}

const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join('/')

/** The last part of its URL that the server uses, when it builds it. */
const segmentOf = (node: TreeNode) => node.pathSegment || (node.type === 'page' ? node.slug?.split('/').pop() : undefined)

/**
 * The path of a folder: its own part and those of the folders above it. `null` when one of them
 * is not in the tree, because this user may not see it. The server counts it in all the same.
 */
export function getFolderPath(nodes: TreeNode[], id: string | null): string | null {
  const segments: (string | undefined)[] = []
  for (let next = id; next; ) {
    const folder = findNode(nodes, next)
    if (!folder) return null
    segments.unshift(folder.pathSegment)
    next = folder.folderId ?? null
  }
  return join(...segments)
}

/** The pages in a folder and below it: the URL they have, and the end that they get from below the folder. */
function pagesIn(folder: TreeNode, above = ''): { slug: string | undefined; end: string }[] {
  return folder.children.flatMap((node) => {
    const end = join(above, segmentOf(node))
    return node.type === 'folder' ? pagesIn(node, end) : [{ slug: node.slug, end }]
  })
}

/** In words, where a URL can't be shown. */
const DIFFERENT = { words: 'different URLs' }
const UNSEEN = { words: "depends on a folder you can't see" }
export type Url = string | { words: string }

/**
 * What the URL of a page, or of the pages in a folder, is now and what the server would make
 * of it in this folder, with this segment.
 *
 * Pages can have another URL than their folders give, for example after a move that kept
 * it. So this looks at the pages themselves, and says so where they differ, or where some are in
 * another collection than the one on screen: `pageCount` counts those too.
 */
export function urlChangeOf(
  nodes: TreeNode[],
  node: TreeNode,
  parentId: string | null,
  pageCount: number,
  segment = segmentOf(node),
): { from: Url; to: Url; changes: boolean } {
  const parentPath = getFolderPath(nodes, parentId)
  const path = parentPath === null ? null : join(parentPath, segment)
  if (node.type === 'page') {
    return { from: `/${node.slug ?? ''}`, to: path === null ? UNSEEN : `/${path}`, changes: path === null || path !== node.slug }
  }

  const pages = pagesIn(node)
  const areAll = (base: string | null) => base !== null && pages.length >= pageCount && pages.every(({ slug, end }) => slug === join(base, end))
  const now = getFolderPath(nodes, node.id)
  return {
    from: areAll(now) ? `/${now}/...` : DIFFERENT,
    to: path === null ? UNSEEN : `/${path}/...`,
    changes: !areAll(path),
  }
}
