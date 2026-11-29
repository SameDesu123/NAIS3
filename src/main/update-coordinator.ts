import type { IpcEventMap } from '../shared/types'

export type UpdateStatus = IpcEventMap['update:status']

export interface UpdateQueueControl {
  hasActive(): boolean
  isGenerating(): boolean
  pause(): void
  cancelPendingItems(): unknown
  on(event: 'changed', listener: () => void): unknown
  off(event: 'changed', listener: () => void): unknown
}

export interface UpdateCoordinatorOptions {
  queue: UpdateQueueControl
  startDownload: () => Promise<void> | void
  performInstall: () => Promise<void> | void
  broadcast: (status: UpdateStatus) => void
  /** 생성이 전혀 없을 때 다운로드 완료 후 자동 재시작까지 대기 시간(ms) */
  autoInstallDelayMs?: number
  /** 수동 '재시작하여 설치' 클릭 후 UI가 상태를 그릴 짧은 여유(ms) */
  manualInstallDelayMs?: number
}

/**
 * 업데이트 다운로드·설치와 생성 큐의 협조 상태 머신.
 *
 * - 업데이트 시작 시 생성 큐가 활성 상태면 즉시 일시정지하고, 다운로드·현재 장 완료 뒤
 *   바로 앱을 끄지 않고 'ready'(재시작하여 설치) 상태에서 대기한다.
 * - 다운로드 도중이나 자동 재시작 직전(1.2s)에 생성이 시작돼도 큐를 일시정지하고
 *   자동 종료를 취소해 진행 중인 생성을 보호한다.
 * - 실제 재시작 직전에는 남은 대기 항목을 취소해 씬 예약이 DB로 복구되게 한다.
 */
export class UpdateCoordinator {
  private status: UpdateStatus | null = null
  private availableVersion: string | undefined
  private downloading = false
  private downloaded = false
  private installing = false
  private requireManualInstall = false
  private installPendingAfterGeneration = false
  private installTimer: ReturnType<typeof setTimeout> | null = null
  private readonly autoInstallDelayMs: number
  private readonly manualInstallDelayMs: number

  constructor(private readonly opts: UpdateCoordinatorOptions) {
    this.autoInstallDelayMs = opts.autoInstallDelayMs ?? 1200
    this.manualInstallDelayMs = opts.manualInstallDelayMs ?? 250
    this.opts.queue.on('changed', this.handleQueueChanged)
  }

  getStatus(): UpdateStatus | null {
    return this.status ? { ...this.status } : null
  }

  onAvailable(version: string): void {
    if (this.downloading || this.downloaded || this.installing) return
    this.availableVersion = version
    this.emit({ state: 'available', version })
  }

  onNotAvailable(): void {
    if (this.downloading || this.downloaded || this.installing) return
    this.emit({ state: 'none' })
  }

  start(): void {
    if (this.downloading || this.downloaded || this.installing) return
    if (this.opts.queue.hasActive()) {
      this.requireManualInstall = true
      this.opts.queue.pause()
    } else {
      this.requireManualInstall = false
    }
    this.downloading = true
    this.emit({ state: 'downloading', version: this.availableVersion, percent: 0 })
    void Promise.resolve()
      .then(() => this.opts.startDownload())
      .catch((error) => this.onError(error))
  }

  onProgress(percent: number): void {
    if (!this.downloading) return
    this.emit({
      state: 'downloading',
      version: this.availableVersion,
      percent: Math.round(percent)
    })
  }

  onDownloaded(): void {
    if (this.downloaded) return
    this.downloading = false
    this.downloaded = true
    if (this.opts.queue.hasActive()) {
      this.requireManualInstall = true
      this.opts.queue.pause()
    }
    if (this.opts.queue.isGenerating()) {
      this.emit({ state: 'waiting', version: this.availableVersion })
      return
    }
    if (this.requireManualInstall) {
      this.emit({ state: 'ready', version: this.availableVersion })
      return
    }
    this.scheduleInstall(this.autoInstallDelayMs, true)
  }

  install(): void {
    if (!this.downloaded || this.installing) return
    if (this.opts.queue.isGenerating()) {
      this.opts.queue.pause()
      this.installPendingAfterGeneration = true
      this.emit({ state: 'waiting', version: this.availableVersion })
      return
    }
    this.scheduleInstall(this.manualInstallDelayMs, false)
  }

  onError(error: unknown, options?: { resetDownloaded?: boolean }): void {
    this.clearInstallTimer()
    this.downloading = false
    this.installing = false
    this.installPendingAfterGeneration = false
    if (options?.resetDownloaded) this.downloaded = false
    const message = error instanceof Error ? error.message : String(error)
    this.emit({ state: 'error', version: this.availableVersion, message })
  }

  dispose(): void {
    this.clearInstallTimer()
    this.opts.queue.off('changed', this.handleQueueChanged)
  }

  private readonly handleQueueChanged = (): void => {
    if (!this.downloaded) return

    // 자동 재시작 카운트다운 중에 새 생성이 시작되면 즉시 종료를 취소하고 안전 모드로 전환
    if (this.installTimer !== null && !this.requireManualInstall && this.opts.queue.hasActive()) {
      this.clearInstallTimer()
      this.installing = false
      this.requireManualInstall = true
      this.opts.queue.pause()
      this.emit({
        state: this.opts.queue.isGenerating() ? 'waiting' : 'ready',
        version: this.availableVersion
      })
      return
    }

    if (this.installing) return

    if (this.status?.state === 'waiting' && !this.opts.queue.isGenerating()) {
      if (this.installPendingAfterGeneration) {
        this.installPendingAfterGeneration = false
        this.scheduleInstall(this.manualInstallDelayMs, false)
      } else {
        this.emit({ state: 'ready', version: this.availableVersion })
      }
    }
  }

  private scheduleInstall(delayMs: number, abortIfQueueActive: boolean): void {
    this.clearInstallTimer()
    this.installing = true
    if (!abortIfQueueActive) {
      // 남은 대기 항목은 재시작 직전에 취소해 씬 예약이 SQLite로 복구되게 한다
      this.opts.queue.cancelPendingItems()
    }
    this.emit({ state: 'downloaded', version: this.availableVersion })

    const run = (): void => {
      this.installTimer = null
      if (abortIfQueueActive && this.opts.queue.hasActive()) {
        this.installing = false
        this.requireManualInstall = true
        this.opts.queue.pause()
        this.emit({
          state: this.opts.queue.isGenerating() ? 'waiting' : 'ready',
          version: this.availableVersion
        })
        return
      }
      this.opts.queue.cancelPendingItems()
      void Promise.resolve()
        .then(() => this.opts.performInstall())
        .catch((error) => this.onError(error, { resetDownloaded: true }))
    }

    if (delayMs <= 0) {
      run()
    } else {
      this.installTimer = setTimeout(run, delayMs)
    }
  }

  private clearInstallTimer(): void {
    if (this.installTimer !== null) {
      clearTimeout(this.installTimer)
      this.installTimer = null
    }
  }

  private emit(status: UpdateStatus): void {
    this.status = status
    this.opts.broadcast(status)
  }
}
