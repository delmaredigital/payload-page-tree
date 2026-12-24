import { expect, it } from 'vitest'
import { buildTreeStructure } from '../../src/utils/buildTree.js'

const folder = (id: number, name: string, parent?: number) => ({ id, name, folder: parent ?? null })
const page = (id: number, parent?: number) => ({ id, title: `Page ${id}`, folder: parent ?? null })

it('counts the pages of nested folders in every folder above them', () => {
  const [services] = buildTreeStructure(
    [folder(1, 'Services'), folder(2, 'Legal', 1), folder(3, 'Family', 2), folder(4, 'Empty', 1)],
    [page(1), page(2, 1), page(3, 2), page(4, 3), page(5, 3)],
    { collections: ['pages'] },
  )
  const counts = (node: typeof services): unknown[] =>
    [node.name, node.pageCount, ...node.children.filter(({ type }) => type === 'folder').map(counts)]
  expect(counts(services)).toEqual(['Services', 4, ['Empty', 0], ['Legal', 3, ['Family', 2]]])
})

it('leaves out folders that contain each other, and does not hang on them', () => {
  expect(buildTreeStructure([folder(1, 'A', 2), folder(2, 'B', 1)], [page(1, 1)], { collections: ['pages'] })).toEqual([])
})
