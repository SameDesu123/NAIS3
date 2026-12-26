import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFolderActions } from '../src/renderer/src/lib/folder-list-actions'
import type { FolderListItem } from '../src/renderer/src/lib/folder-list'
import type { ListFolder } from '../src/shared/types'

interface State {
  folders: ListFolder[]
  items: FolderListItem[]
  extra?: number[]
}

const invoke = vi.fn()
let state: State

function actions(
  stateAfterMove?: Parameters<typeof createFolderActions>[3]
): ReturnType<typeof createFolderActions<FolderListItem>> {
  return createFolderActions<FolderListItem>(
    'frags',
    (partial) => {
      state = { ...state, ...partial }
    },
    () => state,
    stateAfterMove
  )
}

describe('shared folder list actions', () => {
  beforeEach(() => {
    invoke.mockReset().mockResolvedValue({ id: 3 })
    vi.stubGlobal('window', { nais: { invoke } })
    state = {
      folders: [
        { id: 1, name: 'A', collapsed: false, color: null },
        { id: 2, name: 'B', collapsed: false, color: null }
      ],
      items: [
        { id: 11, folderId: 1 },
        { id: 12, folderId: 2 },
        { id: 10, folderId: null }
      ]
    }
  })

  it('adds the created folder with the id the main process returned', async () => {
    await actions().createFolder('C')
    expect(invoke).toHaveBeenCalledWith('frags:folderCreate', { name: 'C' })
    expect(state.folders.at(-1)).toEqual({ id: 3, name: 'C', collapsed: false, color: null })
  })

  it('renames, colors, and collapses only the target folder', () => {
    const { renameFolder, setFolderColor, toggleCollapse } = actions()
    renameFolder(1, 'X')
    setFolderColor(1, 'red')
    toggleCollapse(1)
    expect(state.folders).toEqual([
      { id: 1, name: 'X', collapsed: true, color: 'red' },
      { id: 2, name: 'B', collapsed: false, color: null }
    ])
    expect(invoke.mock.calls).toEqual([
      ['frags:folderRename', { id: 1, name: 'X' }],
      ['frags:folderColor', { id: 1, color: 'red' }],
      ['frags:folderCollapse', { id: 1, collapsed: true }]
    ])
  })

  it('ignores a collapse toggle for a missing folder', () => {
    actions().toggleCollapse(99)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('keeps the items of a removed folder as uncategorized', () => {
    actions().removeFolder(1)
    expect(state.folders.map((f) => f.id)).toEqual([2])
    expect(state.items).toEqual([
      { id: 12, folderId: 2 },
      { id: 11, folderId: null },
      { id: 10, folderId: null }
    ])
    expect(invoke).toHaveBeenCalledWith('frags:folderDelete', { id: 1 })
  })

  it('sends uncategorized items first and applies extra state with the move', () => {
    actions((order) => ({ extra: order.map((entry) => entry.id) })).move('i-11', 'i-12')
    expect(state.items.find((i) => i.id === 11)?.folderId).toBe(2)
    const { order } = invoke.mock.calls[0][1]
    expect(invoke.mock.calls[0][0]).toBe('frags:reorder')
    expect(order[0]).toEqual({ type: 'char', id: 10 })
    expect(state.extra).toEqual(order.map((entry: { id: number }) => entry.id))
  })
})
