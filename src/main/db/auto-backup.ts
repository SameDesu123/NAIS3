import { readdirSync, statSync } from 'fs'
import { join } from 'path'
import { backupNow, getAutoBackupDir, getDb, getDbPath, isDbOpen } from '.'

/** 자동 스냅샷 사이 최소 간격 — 하루에 한 번까지 */
export const AUTO_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000
/** 실패하면(디스크 부족 등) 이만큼 쉬었다가 다시 해 본다 — 10분마다 DB 전체를 복사하려 들지 않게 */
export const AUTO_BACKUP_RETRY_MS = 60 * 60 * 1000
/** 조건을 확인하는 주기 */
const CHECK_INTERVAL_MS = 10 * 60 * 1000
/** 시작 직후는 창·마이그레이션·검색 색인 등으로 바쁘다 — 조금 지난 뒤 첫 확인 */
const FIRST_CHECK_DELAY_MS = 5 * 60 * 1000

export interface AutoBackupState {
  now: number
  /** 마지막 자동 스냅샷 시각 (없으면 null) */
  lastBackupAt: number | null
  /** 마지막 스냅샷 뒤로 DB가 바뀌었는지 */
  changed: boolean
  /** 생성 중 등 지금은 미뤄야 하는지 */
  busy: boolean
  /** 실패 뒤 다시 시도해도 되는 시각 */
  retryAt: number
}

/** 바뀐 게 있고, 한가하고, 마지막 스냅샷에서 하루가 지났을 때만 */
export function shouldBackUp(state: AutoBackupState): boolean {
  if (state.busy || !state.changed || state.now < state.retryAt) return false
  return state.lastBackupAt === null || state.now - state.lastBackupAt >= AUTO_BACKUP_INTERVAL_MS
}

/** backups/auto/에서 가장 최근 스냅샷의 시각 */
export function newestAutoBackupAt(): number | null {
  const dir = getAutoBackupDir()
  let newest: number | null = null
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return null
  }
  for (const name of names) {
    if (!name.startsWith('auto-') || !name.endsWith('.db')) continue
    try {
      const time = statSync(join(dir, name)).mtimeMs
      if (newest === null || time > newest) newest = time
    } catch {
      // 그사이 정리됐다
    }
  }
  return newest
}

/**
 * DB 내용이 마지막으로 디스크에 쓰인 시각 — 지난 실행에서 바뀐 것을 알아내는 데 쓴다.
 * 깨끗이 닫힌 실행의 쓰기는 체크포인트로 nais3.db에 들어가 있다. -wal은 내용이 있을 때만 본다:
 * 열 때 새로 만든 빈 -wal의 시각은 쓰기가 아니다
 */
function databaseWrittenAt(): number {
  let latest = 0
  try {
    latest = statSync(getDbPath()).mtimeMs
  } catch {
    // 새 설치
  }
  try {
    const wal = statSync(`${getDbPath()}-wal`)
    if (wal.size > 0) latest = Math.max(latest, wal.mtimeMs)
  } catch {
    // -wal이 없을 수 있다
  }
  return latest
}

/** 이 연결이 지금까지 바꾼 행 수 — 늘었으면 그사이 쓰기가 있었다 */
function totalChanges(): number {
  return getDb().prepare('SELECT total_changes()').pluck().get() as number
}

/**
 * 하루 한 번까지, DB가 바뀌었고 생성 중이 아닐 때 backups/auto/에 스냅샷을 남긴다.
 * 바뀜 판정: 이번 실행에서는 이 연결의 total_changes(), 지난 실행에서 바뀐 것은 시작할 때의
 * DB 파일 수정 시각을 마지막 스냅샷과 비교한다. DB가 닫힌 뒤(복원·종료)의 확인은 조용히 건너뛴다.
 * stop으로 멈춘다. check는 주기를 기다리지 않고 한 번 확인한다 (테스트용)
 */
export function startAutoBackup(options: { isBusy: () => boolean }): {
  check: () => Promise<void>
  stop: () => void
} {
  let lastBackupAt = newestAutoBackupAt()
  let changedEarlier = lastBackupAt === null || databaseWrittenAt() > lastBackupAt
  let baseline = totalChanges()
  let retryAt = 0
  let running = false

  const check = async (): Promise<void> => {
    // 복원은 DB를 닫은 채 재시작을 기다린다 — 그사이의 확인은 할 일이 없다
    if (running || !isDbOpen()) return
    running = true
    try {
      const changes = totalChanges()
      const state: AutoBackupState = {
        now: Date.now(),
        lastBackupAt,
        changed: changedEarlier || changes !== baseline,
        busy: options.isBusy(),
        retryAt
      }
      if (!shouldBackUp(state)) return
      await backupNow()
      lastBackupAt = Date.now()
      changedEarlier = false
      // 복사 도중 이 연결이 쓴 것도 스냅샷에 들어갔다
      baseline = totalChanges()
    } catch (error) {
      // DB가 닫혔거나(복원·종료) 디스크가 찼다 — 앱은 계속 쓰고 나중에 다시 해 본다
      console.error('Automatic DB backup failed:', error)
      retryAt = Date.now() + AUTO_BACKUP_RETRY_MS
    } finally {
      running = false
    }
  }

  const first = setTimeout(() => {
    void check()
  }, FIRST_CHECK_DELAY_MS)
  const timer = setInterval(() => {
    void check()
  }, CHECK_INTERVAL_MS)
  return {
    check,
    stop: () => {
      clearTimeout(first)
      clearInterval(timer)
    }
  }
}
