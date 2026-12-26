import type { CharacterOrderEntry, ListFolder } from '@shared/types'
import { canonicalize, moveRow, toOrderEntries, type FolderListItem } from './folder-list'

/** 폴더 리스트를 쓰는 라이브러리의 IPC 채널 접두사 */
export type FolderListNamespace = 'chars' | 'frags' | 'vibes' | 'crefs'

/** 캐릭터/조각/레퍼런스 스토어가 공유하는 폴더 상태와 동작 */
export interface FolderListState<T extends FolderListItem> {
  folders: ListFolder[]
  items: T[]
  createFolder: (name: string) => Promise<void>
  renameFolder: (id: number, name: string) => void
  toggleCollapse: (id: number) => void
  setFolderColor: (id: number, color: string | null) => void
  removeFolder: (id: number) => void
  move: (activeKey: string, overKey: string) => void
}

type FolderListActions<T extends FolderListItem> = Omit<FolderListState<T>, 'folders' | 'items'>
type FolderListData<T extends FolderListItem> = Pick<FolderListState<T>, 'folders' | 'items'>

/**
 * 폴더 동작 묶음 — 모두 화면에 먼저 반영하고 IPC로 저장한다.
 * stateAfterMove는 이동과 한 번에 반영할 스토어별 추가 상태를 돌려준다.
 */
export function createFolderActions<T extends FolderListItem>(
  ns: FolderListNamespace,
  set: (partial: Partial<FolderListData<T>>) => void,
  get: () => FolderListData<T>,
  stateAfterMove?: (order: CharacterOrderEntry[]) => object
): FolderListActions<T> {
  const patchFolder = (id: number, patch: Partial<ListFolder>): void =>
    set({ folders: get().folders.map((f) => (f.id === id ? { ...f, ...patch } : f)) })

  return {
    createFolder: async (name) => {
      const { id } = await window.nais.invoke(`${ns}:folderCreate`, { name })
      set({ folders: [...get().folders, { id, name, collapsed: false, color: null }] })
    },

    renameFolder: (id, name) => {
      patchFolder(id, { name })
      void window.nais.invoke(`${ns}:folderRename`, { id, name })
    },

    toggleCollapse: (id) => {
      const folder = get().folders.find((f) => f.id === id)
      if (!folder) return
      const collapsed = !folder.collapsed
      patchFolder(id, { collapsed })
      void window.nais.invoke(`${ns}:folderCollapse`, { id, collapsed })
    },

    setFolderColor: (id, color) => {
      patchFolder(id, { color })
      void window.nais.invoke(`${ns}:folderColor`, { id, color })
    },

    removeFolder: (id) => {
      const { folders, items } = get()
      const nextItems = items.map((c) => (c.folderId === id ? { ...c, folderId: null } : c))
      const nextFolders = folders.filter((f) => f.id !== id)
      set({ folders: nextFolders, items: canonicalize(nextFolders, nextItems) })
      void window.nais.invoke(`${ns}:folderDelete`, { id })
    },

    move: (activeKey, overKey) => {
      const { folders, items } = get()
      const next = moveRow(folders, items, activeKey, overKey)
      const order = toOrderEntries(next.folders, next.items)
      set({ ...next, ...stateAfterMove?.(order) })
      void window.nais.invoke(`${ns}:reorder`, { order })
    }
  }
}
