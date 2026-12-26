import type { Worker } from 'worker_threads'

interface PendingRequest<Result> {
  resolve: (result: Result) => void
  reject: (error: Error) => void
}

export interface WorkerClientOptions<Success, Result> {
  createWorker: () => Worker
  /** The worker is terminated after this long without requests, to give its memory back */
  idleTimeoutMs: number
  /** Used in the error when the worker dies, e.g. `Tag search worker exited with code 1` */
  label: string
  readResult: (response: Success) => Result
}

export type WorkerResponse<Success> = (Success & { id: number }) | { id: number; error: string }

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * Request/response calls to a worker thread that starts on first use and stops when idle.
 * The worker answers each `{ id, ...payload }` with the same id plus a result or an `error`.
 */
export function createWorkerClient<Payload extends object, Success extends object, Result>({
  createWorker,
  idleTimeoutMs,
  label,
  readResult
}: WorkerClientOptions<Success, Result>): { request: (payload: Payload) => Promise<Result> } {
  let worker: Worker | null = null
  let nextRequestId = 1
  let idleTimer: NodeJS.Timeout | null = null
  const pending = new Map<number, PendingRequest<Result>>()

  const clearIdleTimer = (): void => {
    if (!idleTimer) return
    clearTimeout(idleTimer)
    idleTimer = null
  }

  const rejectPending = (error: Error): void => {
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }

  const scheduleIdleTermination = (): void => {
    clearIdleTimer()
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (pending.size > 0 || !worker) return
      const idleWorker = worker
      worker = null
      void idleWorker.terminate()
    }, idleTimeoutMs)
    idleTimer.unref()
  }

  const getWorker = (): Worker => {
    if (worker) return worker
    const created = createWorker()
    worker = created
    created.unref()

    created.on('message', (response: WorkerResponse<Success>) => {
      const request = pending.get(response.id)
      if (!request) return
      pending.delete(response.id)
      if ('error' in response) request.reject(new Error(response.error))
      else request.resolve(readResult(response))
      if (pending.size === 0) scheduleIdleTermination()
    })

    created.on('error', (error) => {
      if (worker !== created) return
      worker = null
      clearIdleTimer()
      rejectPending(toError(error))
    })

    created.on('exit', (code) => {
      if (worker !== created) return
      worker = null
      clearIdleTimer()
      if (code !== 0) rejectPending(new Error(`${label} exited with code ${code}`))
    })

    return created
  }

  return {
    request: (payload) => {
      clearIdleTimer()
      return new Promise((resolve, reject) => {
        const id = nextRequestId++
        pending.set(id, { resolve, reject })
        try {
          getWorker().postMessage({ ...payload, id })
        } catch (error) {
          pending.delete(id)
          if (pending.size === 0) scheduleIdleTermination()
          reject(toError(error))
        }
      })
    }
  }
}
