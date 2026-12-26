import { EventEmitter } from 'events'
import type { Worker } from 'worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkerClient } from '../src/main/worker-client'

class FakeWorker extends EventEmitter {
  sent: { id: number; text: string }[] = []
  terminate = vi.fn(async () => 0)
  unref = vi.fn()
  postMessage(message: { id: number; text: string }): void {
    this.sent.push(message)
  }
}

const IDLE_MS = 1000

describe('worker client', () => {
  let workers: FakeWorker[]
  const createClient = (
    create: () => FakeWorker = () => new FakeWorker()
  ): { request: (payload: { text: string }) => Promise<string> } =>
    createWorkerClient<{ text: string }, { value: string }, string>({
      createWorker: () => {
        const worker = create()
        workers.push(worker)
        return worker as unknown as Worker
      },
      idleTimeoutMs: IDLE_MS,
      label: 'Test worker',
      readResult: (response) => response.value
    })

  beforeEach(() => {
    vi.useFakeTimers()
    workers = []
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts one worker lazily and matches out-of-order answers by id', async () => {
    const client = createClient()
    expect(workers).toHaveLength(0)
    const first = client.request({ text: 'a' })
    const second = client.request({ text: 'b' })
    expect(workers).toHaveLength(1)
    const [a, b] = workers[0].sent
    workers[0].emit('message', { id: b.id, value: 'B' })
    workers[0].emit('message', { id: a.id, value: 'A' })
    await expect(first).resolves.toBe('A')
    await expect(second).resolves.toBe('B')
  })

  it('rejects only the request whose answer is an error', async () => {
    const client = createClient()
    const failed = client.request({ text: 'a' })
    const ok = client.request({ text: 'b' })
    const [a, b] = workers[0].sent
    workers[0].emit('message', { id: a.id, error: 'nope' })
    workers[0].emit('message', { id: b.id, value: 'B' })
    await expect(failed).rejects.toThrow('nope')
    await expect(ok).resolves.toBe('B')
  })

  it('rejects what is waiting when the worker dies, then starts a new one', async () => {
    const client = createClient()
    const waiting = client.request({ text: 'a' })
    workers[0].emit('exit', 3)
    await expect(waiting).rejects.toThrow('Test worker exited with code 3')
    void client.request({ text: 'b' })
    expect(workers).toHaveLength(2)
  })

  it('terminates only after the idle time has passed with nothing waiting', async () => {
    const client = createClient()
    const first = client.request({ text: 'a' })
    workers[0].emit('message', { id: workers[0].sent[0].id, value: 'A' })
    await first
    vi.advanceTimersByTime(IDLE_MS - 1)
    const second = client.request({ text: 'b' })
    vi.advanceTimersByTime(IDLE_MS * 2)
    expect(workers[0].terminate).not.toHaveBeenCalled()
    workers[0].emit('message', { id: workers[0].sent[1].id, value: 'B' })
    await second
    vi.advanceTimersByTime(IDLE_MS)
    expect(workers[0].terminate).toHaveBeenCalledOnce()
  })

  it('still becomes idle when a message cannot be posted', async () => {
    const client = createClient(() => {
      const worker = new FakeWorker()
      worker.postMessage = () => {
        throw new Error('could not be cloned')
      }
      return worker
    })
    await expect(client.request({ text: 'a' })).rejects.toThrow('could not be cloned')
    vi.advanceTimersByTime(IDLE_MS)
    expect(workers[0].terminate).toHaveBeenCalledOnce()
  })
})
