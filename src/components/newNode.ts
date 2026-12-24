/** The ID in the tree of a page or folder that is being named or created, and does not exist yet. */
export const newNodeId = (key: number) => `new-${key}`
export const isNewNode = (id: string) => id.startsWith('new-')
