// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcEventMap, QueueItem, QueueItemState, QueueStatus } from '../src/shared/types'

const toast = vi.fn()
const askConfirm = vi.fn(async () => true)
vi.mock('../src/renderer/src/stores/toast-store', () => ({ toast }))
vi.mock('../src/renderer/src/stores/dialog-store', () => ({ askConfirm }))

const { useGenerationStore } = await import('../src/renderer/src/stores/generation-store')
const { bindUpdateEvents, useUpdateStore } = await import('../src/renderer/src/stores/update-store')

function item(id: string, state: QueueItemState): QueueItem {
  return { id, state, request: {} as QueueItem['request'] }
}

function queueStatus(items: QueueItem[], paused = false): QueueStatus {
  return {
    items,
    running: items.some((i) => i.state === 'generating'),
    paused,
    delayMs: 0
  }
}

describe('useUpdateStore', () => {
  let invoke: ReturnType<typeof vi.fn>
  let emitUpdate: (payload: IpcEventMap['update:status']) => void
  let unbind: () => void

  beforeEach(() => {
    toast.mockClear()
    askConfirm.mockReset()
    askConfirm.mockResolvedValue(true)
    invoke = vi.fn(async (channel: string) => {
      if (channel === 'update:status') return null
      return undefined
    })
    Object.defineProperty(window, 'nais', {
      configurable: true,
      value: {
        invoke,
        on: vi.fn((channel: string, handler: (payload: unknown) => void) => {
          if (channel === 'update:status') emitUpdate = handler as typeof emitUpdate
          return () => {}
        })
      }
    })
    useGenerationStore.setState({ queue: queueStatus([]) })
    useUpdateStore.setState({ status: 'idle', version: undefined, percent: 0, error: undefined })
    unbind = bindUpdateEvents()
  })

  afterEach(() => unbind())

  it('생성 중 업데이트를 시작하면 일시정지 안내 토스트를 띄우고 update:start를 호출한다', () => {
    useGenerationStore.setState({
      queue: queueStatus([item('a', 'generating'), item('b', 'pending')])
    })
    useUpdateStore.setState({ status: 'available', version: '1.0.34' })

    useUpdateStore.getState().start()

    expect(toast).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('update:start', undefined)
    expect(useUpdateStore.getState().status).toBe('downloading')
  })

  it('ready 상태가 되면 알림 토스트를 띄우고, 비활성 상태면 확인 없이 바로 update:install을 호출한다', async () => {
    emitUpdate({ state: 'ready', version: '1.0.34' })
    expect(useUpdateStore.getState().status).toBe('ready')
    expect(toast).toHaveBeenCalledTimes(1)

    await useUpdateStore.getState().install()
    expect(askConfirm).not.toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledWith('update:install', undefined)
  })

  it('일시정지된 대기 항목이 남아 있으면 확인 대화상자 후 install을 호출한다', async () => {
    useGenerationStore.setState({ queue: queueStatus([item('b', 'pending')], true) })
    useUpdateStore.setState({ status: 'ready', version: '1.0.34' })

    askConfirm.mockResolvedValueOnce(false)
    await useUpdateStore.getState().install()
    expect(askConfirm).toHaveBeenCalledTimes(1)
    expect(invoke).not.toHaveBeenCalledWith('update:install', undefined)

    askConfirm.mockResolvedValueOnce(true)
    await useUpdateStore.getState().install()
    expect(askConfirm).toHaveBeenCalledTimes(2)
    expect(invoke).toHaveBeenCalledWith('update:install', undefined)
  })

  it('마운트 시 update:status로 기존 ready 상태를 복원하되 중복 토스트는 띄우지 않는다', async () => {
    unbind()
    toast.mockClear()
    useUpdateStore.setState({ status: 'idle', version: undefined, percent: 0, error: undefined })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'update:status') return { state: 'ready', version: '1.0.34' }
      return undefined
    })

    unbind = bindUpdateEvents()
    await vi.waitFor(() => expect(useUpdateStore.getState().status).toBe('ready'))
    expect(useUpdateStore.getState().version).toBe('1.0.34')
    expect(toast).not.toHaveBeenCalled()
  })
})
