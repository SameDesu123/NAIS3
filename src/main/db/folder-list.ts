import type { CharacterOrderEntry, ListFolder } from '../../shared/types'
import { nextSortOrder, updateRow } from './helpers'
import { getDb } from './index'

export interface FolderList {
  folders: () => ListFolder[]
  create: (name: string) => number
  rename: (id: number, name: string) => void
  setCollapsed: (id: number, collapsed: boolean) => void
  setColor: (id: number, color: string | null) => void
  /** Items in the folder are kept and become uncategorized */
  remove: (id: number) => void
  reorder: (order: CharacterOrderEntry[]) => void
}

/** Folder operations shared by every list with collapsible folders (characters, fragments, references) */
export function createFolderList(tables: { items: string; folders: string }): FolderList {
  const { items, folders } = tables
  return {
    folders: () =>
      (
        getDb()
          .prepare(`SELECT id, name, collapsed, color FROM ${folders} ORDER BY sort_order`)
          .all() as { id: number; name: string; collapsed: number; color: string | null }[]
      ).map((f) => ({ id: f.id, name: f.name, collapsed: f.collapsed === 1, color: f.color })),

    create: (name) => {
      const db = getDb()
      return Number(
        db
          .prepare(`INSERT INTO ${folders} (name, sort_order) VALUES (?, ?)`)
          .run(name, nextSortOrder(db, folders)).lastInsertRowid
      )
    },

    rename: (id, name) => updateRow(getDb(), folders, id, { name }),
    setCollapsed: (id, collapsed) => updateRow(getDb(), folders, id, { collapsed }),
    setColor: (id, color) => updateRow(getDb(), folders, id, { color }),

    remove: (id) => {
      const db = getDb()
      db.transaction(() => {
        db.prepare(`UPDATE ${items} SET folder_id = NULL WHERE folder_id = ?`).run(id)
        db.prepare(`DELETE FROM ${folders} WHERE id = ?`).run(id)
      })()
    },

    /**
     * 리스트 전체 순서 반영. 항목의 폴더 소속은 "직전에 나온 폴더 행"으로 파생된다
     * (첫 폴더 행보다 위의 항목 = 미분류). 트랜잭션으로 원자 적용.
     */
    reorder: (order) => {
      const db = getDb()
      const setFolder = db.prepare(`UPDATE ${folders} SET sort_order = ? WHERE id = ?`)
      const setItem = db.prepare(`UPDATE ${items} SET sort_order = ?, folder_id = ? WHERE id = ?`)
      db.transaction(() => {
        let currentFolder: number | null = null
        order.forEach((entry, i) => {
          if (entry.type === 'folder') {
            currentFolder = entry.id
            setFolder.run(i, entry.id)
          } else {
            setItem.run(i, currentFolder, entry.id)
          }
        })
      })()
    }
  }
}
