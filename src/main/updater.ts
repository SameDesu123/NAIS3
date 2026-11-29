import electronUpdater from 'electron-updater'
import { app, shell } from 'electron'
import { execFile } from 'child_process'
import { createWriteStream } from 'fs'
import { access, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, join, resolve } from 'path'
import { promisify } from 'util'
import { broadcast } from './ipc'
import { t } from './i18n'
import type { GenerationQueue } from './queue/generation-queue'
import { UpdateCoordinator, type UpdateStatus } from './update-coordinator'

// electron-updater는 CJS — ESM에서 named import가 깨질 수 있어 default에서 구조분해
const { autoUpdater } = electronUpdater
const execFileP = promisify(execFile)

const REPO = 'sunanakgo/NAIS3'
const RELEASE_PAGE = `https://github.com/${REPO}/releases/latest`

let coordinator: UpdateCoordinator | null = null

/**
 * 자동 업데이트.
 * - Windows: electron-updater (서명 불필요, 표준 경로)
 * - macOS: 커스텀 — Squirrel.Mac이 Apple 서명을 요구하므로, 앱이 직접 zip을 받아
 *   압축을 풀어 대기시켜 두고, 실제 재시작 시점에 .app을 교체한다 (Tauri 방식).
 *   최초 설치 때만 Gatekeeper를 넘기면 이후 업데이트 파일은 앱이 받은 것이라 quarantine이 없어
 *   재실행에 문제 없음.
 */
export function setupUpdater(queue: GenerationQueue): void {
  if (!app.isPackaged) return // dev에선 확인 안 함

  if (process.platform === 'darwin') {
    coordinator = new UpdateCoordinator({
      queue,
      startDownload: downloadAndStageMac,
      performInstall: installMacUpdate,
      broadcast: (status) => broadcast('update:status', status)
    })
    void checkMacUpdate()
    setInterval(() => void checkMacUpdate(), 6 * 60 * 60 * 1000)
    return
  }

  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true

  coordinator = new UpdateCoordinator({
    queue,
    startDownload: async () => {
      await autoUpdater.downloadUpdate()
    },
    performInstall: () => {
      autoUpdater.quitAndInstall()
    },
    broadcast: (status) => broadcast('update:status', status)
  })

  autoUpdater.on('update-available', (info) => {
    coordinator?.onAvailable(info.version)
  })
  autoUpdater.on('update-not-available', () => {
    coordinator?.onNotAvailable()
  })
  autoUpdater.on('download-progress', (p) => {
    coordinator?.onProgress(p.percent)
  })
  autoUpdater.on('update-downloaded', () => {
    coordinator?.onDownloaded()
  })
  autoUpdater.on('error', (err) => {
    coordinator?.onError(err)
  })

  void autoUpdater.checkForUpdates().catch(() => {
    /* 네트워크 오류 등은 조용히 무시 (버튼은 안 뜸) */
  })
  setInterval(
    () => {
      void autoUpdater.checkForUpdates().catch(() => {})
    },
    6 * 60 * 60 * 1000
  )
}

/** 다운로드 시작 (타이틀바/설정 버튼 클릭) */
export function startUpdateDownload(): void {
  coordinator?.start()
}

/** 준비된 업데이트를 설치·재시작 (타이틀바/설정 '재시작하여 설치' 버튼 클릭) */
export function installUpdate(): void {
  coordinator?.install()
}

/** 현재 업데이트 상태 (렌더러 리로드 시 복원용) */
export function getUpdateStatus(): UpdateStatus | null {
  return coordinator?.getStatus() ?? null
}

// ─── macOS 커스텀 업데이터 ───────────────────────────────────────────

interface GhAsset {
  name: string
  browser_download_url: string
  size: number
}

interface MacStagedUpdate {
  tmp: string
  newApp: string
}

let macAsset: GhAsset | null = null
let macStaged: MacStagedUpdate | null = null

function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) > (pb[i] ?? 0)) return true
    if ((pa[i] ?? 0) < (pb[i] ?? 0)) return false
  }
  return false
}

async function checkMacUpdate(): Promise<void> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' }
    })
    if (!res.ok) return
    const rel = (await res.json()) as { tag_name?: string; assets?: GhAsset[] }
    const version = String(rel.tag_name ?? '').replace(/^v/, '')
    if (!version || !isNewer(version, app.getVersion())) {
      coordinator?.onNotAvailable()
      return
    }
    // 아키텍처에 맞는 mac zip (예: nais3-1.0.1-arm64-mac.zip)
    const asset = (rel.assets ?? []).find((a) => a.name.endsWith(`${process.arch}-mac.zip`))
    if (!asset) return
    macAsset = asset
    coordinator?.onAvailable(version)
  } catch {
    /* 조용히 무시 */
  }
}

async function downloadAndStageMac(): Promise<void> {
  const asset = macAsset
  if (!asset) return
  if (macStaged) {
    void rm(macStaged.tmp, { recursive: true, force: true }).catch(() => {})
    macStaged = null
  }
  let tmp: string | null = null
  try {
    // 1. zip 다운로드 (진행률 브로드캐스트)
    const res = await fetch(asset.browser_download_url)
    if (!res.ok || !res.body) throw new Error(t('ui.downloadFailedValue', res.status))
    tmp = await mkdtemp(join(tmpdir(), 'nais3-update-'))
    const zipPath = join(tmp, asset.name)
    const out = createWriteStream(zipPath)
    const reader = res.body.getReader()
    let received = 0
    let lastPct = -1
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      out.write(value)
      received += value.length
      const pct = Math.min(99, Math.round((received / asset.size) * 100))
      if (pct !== lastPct) {
        lastPct = pct
        coordinator?.onProgress(pct)
      }
    }
    await new Promise<void>((res2, rej) => out.end((e?: Error) => (e ? rej(e) : res2())))

    // 2. 압축 해제 (ditto — 심볼릭 링크·번들 구조 보존) 및 번들 검증
    const extractDir = join(tmp, 'extracted')
    await execFileP('ditto', ['-xk', zipPath, extractDir])
    const appBundle = resolve(app.getPath('exe'), '../../..') // .../NAIS3.app
    const newApp = join(extractDir, basename(appBundle))
    await access(join(newApp, 'Contents', 'Info.plist'))

    // 번들 교체는 실행 중인 앱에 영향을 주지 않도록 실제 재시작 시점(installMacUpdate)으로 미룬다
    macStaged = { tmp, newApp }
    coordinator?.onDownloaded()
  } catch (e) {
    if (tmp) void rm(tmp, { recursive: true, force: true }).catch(() => {})
    void shell.openExternal(RELEASE_PAGE)
    throw new Error(
      t(
        'ui.automaticInstallFailedOpeningTheReleasePageValue',
        e instanceof Error ? e.message : String(e)
      )
    )
  }
}

async function installMacUpdate(): Promise<void> {
  const staged = macStaged
  macStaged = null
  if (!staged) return
  try {
    // 3. .app 교체: 현재 번들을 옆으로 치우고 새 번들을 제자리에 (mv는 볼륨 경계도 처리)
    const appBundle = resolve(app.getPath('exe'), '../../..') // .../NAIS3.app
    const oldApp = `${appBundle}.old-${process.pid}`
    await execFileP('mv', [appBundle, oldApp])
    try {
      await execFileP('mv', [staged.newApp, appBundle])
    } catch (e) {
      await execFileP('mv', [oldApp, appBundle]) // 실패 시 원복
      throw e
    }
    void rm(oldApp, { recursive: true, force: true }).catch(() => {})
    void rm(staged.tmp, { recursive: true, force: true }).catch(() => {})

    // 4. 재시작
    app.relaunch()
    app.exit(0)
  } catch (e) {
    void rm(staged.tmp, { recursive: true, force: true }).catch(() => {})
    // 권한 부족 등으로 실패하면 릴리즈 페이지로 폴백
    void shell.openExternal(RELEASE_PAGE)
    throw new Error(
      t(
        'ui.automaticInstallFailedOpeningTheReleasePageValue',
        e instanceof Error ? e.message : String(e)
      )
    )
  }
}
