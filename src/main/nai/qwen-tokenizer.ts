import { app } from 'electron'
import { Worker } from 'worker_threads'
import { join } from 'path'
import workerPath from './qwen-tokenizer.worker?modulePath'
import { createWorkerClient } from '../worker-client'
import type {
  QwenTokenizerRequest,
  QwenTokenizerResponse,
  QwenTokenizerWorkerData
} from './qwen-tokenizer-messages'

const client = createWorkerClient<
  Omit<QwenTokenizerRequest, 'id'>,
  Extract<QwenTokenizerResponse, { counts: unknown }>,
  number[]
>({
  createWorker: () => {
    const workerData: QwenTokenizerWorkerData = {
      resourceDir: join(app.getAppPath(), 'resources', 'qwen35')
    }
    return new Worker(workerPath, { workerData })
  },
  idleTimeoutMs: 5 * 60 * 1000,
  label: 'Qwen tokenizer worker',
  readResult: (response) => response.counts
})

export function countQwenTokens(texts: string[]): Promise<number[]> {
  if (texts.length === 0) return Promise.resolve([])
  return client.request({ texts })
}
