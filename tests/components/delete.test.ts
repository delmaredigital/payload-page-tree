import { Tree } from 'react-arborist'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as React from 'react'
import { PageTreeClient } from '../../src/components/PageTreeClient.js'
import { ContextMenuProvider } from '../../src/components/ContextMenu.js'
import { isNewNode } from '../../src/components/newNode.js'
import { ConfirmationModal, UrlChange } from '../../src/components/ConfirmationModal.js'
import { EditUrlModal } from '../../src/components/EditUrlModal.js'
import type { TreeNode } from '../../src/types.js'

const hooks = vi.hoisted(() => ({ values: [] as any[], index: 0 }))
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useState: (initial: any) => {
    const index = hooks.index++
    if (!(index in hooks.values)) hooks.values[index] = initial
    return [hooks.values[index], (next: any) => { hooks.values[index] = typeof next === 'function' ? next(hooks.values[index]) : next }]
  },
  useCallback: (fn: any) => fn,
  useEffect: (fn: any, deps?: any[]) => {
    const index = hooks.index++
    if (hooks.values[index] && (!deps || deps.every((dep, i) => dep === hooks.values[index][i]))) return
    hooks.values[index] = deps ?? []
    fn()
  },
  useMemo: (fn: any) => fn(),
  useRef: (initial: any) => {
    const index = hooks.index++
    return (hooks.values[index] ??= { current: initial })
  },
}))
vi.mock('react-arborist', () => ({ Tree: () => null }))
const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation.js', () => ({ useRouter: () => router }))
vi.mock('sonner', () => ({ Toaster: () => null, toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../src/components/TreeNode.js', () => ({ TreeNode: () => null }))
vi.mock('../../src/components/ContextMenu.js', () => ({ ContextMenuProvider: () => null }))
vi.mock('../../src/components/ConfirmationModal.js', () => ({ ConfirmationModal: () => null, UrlChange: () => null }))
vi.mock('../../src/components/SlugHistoryModal.js', () => ({ SlugHistoryModal: () => null }))
vi.mock('../../src/components/FolderSelectModal.js', () => ({ FolderSelectModal: () => null }))
vi.mock('../../src/components/EditUrlModal.js', () => ({ EditUrlModal: () => null }))

function findElement(root: any, type: any, predicate = (_element: any) => true): any {
  if (root?.type === type && predicate(root)) return root
  for (const child of React.Children.toArray(root?.props?.children)) {
    const found = findElement(child, type, predicate)
    if (found) return found
  }
}

const page = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
beforeEach(() => { hooks.values = []; hooks.index = 0; vi.stubGlobal('React', React); vi.stubGlobal('window', page); page.addEventListener.mockClear(); router.refresh.mockClear() })
afterEach(() => vi.unstubAllGlobals())

it.each(['page', 'folder'] as const)('sends the selected %s through the real delete confirmation callback', async (type) => {
  const node: TreeNode = { id: `${type}-1`, rawId: '1', type, name: 'Selected', children: [], pageCount: 0, sortOrder: 0,
    ...(type === 'page' ? { collection: 'posts' } : {}) }
  // It shows posts, but the pages in the folder would be deleted too
  const fetch = vi.fn(async (path: string) => Response.json(path.includes('folder-impact') ? { childPageCount: 3 } : { success: true }))
  vi.stubGlobal('fetch', fetch)
  const render = () => {
    hooks.index = 0
    return PageTreeClient({ treeData: [node], collections: ['pages', 'posts'], selectedCollection: 'posts', adminRoute: '/admin' })
  }
  const root = render()
  await findElement(root, ContextMenuProvider).props.onAction(node, 'delete')
  const pending = render()
  const modal = findElement(pending, ConfirmationModal, element => element.props.danger === true)
  expect(modal.props.isOpen).toBe(true)
  if (type === 'folder') expect(modal.props.message).toContain('3 pages')
  await modal.props.onConfirm()
  const [path, init] = fetch.mock.calls.at(-1) as unknown as [string, RequestInit]
  const query = new URL(path, 'http://localhost').searchParams
  expect(init.method).toBe('DELETE')
  expect(query.get('id')).toBe('1')
  expect(query.get('type')).toBe(type)
  if (type === 'page') expect(query.get('collection')).toBe('posts')
})


it('sends the page collection through the drag-and-drop move callback', async () => {
  const node = (rawId: string): TreeNode => ({ id: `page-${rawId}`, rawId, type: 'page', collection: 'posts', name: rawId, children: [], pageCount: 0, sortOrder: 0, folderId: null })
  const fetch = vi.fn(async () => Response.json({ success: true }))
  vi.stubGlobal('fetch', fetch)
  const root = PageTreeClient({ treeData: ['1', '2', '3'].map(node), collections: ['pages', 'posts'], selectedCollection: 'posts', adminRoute: '/admin', locale: 'es' })
  await findElement(root, Tree).props.onMove({ dragIds: ['page-1'], parentId: null, index: 2 })
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
  const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(path).toBe('/api/page-tree/move')
  expect(JSON.parse(init.body as string)).toEqual({ type: 'page', id: '1', collection: 'posts', newParentId: null, before: { type: 'page', id: '3', collection: 'posts' }, locale: 'es', updateSlugs: false })
})

it.each([['es', '/api/page-tree/rename?locale=es'], [undefined, '/api/page-tree/rename']])('saves a new name in the language the tree shows (%s)', async (locale, expected) => {
  const node: TreeNode = { id: 'posts-1', rawId: '1', type: 'page', collection: 'posts', name: 'Name', children: [], pageCount: 0, sortOrder: 0, folderId: null }
  const fetch = vi.fn(async () => Response.json({ success: true }))
  vi.stubGlobal('fetch', fetch)
  const root = PageTreeClient({ treeData: [node], collections: ['posts'], selectedCollection: 'posts', adminRoute: '/admin', locale })
  await findElement(root, Tree).props.onRename({ id: node.id, name: 'New name' })
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
  expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe(expected)
})

it.each([['newPage', 'es', '?locale=es'], ['newFolder', 'es', '?locale=es'], ['newPage', undefined, '']])('creates a page or folder in the language the tree shows (%s, %s)', async (action, locale, query) => {
  const folder: TreeNode = { id: 'folder-1', rawId: '1', type: 'folder', name: 'Folder', children: [], pageCount: 0, sortOrder: 0, folderId: null }
  const fetch = vi.fn(async () => Response.json({ success: false }))
  vi.stubGlobal('fetch', fetch)
  const render = () => {
    hooks.index = 0
    return PageTreeClient({ treeData: [folder], collections: ['pages'], selectedCollection: 'pages', adminRoute: '/admin', locale })
  }
  const tree = () => findElement(render(), Tree).props
  await findElement(render(), ContextMenuProvider).props.onAction(folder, action)
  // It is only made once it has a name, so that its URL comes from that name
  expect(tree().data[0].children).toMatchObject([{ type: action === 'newPage' ? 'page' : 'folder' }])
  const idOfNew = () => tree().data[0].children.find(({ id }: TreeNode) => isNewNode(id))!.id
  tree().onRename({ id: idOfNew(), name: ' ' })
  expect(tree().data[0].children).toEqual([])
  expect(fetch).not.toHaveBeenCalled()

  await findElement(render(), ContextMenuProvider).props.onAction(folder, action)
  expect(tree().onRename({ id: idOfNew(), name: ' Precios ' })).toBeUndefined()
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
  const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(path).toBe(`/api/page-tree/create${query}`)
  expect(JSON.parse(init.body as string)).toMatchObject({ name: 'Precios', parentId: '1' })
})

/** A folder with a few pages, and what the tree shows of them after each change. */
function pagesOf(names: string[], fetch: (...args: any[]) => Promise<Response>) {
  vi.stubGlobal('fetch', fetch)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const page = (id: string): TreeNode => ({ id: `pages-${id}`, rawId: id, type: 'page', collection: 'pages', name: id, children: [], pageCount: 0, sortOrder: 0, folderId: 'folder-1' })
  const treeData: TreeNode[] = [{ id: 'folder-1', rawId: '1', type: 'folder', name: 'Folder', pageCount: names.length, sortOrder: 0, folderId: null, children: names.map(page) }]
  const tree = () => {
    hooks.index = 0
    return findElement(PageTreeClient({ treeData, collections: ['pages'], selectedCollection: 'pages', adminRoute: '/admin' }), Tree).props
  }
  const shown = (): string[] => tree().data[0].children.map(({ name }: TreeNode) => name)
  // react-arborist gives the place between the rows as they are, so further down the moved row still counts
  const move = (id: string, to: number) => tree().onMove({ dragIds: [`pages-${id}`], parentId: 'folder-1', index: to > shown().indexOf(id) ? to + 1 : to })
  return { move, shown, tree }
}

it('shows a move at once, and puts the page back where it was when the server refuses it', async () => {
  let answer!: (response: Response) => void
  const { move, shown } = pagesOf(['a', 'b'], () => new Promise((resolve) => { answer = resolve }))
  move('a', 1)
  expect(shown()).toEqual(['b', 'a'])
  await vi.waitFor(() => expect(answer).toBeDefined())
  answer(Response.json({ error: 'Refused' }, { status: 403 }))
  await vi.waitFor(() => expect(shown()).toEqual(['a', 'b']))
})

it('sends changes one at a time, in order, and goes on after one fails', async () => {
  const answers: ((response: Response | Promise<never>) => void)[] = []
  const fetch = vi.fn((_path: string, _init: RequestInit) => new Promise<Response>((resolve) => { answers.push(resolve) }))
  const { move } = pagesOf(['a', 'b'], fetch)
  move('a', 1)
  move('a', 0)
  move('b', 0)
  const results = [() => Response.json({ error: 'Refused' }, { status: 500 }), () => Promise.reject<never>(new Error('Offline')), () => Response.json({ success: true })]
  for (let sent = 1; sent <= 3; sent++) {
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(sent))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(fetch).toHaveBeenCalledTimes(sent)
    answers[sent - 1](results[sent - 1]())
  }
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body as string)).map(({ id, before }) => [id, before?.id])).toEqual([['a', undefined], ['a', 'b'], ['b', 'a']])
})

const accepted = () => Response.json({ success: true })
const refused = () => Response.json({ error: 'Refused' }, { status: 403 })
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

it('undoes only the move that failed, and keeps the ones before and after it', async () => {
  const answers = [accepted, refused, accepted]
  const { move, shown } = pagesOf(['a', 'b', 'c', 'd'], async () => answers.shift()!())
  move('d', 0)
  await settle()
  expect(shown()).toEqual(['d', 'a', 'b', 'c'])
  move('a', 3)
  move('c', 0)
  expect(shown()).toEqual(['c', 'd', 'b', 'a'])
  await settle()
  expect(shown()).toEqual(['c', 'd', 'a', 'b'])
})

it('puts several items back in their order when all their moves fail', async () => {
  const { move, shown } = pagesOf(['a', 'b', 'c', 'd'], async () => refused())
  move('a', 3)
  move('b', 3)
  expect(shown()).toEqual(['c', 'd', 'a', 'b'])
  await settle()
  expect(shown()).toEqual(['a', 'b', 'c', 'd'])
})

it.each([
  ['the first fails', [refused, accepted], ['b', 'c', 'a']],
  ['the second fails', [accepted, refused], ['b', 'a', 'c']],
  ['both fail', [refused, refused], ['a', 'b', 'c']],
])('shows where the server has an item that was moved twice when %s', async (_, answers, expected) => {
  const { move, shown } = pagesOf(['a', 'b', 'c'], async () => answers.shift()!())
  move('a', 1)
  move('a', 2)
  await settle()
  expect(shown()).toEqual(expected)
})

it('warns before closing the page only while changes wait for their turn', async () => {
  const answers: ((response: Response) => void)[] = []
  const { move } = pagesOf(['a', 'b'], () => new Promise((resolve) => { answers.push(resolve) }))
  move('a', 1)
  await settle()
  const [name, warn] = page.addEventListener.mock.calls[0]
  expect(name).toBe('beforeunload')
  const warns = () => { const preventDefault = vi.fn(); warn({ preventDefault }); return preventDefault.mock.calls.length > 0 }
  // On its way: the server finishes this one by itself
  expect(warns()).toBe(false)
  move('a', 0)
  expect(warns()).toBe(true)
  answers[0](accepted())
  await settle()
  expect([answers.length, warns()]).toEqual([2, false])
})

/** Services (folder 1) > Legal (folder 2) > two pages, one of which has the same number as folder 2. */
function nestedTree(fetch = vi.fn(async (path: string, _init?: RequestInit): Promise<Response> => path.includes('folder-impact') ? Response.json({ childPageCount: 2 }) : accepted()), customUrls = false) {
  vi.stubGlobal('fetch', fetch)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const page = (id: string, slug: string): TreeNode => ({ id: `page-${id}`, rawId: id, type: 'page', collection: 'pages', name: id, slug, children: [], pageCount: 0, sortOrder: 0, folderId: 'folder-2' })
  const folder = (id: string, pathSegment: string, folderId: string | null, children: TreeNode[]): TreeNode => ({ id: `folder-${id}`, rawId: id, type: 'folder', name: pathSegment, pathSegment, pageCount: 2, sortOrder: 0, folderId, children })
  let treeData = [folder('1', 'services', null, [folder('2', 'legal', 'folder-1', [page('2', 'services/legal/a'), page('3', 'services/legal/b')])])]
  const render = () => {
    hooks.index = 0
    return PageTreeClient({ treeData, collections: ['pages'], selectedCollection: 'pages', adminRoute: '/admin', customUrls })
  }
  render()
  return {
    fetch,
    render,
    tree: () => findElement(render(), Tree).props,
    act: (node: TreeNode, action: string) => findElement(render(), ContextMenuProvider).props.onAction(node, action),
    dialog: () => findElement(render(), ConfirmationModal, ({ props }) => props.isOpen)?.props,
    legal: () => findElement(render(), Tree).props.data[0].children[0] as TreeNode,
    serverSends: (next: TreeNode[]) => { treeData = next; render() },
  }
}

it('never lets a page be the parent of what is dropped on it', async () => {
  const { tree, legal, dialog, fetch } = nestedTree()
  const { childrenAccessor, onMove } = tree()
  // Without children it is no folder to react-arborist, so there is nothing to drop into
  expect(childrenAccessor(legal().children[0])).toBeNull()
  expect(childrenAccessor(legal())).toBe(legal().children)
  onMove({ dragIds: ['page-3'], parentId: 'page-2', index: 0 })
  onMove({ dragIds: ['page-3', 'folder-1'], parentId: 'page-2', index: 0 })
  await settle()
  expect(dialog()).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
})

it('says what kind of parent it sends', async () => {
  const { tree, fetch } = nestedTree()
  tree().onMove({ dragIds: ['page-3'], parentId: 'folder-2', index: 0 })
  await settle()
  expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toMatchObject({ newParentId: '2', newParentType: 'folder' })
})

it('asks the server for the new addresses once the last change that updates them is saved', async () => {
  const { tree, legal, dialog, serverSends } = nestedTree()
  const move = (id: string) => {
    tree().onMove({ dragIds: [id], parentId: null, index: 0 })
    dialog().actions.find(({ label }: { label: string }) => label === 'Update URL').onClick()
  }
  move('page-2')
  move('page-3')
  await settle()
  expect(router.refresh).toHaveBeenCalledTimes(1)
  expect(tree().data.map(({ id }: TreeNode) => id)).toEqual(['page-3', 'page-2', 'folder-1'])
  serverSends([{ ...legal(), id: 'page-3', type: 'page', slug: 'b' }])
  expect(tree().data.map(({ slug }: TreeNode) => slug)).toEqual(['b'])
})

it('previews the address of a nested folder with every folder above it', async () => {
  const { act, legal, render } = nestedTree()
  await act(legal(), 'editUrl')
  expect(findElement(render(), EditUrlModal).props.change('law', 2)).toEqual({ from: '/services/legal/...', to: '/services/law/...', changes: true })
})

it('asks before it regenerates the addresses in a folder, with the number of pages', async () => {
  const { act, legal, dialog, fetch } = nestedTree(vi.fn(async (path: string) => Response.json(path.includes('folder-impact') ? { childPageCount: 12 } : { success: true, count: 12 })))
  await act(legal(), 'regenerateSlugs')
  expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/api/page-tree/folder-impact?folderId=2'])
  expect(dialog().message).toContain('12 pages')
  await dialog().onConfirm()
  await settle()
  expect(fetch.mock.calls.at(-1)).toMatchObject(['/api/page-tree/regenerate-slugs?folderId=2', { method: 'POST' }])
  expect(dialog()).toBeUndefined()
})

it('shows the URL of a page or folder before and after a move, and does not ask when it stays the same', async () => {
  const { tree, dialog, fetch } = nestedTree()
  const urls = () => findElement(dialog().message, UrlChange).props
  tree().onMove({ dragIds: ['page-2'], parentId: 'folder-1', index: 0 })
  expect(urls()).toEqual({ from: '/services/legal/a', to: '/services/a' })
  dialog().onCancel()
  tree().onMove({ dragIds: ['folder-2'], parentId: null, index: 0 })
  await settle()
  expect(urls()).toEqual({ from: '/services/legal/...', to: '/legal/...' })
  dialog().actions[0].onClick()
  await settle()
  // Its pages kept their URLs. Back in its old place they would get the same ones, so there is nothing to ask for this page.
  tree().onMove({ dragIds: ['page-3'], parentId: 'folder-1', index: 0 })
  dialog().actions[0].onClick()
  tree().onMove({ dragIds: ['folder-2'], parentId: 'folder-1', index: 0 })
  await settle()
  dialog()?.actions[0].onClick()
  await settle()
  fetch.mockClear()
  tree().onMove({ dragIds: ['page-3'], parentId: 'folder-2', index: 0 })
  expect(dialog()).toBeUndefined()
  await settle()
  expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toMatchObject({ newParentId: '2', updateSlugs: false })
})

it('promises no new URL when the site builds its own', () => {
  const { tree, dialog } = nestedTree(undefined, true)
  tree().onMove({ dragIds: ['page-2'], parentId: 'folder-1', index: 0 })
  expect(findElement(dialog().message, UrlChange).props).toEqual({ from: '/services/legal/a' })
})

/** Names two new pages, one right after the other. */
async function nameTwo(answers: (() => Response)[]) {
  const waiting: (() => void)[] = []
  const fetch = vi.fn((_path: string, _init?: RequestInit) => new Promise<Response>((resolve) => waiting.push(() => resolve(answers.shift()!()))))
  const { act, tree } = nestedTree(fetch)
  const news = () => tree().data.filter(({ id }: TreeNode) => isNewNode(id)) as TreeNode[]
  const create = async (name: string) => {
    await act({ id: 'root', type: 'folder' } as TreeNode, 'newPage')
    // react-arborist ends the editing of any row once this is done, so it must not wait for the server
    expect(tree().onRename({ id: news().find((node) => node.name === '')!.id, name })).toBeUndefined()
  }
  await create('About')
  await create('Contact')
  return { act, tree, news, fetch, answer: async () => { await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0)); waiting.shift()!(); await settle() } }
}
const names = (nodes: TreeNode[]) => nodes.map(({ name }) => name)
const created = (id: number) => () => Response.json({ success: true, id, pageSegment: 'x' })

it('creates pages that are named faster than the server answers', async () => {
  const { act, tree, news, fetch, answer } = await nameTwo([created(8), created(9)])
  expect(names(news())).toEqual(['Contact', 'About'])
  await act({ id: 'root', type: 'folder' } as TreeNode, 'newPage')
  await answer()
  // Only the one that arrived is a page, and the name being typed is still there
  expect(names(news())).toEqual(['', 'Contact'])
  expect(tree().data).toContainEqual(expect.objectContaining({ id: 'page-8', rawId: '8', name: 'About', collection: 'pages', pathSegment: 'x' }))
  await answer()
  expect(names(news())).toEqual([''])
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(init!.body as string).name)).toEqual(['About', 'Contact'])
})

it('drops only the page that could not be created', async () => {
  const { news, answer } = await nameTwo([() => Response.json({ error: 'No' }, { status: 500 }), created(9)])
  await answer()
  expect(names(news())).toEqual(['Contact'])
})

it('counts the pages of a folder after the moves before it have been saved', async () => {
  let saved = false
  let release!: () => void
  const fetch = vi.fn(async (path: string) => {
    if (path.includes('folder-impact')) return Response.json({ childPageCount: saved ? 3 : 2 })
    await new Promise<void>((resolve) => { release = resolve })
    saved = true
    return accepted()
  })
  const { act, tree, legal, dialog } = nestedTree(fetch)
  tree().onMove({ dragIds: ['page-3'], parentId: 'folder-2', index: 0 })
  const asked = act(legal(), 'delete')
  await settle()
  expect(dialog()).toMatchObject({ message: 'Counting…', waiting: true, title: 'Delete "legal"?' })
  release()
  await asked
  expect(dialog().message).toContain('3 pages')
})

it('gives react-arborist the same row on every render, or it would replace what is typed in one', () => {
  const { tree } = nestedTree()
  expect(tree().children).toBeTypeOf('function')
  expect(tree().children).toBe(tree().children)
})

it('finds what was typed with a space around it', () => {
  const { render, tree } = nestedTree()
  const input = findElement(render(), 'input')
  input.props.onChange({ target: { value: ' Legal ' } })
  expect(tree().searchTerm).toBe('legal')
  expect(tree().searchMatch({ data: { name: 'Legal', children: [] } })).toBe(true)
  expect(findElement(render(), 'div', ({ props }) => props.role === 'status')).toBeUndefined()
})

it("asks about a folder's pages in other collections too", async () => {
  const { tree, dialog, fetch, legal } = nestedTree()
  legal().children = []
  tree().onMove({ dragIds: ['folder-2'], parentId: null, index: 0 })
  await settle()
  expect(fetch).toHaveBeenCalledTimes(1)
  // This list doesn't show them, so it can't say what their URLs are now
  expect(findElement(dialog().message, UrlChange).props).toEqual({ from: { words: 'the URLs they have now' }, to: '/legal/...' })
})

it('sends nothing when a page is dropped where it was', async () => {
  const fetch = vi.fn(async () => accepted())
  const { tree, shown } = pagesOf(['a', 'b', 'c'], fetch)
  // Just above and just below itself
  for (const index of [1, 2]) tree().onMove({ dragIds: ['pages-b'], parentId: 'folder-1', index })
  await settle()
  expect(shown()).toEqual(['a', 'b', 'c'])
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps several pages in their order when they are dropped together', async () => {
  const fetch = vi.fn(async (_path: string, _init: RequestInit) => accepted())
  const { tree, shown } = pagesOf(['a', 'b', 'c', 'd', 'e'], fetch)
  // One of them is the row right below the place they are dropped at
  tree().onMove({ dragIds: ['pages-a', 'pages-d'], parentId: 'folder-1', index: 3 })
  await settle()
  expect(shown()).toEqual(['b', 'c', 'a', 'd', 'e'])
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body as string).before.id)).toEqual(['e', 'e'])
})

it('goes to the end where only folders of someone else follow, which are shown at the top', async () => {
  const { tree, fetch, serverSends } = nestedTree()
  const page = (id: string, folderId: string | null): TreeNode => ({ id: `page-${id}`, rawId: id, type: 'page', collection: 'pages', name: id, slug: id, children: [], pageCount: 0, sortOrder: 0, folderId })
  serverSends([page('5', null), page('6', null), page('7', 'folder-99')])
  tree().onMove({ dragIds: ['page-5'], parentId: null, index: 2 })
  await settle()
  expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).not.toHaveProperty('before')
})

it('loads the tree again when someone else changed the folder', async () => {
  const { move, shown } = pagesOf(['a', 'b'], async () => Response.json({ error: 'This folder has changed in the meantime. Please try again.' }, { status: 409 }))
  move('a', 1)
  await settle()
  expect(shown()).toEqual(['a', 'b'])
  expect(router.refresh).toHaveBeenCalledTimes(1)
})

/** A server that answers how many pages a folder has only when it is told to. */
function slowCount() {
  const counts: ((count: number) => void)[] = []
  const site = nestedTree(vi.fn((path: string) => path.includes('folder-impact')
    ? new Promise<Response>((resolve) => counts.push((childPageCount) => resolve(Response.json({ childPageCount }))))
    : Promise.resolve(accepted())))
  return { ...site, count: async (pages: number) => { await vi.waitFor(() => expect(counts.length).toBeGreaterThan(0)); counts.shift()!(pages); await settle() } }
}

it('asks about a folder at once, and only takes an answer when it has counted the pages', async () => {
  const { act, tree, dialog, count, fetch } = slowCount()
  tree().onMove({ dragIds: ['folder-2'], parentId: null, index: 0 })
  expect(dialog()).toMatchObject({ title: 'Move "legal"', message: 'Counting…', waiting: true })
  expect(dialog().actions.map(({ label }: { label: string }) => label)).toEqual(['Keep existing URL', 'Update URL'])
  // The question that follows would take the focus from this name, and create a page with half of it
  await act({ id: 'root', type: 'folder' } as TreeNode, 'newPage')
  expect(tree().data.map(({ id }: TreeNode) => id)).toEqual(['folder-1'])
  await count(3)
  expect(dialog().waiting).toBeFalsy()
  expect(dialog().title).toBe('Move "legal"')
  dialog().actions[0].onClick()
  await settle()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('moves an empty folder once it is known to be empty', async () => {
  const { tree, dialog, count, fetch } = slowCount()
  tree().onMove({ dragIds: ['folder-2'], parentId: null, index: 0 })
  await count(0)
  expect(dialog()).toBeUndefined()
  expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/api/page-tree/folder-impact?folderId=2', '/api/page-tree/move'])
})

it.each(['delete', 'regenerateSlugs', 'move'])('forgets a question that was canceled while it counted (%s)', async (action) => {
  const { tree, act, legal, dialog, count, fetch } = slowCount()
  if (action === 'move') tree().onMove({ dragIds: ['folder-2'], parentId: null, index: 0 })
  else void act(legal(), action)
  dialog().onCancel()
  expect(dialog()).toBeUndefined()
  // Another question is open by the time the answer comes
  tree().onMove({ dragIds: ['page-2'], parentId: 'folder-1', index: 0 })
  await count(0)
  expect(dialog()).toMatchObject({ title: 'Move "2"' })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('shows a page in its dialogs as it is now, not as it was when they opened', async () => {
  const { act, tree, legal, render, dialog, serverSends } = nestedTree()
  const [page] = legal().children
  await act(page, 'editUrl')
  const editUrl = () => findElement(render(), EditUrlModal).props
  expect(editUrl().change('a', 0).from).toBe('/services/legal/a')
  // An earlier move arrives, which gave it another folder and URL
  serverSends([{ ...page, slug: 'a', folderId: null }])
  expect(editUrl().node).toMatchObject({ slug: 'a', folderId: null })
  expect(editUrl().change('a', 0)).toEqual({ from: '/a', to: '/a', changes: false })
  editUrl().onCancel()

  serverSends([{ id: 'folder-1', rawId: '1', type: 'folder', name: 'services', pathSegment: 'services', pageCount: 0, sortOrder: 0, folderId: null, children: [] }, { ...page, slug: 'a', folderId: null }])
  tree().onMove({ dragIds: [page.id], parentId: 'folder-1', index: 0 })
  serverSends([{ id: 'folder-1', rawId: '1', type: 'folder', name: 'services', pathSegment: 'services', pageCount: 0, sortOrder: 0, folderId: null, children: [] }, { ...page, slug: 'renamed', folderId: null }])
  expect(findElement(dialog().message, UrlChange).props.from).toBe('/renamed')
})

it('asks again when a refresh brings a tree from before a change that was answered since', async () => {
  const { act, tree, legal, serverSends, render } = nestedTree(vi.fn(async (path: string) => path.includes('duplicate') ? Response.json({ success: true, title: 'Copy' }) : accepted()))
  const read = () => tree().data[0].children[0].children.map(({ name }: TreeNode) => name)
  const asRead = structuredClone(tree().data)
  const copy = () => structuredClone(asRead) as TreeNode[]
  // The copy is answered, so the tree is asked for. It is read before the move, and arrives after its answer.
  await act(legal().children[0], 'duplicate')
  expect(router.refresh).toHaveBeenCalledTimes(1)
  tree().onMove({ dragIds: ['page-3'], parentId: 'folder-2', index: 0 })
  await settle()
  expect(read()).toEqual(['3', '2'])
  serverSends(copy())
  expect(read()).toEqual(['3', '2'])
  expect(router.refresh).toHaveBeenCalledTimes(2)
  // This one began after the move
  const now = copy()
  now[0].children[0].children.reverse()
  now[0].children[0].name = 'Read again'
  serverSends(now)
  render()
  expect(read()).toEqual(['3', '2'])
  expect(tree().data[0].children[0].name).toBe('Read again')
  expect(router.refresh).toHaveBeenCalledTimes(2)
})
