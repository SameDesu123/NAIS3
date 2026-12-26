import { BrowserWindow } from 'electron'
import { showOpenDialog } from '../dialogs'
import { readFileSync } from 'fs'
import sharp from '../sharp'
import type { CharacterCard, CharacterCardPatch, CharacterFolder } from '../../shared/types'
import { getDb } from '../db'
import { createFolderList } from '../db/folder-list'
import { nextSortOrder, updateRow } from '../db/helpers'
import { t } from '../i18n'

const folderList = createFolderList({ items: 'character_prompts', folders: 'character_folders' })

interface CharRow {
  id: number
  name: string
  prompt: string
  negative_prompt: string
  thumbnail: Buffer | null
  enabled: number
  center_x: number
  center_y: number
  folder_id: number | null
}

export function listCharacters(): { folders: CharacterFolder[]; items: CharacterCard[] } {
  const db = getDb()
  const items = (
    db
      .prepare(
        `SELECT id, name, prompt, negative_prompt, thumbnail, enabled, center_x, center_y, folder_id
         FROM character_prompts ORDER BY sort_order, id`
      )
      .all() as CharRow[]
  ).map((r) => ({
    id: r.id,
    name: r.name,
    prompt: r.prompt,
    negativePrompt: r.negative_prompt,
    thumbnail: r.thumbnail ? r.thumbnail.toString('base64') : '',
    enabled: r.enabled === 1,
    center: { x: r.center_x, y: r.center_y },
    folderId: r.folder_id
  }))

  return { folders: folderList.folders(), items }
}

export function createCharacter(name: string, folderId: number | null): number {
  const db = getDb()
  return Number(
    db
      .prepare('INSERT INTO character_prompts (name, folder_id, sort_order) VALUES (?, ?, ?)')
      .run(name, folderId, nextSortOrder(db, 'character_prompts')).lastInsertRowid
  )
}

export function updateCharacter(id: number, patch: CharacterCardPatch): void {
  updateRow(
    getDb(),
    'character_prompts',
    id,
    {
      name: patch.name,
      prompt: patch.prompt,
      negative_prompt: patch.negativePrompt,
      enabled: patch.enabled,
      center_x: patch.center?.x,
      center_y: patch.center?.y
    },
    { touch: true }
  )
}

export function deleteCharacter(id: number): void {
  getDb().prepare('DELETE FROM character_prompts WHERE id = ?').run(id)
}

/** 카드 복제 — 썸네일 포함, enabled는 꺼서 (실수로 6명 초과 방지) */
export function duplicateCharacter(id: number): number {
  const db = getDb()
  const info = db
    .prepare(
      `INSERT INTO character_prompts
         (name, prompt, negative_prompt, folder, thumbnail, settings_json, enabled, center_x, center_y, folder_id, sort_order)
       SELECT name || ?, prompt, negative_prompt, folder, thumbnail, settings_json, 0, center_x, center_y, folder_id, ?
       FROM character_prompts WHERE id = ?`
    )
    .run(` ${t('ui.copy')}`, nextSortOrder(db, 'character_prompts'), id)
  return Number(info.lastInsertRowid)
}

export const {
  create: createFolder,
  rename: renameFolder,
  setCollapsed: setFolderCollapsed,
  setColor: setFolderColor,
  remove: deleteFolder,
  reorder: reorderCharacters
} = folderList

/** 파일 선택 → 192px webp 썸네일로 저장. 취소하면 null */
export async function pickCharacterThumbnail(id: number): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const result = await showOpenDialog(win, {
    title: t('ui.chooseCharacterImage'),
    properties: ['openFile'],
    filters: [{ name: t('ui.image'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
  })
  if (result.canceled || result.filePaths.length === 0) return null

  const thumbnail = await sharp(readFileSync(result.filePaths[0]))
    .resize(192, 192, { fit: 'cover' })
    .webp({ quality: 82 })
    .toBuffer()

  getDb()
    .prepare(
      `UPDATE character_prompts SET thumbnail = ?, updated_at = datetime('now') WHERE id = ?`
    )
    .run(thumbnail, id)
  return thumbnail.toString('base64')
}

/** 캐릭터 썸네일 제거 (F12) */
export function clearCharacterThumbnail(id: number): void {
  getDb()
    .prepare(
      `UPDATE character_prompts SET thumbnail = NULL, updated_at = datetime('now') WHERE id = ?`
    )
    .run(id)
}
