import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listRecoverableBackups } from '../src/main/backup/recovery'
import {
  AUTO_SNAPSHOTS_KEPT,
  backupNow,
  closeDb,
  getAutoBackupDir,
  getDb,
  getDbPath,
  initDb
} from '../src/main/db'
import {
  AUTO_BACKUP_INTERVAL_MS,
  AUTO_BACKUP_RETRY_MS,
  shouldBackUp,
  startAutoBackup,
  type AutoBackupState
} from '../src/main/db/auto-backup'
import { pruneBackups } from '../src/main/db/migrate'

const environment = vi.hoisted(() => ({ directory: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => environment.directory, getLocale: () => 'en' },
  BrowserWindow: {},
  dialog: {}
}))

const HOUR = 60 * 60 * 1000

function addCharacter(name: string): void {
  getDb()
    .prepare('INSERT INTO character_prompts (name, prompt) VALUES (?, ?)')
    .run(name, `${name} prompt`)
}

const autoBackups = (): string[] =>
  readdirSync(getAutoBackupDir())
    .filter((name) => name.endsWith('.db'))
    .sort()

function setModified(path: string, time: number): void {
  utimesSync(path, new Date(time), new Date(time))
}

let schedulers: { stop: () => void }[] = []
function scheduler(isBusy = (): boolean => false): ReturnType<typeof startAutoBackup> {
  const started = startAutoBackup({ isBusy })
  schedulers.push(started)
  return started
}

beforeEach(() => {
  environment.directory = mkdtempSync(join(tmpdir(), 'nais3-auto-backup-'))
  initDb()
})

afterEach(() => {
  for (const started of schedulers) started.stop()
  schedulers = []
  vi.useRealTimers()
  closeDb()
  rmSync(environment.directory, { recursive: true, force: true })
})

describe('pruneBackups', () => {
  function touch(dir: string, names: string[]): void {
    mkdirSync(dir, { recursive: true })
    for (const name of names) writeFileSync(join(dir, name), '')
  }

  it('keeps the newest upgrade snapshots by version number, not by text order', () => {
    const dir = join(environment.directory, 'prune')
    touch(dir, ['pre-migration-v8.db', 'pre-migration-v9.db', 'pre-migration-v10.db'])
    touch(dir, ['pre-migration-v11.db'])

    pruneBackups(dir, 'pre-migration', 2)

    expect(readdirSync(dir).sort()).toEqual(['pre-migration-v10.db', 'pre-migration-v11.db'])
  })

  it('counts only files with its own prefix', () => {
    const dir = join(environment.directory, 'prune')
    touch(dir, [
      'auto-2026-01-01T00-00-00-000Z.db',
      'auto-2026-01-02T00-00-00-000Z.db',
      'pre-migration-v19.db',
      'notes.db',
      'auto-2026-01-03T00-00-00-000Z.db.1234.tmp'
    ])

    pruneBackups(dir, 'pre-migration', 0)
    pruneBackups(dir, 'auto', 1)

    expect(readdirSync(dir).sort()).toEqual([
      'auto-2026-01-02T00-00-00-000Z.db',
      'auto-2026-01-03T00-00-00-000Z.db.1234.tmp',
      'notes.db'
    ])
  })
})

describe('backupNow', () => {
  it('writes a readable snapshot to backups/auto and lists it for recovery', async () => {
    addCharacter('kept')

    const path = await backupNow()

    expect(path.startsWith(getAutoBackupDir())).toBe(true)
    const copy = new Database(path, { readonly: true })
    try {
      expect(copy.prepare('SELECT name FROM character_prompts').pluck().all()).toEqual(['kept'])
    } finally {
      copy.close()
    }
    expect(readdirSync(getAutoBackupDir()).filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect(listRecoverableBackups().items.map((item) => [item.id, item.kind])).toEqual([
      [`backups/auto/${autoBackups()[0]}`, 'auto']
    ])
  })

  it(`keeps the newest ${AUTO_SNAPSHOTS_KEPT} snapshots and never touches upgrade snapshots`, async () => {
    mkdirSync(getAutoBackupDir(), { recursive: true })
    const older = Array.from(
      { length: AUTO_SNAPSHOTS_KEPT },
      (_, i) => `auto-2026-01-0${i + 1}T00-00-00-000Z.db`
    )
    for (const name of older) writeFileSync(join(getAutoBackupDir(), name), '')
    const upgrade = join(environment.directory, 'backups', 'pre-migration-v19.db')
    writeFileSync(upgrade, '')

    const newest = await backupNow()

    expect(autoBackups()).toEqual([...older.slice(1), basename(newest)])
    expect(readdirSync(join(environment.directory, 'backups'))).toContain('pre-migration-v19.db')
  })
})

describe('shouldBackUp', () => {
  const base: AutoBackupState = {
    now: 10 * AUTO_BACKUP_INTERVAL_MS,
    lastBackupAt: null,
    changed: true,
    busy: false,
    retryAt: 0
  }

  it('backs up a changed workspace once a day while idle', () => {
    expect(shouldBackUp(base)).toBe(true)
    expect(shouldBackUp({ ...base, lastBackupAt: base.now - AUTO_BACKUP_INTERVAL_MS })).toBe(true)
    expect(shouldBackUp({ ...base, lastBackupAt: base.now - AUTO_BACKUP_INTERVAL_MS + 1 })).toBe(
      false
    )
  })

  it('waits while busy, unchanged, or cooling down after a failure', () => {
    expect(shouldBackUp({ ...base, busy: true })).toBe(false)
    expect(shouldBackUp({ ...base, changed: false })).toBe(false)
    expect(shouldBackUp({ ...base, retryAt: base.now + 1 })).toBe(false)
  })
})

describe('startAutoBackup', () => {
  it('takes a first snapshot, then one a day only after changes', async () => {
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    const backups = scheduler()

    await backups.check()
    expect(autoBackups()).toHaveLength(1)

    addCharacter('same day')
    await backups.check()
    expect(autoBackups()).toHaveLength(1)

    vi.setSystemTime(start + 25 * HOUR)
    await backups.check()
    expect(autoBackups()).toHaveLength(2)

    vi.setSystemTime(start + 50 * HOUR)
    await backups.check()
    expect(autoBackups()).toHaveLength(2)

    addCharacter('next day')
    await backups.check()
    expect(autoBackups()).toHaveLength(3)
  })

  it('waits while generation is running', async () => {
    let busy = true
    const backups = scheduler(() => busy)

    await backups.check()
    expect(autoBackups()).toHaveLength(0)

    busy = false
    await backups.check()
    expect(autoBackups()).toHaveLength(1)
  })

  it('sees changes from an earlier run by the database file time', async () => {
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start + 25 * HOUR })
    await backupNow()
    const [snapshot] = autoBackups()
    setModified(join(getAutoBackupDir(), snapshot), start)
    getDb().pragma('wal_checkpoint(TRUNCATE)')

    setModified(getDbPath(), start - HOUR)
    await scheduler().check()
    expect(autoBackups()).toHaveLength(1)

    vi.setSystemTime(start + 26 * HOUR)
    setModified(getDbPath(), start + HOUR)
    await scheduler().check()
    expect(autoBackups()).toHaveLength(2)
  })

  it('skips checks after the database is closed and retries later after a failure', async () => {
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    const backups = scheduler()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    rmSync(join(environment.directory, 'backups'), { recursive: true, force: true })
    writeFileSync(join(environment.directory, 'backups'), 'not a folder')
    await backups.check()
    expect(error).toHaveBeenCalledTimes(1)

    rmSync(join(environment.directory, 'backups'))
    await backups.check()
    expect(readdirSync(environment.directory)).not.toContain('backups')

    vi.setSystemTime(start + AUTO_BACKUP_RETRY_MS)
    await backups.check()
    expect(autoBackups()).toHaveLength(1)

    closeDb()
    await backups.check()
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })
})
