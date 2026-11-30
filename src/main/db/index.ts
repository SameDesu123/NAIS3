import Database from 'better-sqlite3'
import { app } from 'electron'
import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, renameSync, rmSync } from 'fs'
import { join } from 'path'
import { Worker } from 'worker_threads'
import { isLang, type Lang } from '../../shared/i18n'
import {
  migrate,
  openDatabase,
  pruneBackups,
  removeSnapshotTemps,
  writeSnapshot,
  type MigrationWorkerData,
  type MigrationWorkerMessage
} from './migrate'
import { migrations } from './migrations'

let db: Database.Database | null = null

export function getDb(): Database.Database {
  if (!db) throw new Error('DB not initialized — call initDb() first')
  return db
}

/** 복원·종료로 닫힌 뒤에는 false */
export function isDbOpen(): boolean {
  return db !== null
}

export function getDbPath(): string {
  return join(app.getPath('userData'), 'nais3.db')
}

export function getBackupDir(): string {
  return join(app.getPath('userData'), 'backups')
}

/** 업그레이드 직전 DB 원본 복사본 (schema-v{N}/) — backups/와 달리 정리하지 않는다 */
export function getUpgradeBackupDir(): string {
  return join(app.getPath('userData'), 'upgrade-backups')
}

/**
 * DB 열기 + 마이그레이션 (migrate.ts).
 *
 * WAL 모드: 크래시 시에도 커밋된 데이터 보존
 */
export function initDb(): { version: number; path: string; isNewDatabase: boolean } {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  const path = getDbPath()
  // Capture this before SQLite creates the file. An empty settings table does not
  // mean a new installation: older workspaces may already contain user data.
  const isNewDatabase = !existsSync(path)

  db = openDatabase(path)
  migrate(db, getBackupDir(), getUpgradeBackupDir())

  return { version: migrations.length, path, isNewDatabase }
}

export interface WorkspaceInfo {
  language: Lang
  /** 백업·마이그레이션이 남았는지 (진행 창 표시용) */
  pending: boolean
}

/**
 * 남은 마이그레이션을 워커 스레드에서 적용한다. 큰 워크스페이스의 백업·인덱스 생성은 몇 분 걸리는데,
 * 메인 스레드가 그동안 막히면 다시 실행한 쪽의 single-instance 확인에 답하지 못하고
 * 20초 뒤 이 프로세스가 강제 종료된다 — 업그레이드가 실행할 때마다 처음부터 다시 시작된다.
 * DB를 여는 것도 워커에서 한다: 메인 스레드 연결은 닫을 때 큰 WAL을 체크포인트할 수 있다.
 *
 * onOpened는 워커가 DB를 열자마자 그 DB의 언어·남은 업그레이드 여부로 불린다.
 * 마이그레이션 실패는 그 오류로 reject. 워커를 아예 돌리지 못했으면 false —
 * 그때는 initDb가 이전처럼 메인 스레드에서 마이그레이션한다. DB 파일이 없으면 워커 없이 true.
 */
export function migrateInWorker(
  workerFile: string,
  onOpened?: (info: WorkspaceInfo) => void
): Promise<boolean> {
  const workerData: MigrationWorkerData = {
    path: getDbPath(),
    backupDir: getBackupDir(),
    upgradeBackupDir: getUpgradeBackupDir()
  }
  // 새 설치 — initDb가 만들고 마이그레이션한다 (백업이 없어 금방 끝난다)
  if (!existsSync(workerData.path)) return Promise.resolve(true)
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(workerFile, { workerData })
    } catch (error) {
      console.error('DB migration worker failed:', error)
      resolve(false)
      return
    }
    worker.on('message', (message: MigrationWorkerMessage) => {
      if (message.type === 'opened') {
        // 언어 설정이 없는 기존 설치는 한국어 — resolveInitialLanguage와 같은 규칙
        const language = isLang(message.uiLanguage) ? message.uiLanguage : 'ko'
        onOpened?.({ language, pending: message.pending })
      } else if (message.type === 'done') resolve(true)
      else reject(new Error(message.message))
    })
    worker.once('error', (error) => {
      console.error('DB migration worker failed:', error)
      resolve(false)
    })
    // 결과를 보내기 전에 끝난 경우만 해당 — 이미 정해진 Promise는 바뀌지 않는다
    worker.once('exit', () => resolve(false))
  })
}

/** 자동 스냅샷 폴더 — backups/ 바로 아래에 두지 않는다: 업그레이드 직전 스냅샷과 따로 정리한다 */
export function getAutoBackupDir(): string {
  return join(getBackupDir(), 'auto')
}

/** 자동 스냅샷 보관 수 — 하루 1개까지라 약 1주일. 하나하나가 DB 전체 크기다 */
export const AUTO_SNAPSHOTS_KEPT = 7

/**
 * 주기 백업용 스냅샷을 backups/auto/에 남긴다. VACUUM INTO와 달리 SQLite 온라인 백업은 이벤트 루프를
 * 돌며 페이지를 나눠 복사해 큰 DB에서도 메인 스레드를 오래 막지 않는다. 복사 도중 이 연결이 쓴
 * 내용도 결과에 반영된다. 임시 이름으로 받은 뒤 바꿔 달아, 도중에 DB가 닫히거나(복원) 앱이 꺼져도
 * 반쪽 파일이 완성된 백업으로 남지 않는다 (남은 .tmp는 다음 스냅샷 때 정리)
 */
export async function backupNow(): Promise<string> {
  const database = getDb()
  const dir = getAutoBackupDir()
  mkdirSync(dir, { recursive: true })
  removeSnapshotTemps(dir)
  const dest = join(dir, `auto-${snapshotStamp()}.db`)
  const temporary = `${dest}.${randomUUID()}.tmp`
  try {
    await database.backup(temporary)
    renameSync(temporary, dest)
  } finally {
    rmSync(temporary, { force: true })
  }
  pruneBackups(dir, 'auto', AUTO_SNAPSHOTS_KEPT)
  return dest
}

/** 가져오기 직전 스냅샷 보관 수 — 가져올 때마다 DB 전체 크기만큼 쌓인다 */
const IMPORT_SNAPSHOTS_KEPT = 3

/**
 * 백업 가져오기 직전 상태를 backups/pre-import/에 남긴다. 가져오기는 대상 테이블을 비우고 다시
 * 채운다 — 잘못 고른 파일이나 NAIS2 세이브가 기존 캐릭터·프리셋·조각을 덮어도 되돌릴 수 있도록.
 * backups/ 바로 아래에 두지 않는다: 그쪽 정리(10개)가 업그레이드 직전 스냅샷을 밀어내지 않게
 */
export function snapshotBeforeImport(): string {
  return writeTimestampedSnapshot(
    join(getBackupDir(), 'pre-import'),
    'pre-import',
    IMPORT_SNAPSHOTS_KEPT
  )
}

/** 백업으로 되돌리기 직전 스냅샷 보관 수 — 복원을 되돌릴 수 있게 남긴다 */
const RESTORE_SNAPSHOTS_KEPT = 3

/** 앱 내부 백업으로 되돌리기 직전 상태를 backups/pre-restore/에 남긴다 (복원 목록에도 나온다) */
export function snapshotBeforeRestore(): string {
  return writeTimestampedSnapshot(
    join(getBackupDir(), 'pre-restore'),
    'pre-restore',
    RESTORE_SNAPSHOTS_KEPT
  )
}

function writeTimestampedSnapshot(dir: string, prefix: string, keep: number): string {
  mkdirSync(dir, { recursive: true })
  removeSnapshotTemps(dir)
  const dest = join(dir, `${prefix}-${snapshotStamp()}.db`)
  writeSnapshot(getDb(), dest)
  pruneBackups(dir, prefix, keep)
  return dest
}

/** ISO 시각이라 이름순 정렬이 시간순 — pruneBackups가 가장 오래된 것부터 지운다 */
function snapshotStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

export function closeDb(): void {
  db?.close()
  db = null
}
