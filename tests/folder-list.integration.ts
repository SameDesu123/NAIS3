import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createCharacter,
  createFolder,
  deleteFolder,
  listCharacters,
  reorderCharacters,
  setFolderCollapsed,
  setFolderColor,
  updateCharacter
} from '../src/main/characters/repo'
import { closeDb, getDb, initDb } from '../src/main/db'
import { nextSortOrder, updateRow } from '../src/main/db/helpers'
import { createFragment, listFragments, updateFragment } from '../src/main/fragments/repo'
import { charRefRowsByIds, refFolders, vibeRowsByIds } from '../src/main/refs/repo'
import { createPreset, createScene, listPresets, listScenes } from '../src/main/scenes/repo'

const environment = vi.hoisted(() => ({ directory: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => environment.directory, getLocale: () => 'en-US' },
  BrowserWindow: {},
  dialog: {},
  safeStorage: { isEncryptionAvailable: () => false }
}))

describe('sidebar list storage', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'nais3-folder-list-'))
    environment.directory = root
    initDb()
  })
  afterEach(() => {
    closeDb()
    rmSync(root, { recursive: true, force: true })
  })

  it('takes the folder of each item from the folder row above it', () => {
    const [loose, first, second] = ['loose', 'first', 'second'].map((n) => createCharacter(n, null))
    const a = createFolder('A')
    const b = createFolder('B')
    reorderCharacters([
      { type: 'char', id: loose },
      { type: 'folder', id: b },
      { type: 'char', id: second },
      { type: 'folder', id: a },
      { type: 'char', id: first }
    ])
    const { folders, items } = listCharacters()
    expect(folders.map((f) => f.name)).toEqual(['B', 'A'])
    expect(items.map((c) => [c.name, c.folderId])).toEqual([
      ['loose', null],
      ['second', b],
      ['first', a]
    ])
  })

  it('stores folder state and keeps the items of a deleted folder', () => {
    const folder = createFolder('A')
    const id = createCharacter('kept', folder)
    setFolderCollapsed(folder, true)
    setFolderColor(folder, '#ff0000')
    expect(listCharacters().folders).toEqual([
      { id: folder, name: 'A', collapsed: true, color: '#ff0000' }
    ])
    setFolderColor(folder, null)
    expect(listCharacters().folders[0].color).toBeNull()
    deleteFolder(folder)
    expect(listCharacters()).toMatchObject({ folders: [], items: [{ id, folderId: null }] })
  })

  it('keeps vibe and character reference folders apart', () => {
    refFolders.vibe.create('vibe')
    refFolders.charref.create('charref')
    expect(refFolders.vibe.folders().map((f) => f.name)).toEqual(['vibe'])
    expect(refFolders.charref.folders().map((f) => f.name)).toEqual(['charref'])
  })

  it('changes only the given columns and does nothing for an empty patch', () => {
    const id = createCharacter('name', null)
    updateCharacter(id, { enabled: false, center: { x: 0.2, y: 0.8 } })
    updateCharacter(id, {})
    expect(listCharacters().items[0]).toMatchObject({
      name: 'name',
      enabled: false,
      center: { x: 0.2, y: 0.8 }
    })
    expect(() => updateRow(getDb(), 'character_prompts', id, { name: undefined })).not.toThrow()
  })

  it('numbers a duplicate fragment name but lets a fragment keep its own', () => {
    const before = new Set(listFragments().items.map((f) => f.id))
    const first = createFragment('same', null)
    const second = createFragment('same', null)
    updateFragment(first, { name: 'same' })
    const names = listFragments().items.filter((f) => !before.has(f.id))
    expect(names.map((f) => [f.id, f.name])).toEqual([
      [first, 'same'],
      [second, 'same-2']
    ])
    updateFragment(second, { name: 'same' })
    expect(listFragments().items.find((f) => f.id === second)?.name).toBe('same-2')
  })

  it('orders new scenes within their own preset', () => {
    const [preset] = listPresets()
    const other = createPreset('other')
    createScene(other, 'elsewhere')
    const start = nextSortOrder(getDb(), 'gen_scenes', preset.id)
    createScene(preset.id, 'one')
    expect(nextSortOrder(getDb(), 'gen_scenes', preset.id)).toBe(start + 1)
    expect(nextSortOrder(getDb(), 'gen_scenes', other)).toBe(2)
    expect(listScenes(other).map((s) => s.name)).toEqual(['elsewhere'])
  })

  it('returns reference rows in the requested order, including repeats', () => {
    const insert = (table: string, name: string): number =>
      Number(
        getDb()
          .prepare(`INSERT INTO ${table} (name, file_path, sort_order) VALUES (?, ?, 1)`)
          .run(name, `/refs/${name}.png`).lastInsertRowid
      )
    const [v1, v2] = ['v1', 'v2'].map((n) => insert('vibe_images', n))
    const [c1, c2] = ['c1', 'c2'].map((n) => insert('charref_images', n))
    expect(vibeRowsByIds([v2, 999, v1, v2]).map((r) => r.filePath)).toEqual([
      '/refs/v2.png',
      '/refs/v1.png',
      '/refs/v2.png'
    ])
    expect(charRefRowsByIds([c2, c1]).map((r) => r.id)).toEqual([c2, c1])
    expect(vibeRowsByIds([])).toEqual([])
  })
})
