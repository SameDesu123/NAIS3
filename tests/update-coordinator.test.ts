import { describe, expect, it, vi } from 'vitest'
import { GenerationQueue } from '../src/main/queue/generation-queue'
import { UpdateCoordinator, type UpdateStatus } from '../src/main/update-coordinator'
import type { GenerationRequest, QueueItem } from '../src/shared/types'

const REQ = { seed: 1 } as GenerationRequest

function createHarness(options?: {
  autoInstallDelayMs?: number
  manualInstallDelayMs?: number
  startDownload?: () => Promise<void> | void
  performInstall?: () => Promise<void> | void
}): {
  queue: GenerationQueue
  resolvers: ((path: string) => void)[]
  statuses: UpdateStatus[]
  startDownload: ReturnType<typeof vi.fn>
  performInstall: ReturnType<typeof vi.fn>
  coordinator: UpdateCoordinator
} {
  const resolvers: ((path: string) => void)[] = []
  const queue = new GenerationQueue(() => new Promise<string>((resolve) => resolvers.push(resolve)))
  queue.setDelayMs(0)
  const statuses: UpdateStatus[] = []
  const startDownload = vi.fn(options?.startDownload ?? (() => {}))
  const performInstall = vi.fn(options?.performInstall ?? (() => {}))
  const coordinator = new UpdateCoordinator({
    queue,
    startDownload,
    performInstall,
    broadcast: (s) => statuses.push(s),
    autoInstallDelayMs: options?.autoInstallDelayMs ?? 1200,
    manualInstallDelayMs: options?.manualInstallDelayMs ?? 0
  })
  return { queue, resolvers, statuses, startDownload, performInstall, coordinator }
}

describe('UpdateCoordinator', () => {
  it('생성이 없을 때는 다운로드 완료 후 자동으로 설치·재시작한다', async () => {
    vi.useFakeTimers()
    try {
      const { statuses, performInstall, coordinator } = createHarness()

      coordinator.onAvailable('1.0.34')
      coordinator.start()
      coordinator.onProgress(50)
      coordinator.onDownloaded()

      expect(statuses.map((s) => s.state)).toEqual([
        'available',
        'downloading',
        'downloading',
        'downloaded'
      ])
      expect(performInstall).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1200)
      expect(performInstall).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('생성 중 업데이트를 누르면 즉시 큐를 일시정지하고, 다운로드와 현재 장이 끝난 뒤 ready 상태로 대기한다', async () => {
    const { queue, resolvers, statuses, performInstall, coordinator } = createHarness()

    queue.enqueue(REQ, 3)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))

    coordinator.onAvailable('1.0.34')
    coordinator.start()

    // 업데이트 시작 즉시 큐가 일시정지되고 현재 장은 계속 진행된다
    expect(queue.status().paused).toBe(true)
    expect(queue.isGenerating()).toBe(true)

    // 현재 장이 끝나기 전에 다운로드가 먼저 완료되면 waiting 상태로 대기
    coordinator.onDownloaded()
    expect(statuses.at(-1)).toEqual({ state: 'waiting', version: '1.0.34' })
    expect(performInstall).not.toHaveBeenCalled()

    // 현재 장 완료 → 다음 장은 시작하지 않고 ready 상태로 전환
    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(queue.status().running).toBe(false))
    expect(resolvers).toHaveLength(1)
    expect(queue.status().paused).toBe(true)
    expect(statuses.at(-1)).toEqual({ state: 'ready', version: '1.0.34' })
    expect(performInstall).not.toHaveBeenCalled()
  })

  it('현재 장이 다운로드보다 먼저 끝나도 자동 종료하지 않고 ready 상태로 대기한다', async () => {
    const { queue, resolvers, statuses, performInstall, coordinator } = createHarness()

    queue.enqueue(REQ, 2)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))

    coordinator.onAvailable('1.0.34')
    coordinator.start()
    expect(queue.status().paused).toBe(true)

    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(queue.status().running).toBe(false))

    coordinator.onDownloaded()
    expect(statuses.at(-1)).toEqual({ state: 'ready', version: '1.0.34' })
    expect(performInstall).not.toHaveBeenCalled()
  })

  it('다운로드 도중 생성이 시작돼도 완료 시 큐를 일시정지하고 ready로 대기한다', async () => {
    const { queue, resolvers, statuses, performInstall, coordinator } = createHarness()

    coordinator.onAvailable('1.0.34')
    coordinator.start()

    // 다운로드 중에 생성 시작
    queue.enqueue(REQ, 2)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))

    coordinator.onDownloaded()
    expect(queue.status().paused).toBe(true)
    expect(statuses.at(-1)).toEqual({ state: 'waiting', version: '1.0.34' })

    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(queue.status().running).toBe(false))
    expect(statuses.at(-1)).toEqual({ state: 'ready', version: '1.0.34' })
    expect(performInstall).not.toHaveBeenCalled()
  })

  it('자동 재시작 카운트다운(1.2s) 중에 생성이 시작되면 자동 종료를 취소하고 큐를 일시정지한다', async () => {
    vi.useFakeTimers()
    try {
      const { queue, resolvers, statuses, performInstall, coordinator } = createHarness()

      coordinator.onAvailable('1.0.34')
      coordinator.start()
      coordinator.onDownloaded()
      expect(statuses.at(-1)?.state).toBe('downloaded')

      // enqueue의 changed 시점에 자동 종료를 즉시 취소하고 첫 장 실행 전에 큐를 일시정지한다
      queue.enqueue(REQ, 2)
      await Promise.resolve()
      await Promise.resolve()
      expect(resolvers).toHaveLength(0)
      expect(queue.status().paused).toBe(true)
      expect(statuses.at(-1)).toEqual({ state: 'ready', version: '1.0.34' })

      await vi.advanceTimersByTimeAsync(2000)
      expect(performInstall).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ready 상태에서 install()을 호출하면 남은 대기 항목을 취소(씬 예약 복구)한 뒤 설치한다', async () => {
    const { queue, resolvers, performInstall, coordinator } = createHarness()
    const cancelled: QueueItem[] = []
    queue.on('cancelled', (items: QueueItem[]) => cancelled.push(...items))

    queue.enqueueRequests([REQ, REQ], () => {}, [
      { sceneId: 10, castId: '' },
      { sceneId: 11, castId: 'cast-a' }
    ])
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))

    coordinator.onAvailable('1.0.34')
    coordinator.start()
    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(queue.status().running).toBe(false))
    coordinator.onDownloaded()

    coordinator.install()
    expect(cancelled).toHaveLength(1)
    expect(cancelled[0].reservation).toEqual({ sceneId: 11, castId: 'cast-a' })
    await vi.waitFor(() => expect(performInstall).toHaveBeenCalledTimes(1))
  })

  it('ready 상태에서 큐를 재개해 생성 중일 때 install()을 누르면 현재 장 완료 후 자동 설치한다', async () => {
    const { queue, resolvers, statuses, performInstall, coordinator } = createHarness()

    queue.enqueue(REQ, 3)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))

    coordinator.onAvailable('1.0.34')
    coordinator.start()
    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(queue.status().running).toBe(false))
    coordinator.onDownloaded()
    expect(statuses.at(-1)?.state).toBe('ready')

    // 사용자가 큐를 재개해 2번째 장 생성 시작
    queue.resume()
    await vi.waitFor(() => expect(resolvers).toHaveLength(2))

    // 생성 중 재시작 설치 클릭 → 큐 일시정지 + waiting
    coordinator.install()
    expect(queue.status().paused).toBe(true)
    expect(statuses.at(-1)).toEqual({ state: 'waiting', version: '1.0.34' })
    expect(performInstall).not.toHaveBeenCalled()

    // 2번째 장이 끝나면 3번째 대기 항목을 취소하고 설치 실행
    resolvers[1]('/2.png')
    await vi.waitFor(() => expect(performInstall).toHaveBeenCalledTimes(1))
    expect(statuses.at(-1)).toEqual({ state: 'downloaded', version: '1.0.34' })
    expect(queue.hasActive()).toBe(false)
  })

  it('다운로드 오류 후 start()로 다시 시도할 수 있다', async () => {
    let fail = true
    const { statuses, startDownload, coordinator } = createHarness({
      startDownload: () => {
        if (fail) throw new Error('network down')
      }
    })

    coordinator.onAvailable('1.0.34')
    coordinator.start()
    await vi.waitFor(() => expect(statuses.at(-1)?.state).toBe('error'))
    expect(statuses.at(-1)).toEqual({
      state: 'error',
      version: '1.0.34',
      message: 'network down'
    })

    fail = false
    coordinator.start()
    await vi.waitFor(() => expect(startDownload).toHaveBeenCalledTimes(2))
    expect(statuses.at(-1)).toEqual({
      state: 'downloading',
      version: '1.0.34',
      percent: 0
    })
  })
})
