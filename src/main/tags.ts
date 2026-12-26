import { app } from 'electron'
import { Worker } from 'worker_threads'
import { join } from 'path'
import workerPath from './tags.worker?modulePath'
import { normalizeTagQuery, type TagEntry } from '../shared/tag-search'
import type { TagSearchRequest, TagSearchResponse, TagWorkerData } from './tags-messages'
import { createWorkerClient } from './worker-client'

/**
 * 단부루 태그 자동완성 데이터 (resources/tags.json, 게시물 10건 이상).
 * NAIS2는 이걸 렌더러 번들에 넣었지만, NAIS3는 메인 쪽 워커 스레드에서 lazy 로드 + IPC 검색으로 서빙
 * — 렌더러 메모리/번들에 대용량 데이터를 싣지 않고, 파싱·검색이 메인 스레드도 막지 않는다.
 * 한동안 안 쓰면 워커를 내려 인덱스 메모리를 돌려준다.
 */

export type { TagEntry } from '../shared/tag-search'

const client = createWorkerClient<
  Omit<TagSearchRequest, 'id'>,
  Extract<TagSearchResponse, { items: unknown }>,
  TagEntry[]
>({
  createWorker: () => {
    const workerData: TagWorkerData = {
      tagsPath: join(app.getAppPath(), 'resources', 'tags.json')
    }
    return new Worker(workerPath, { workerData })
  },
  idleTimeoutMs: 10 * 60 * 1000,
  label: 'Tag search worker',
  readResult: (response) => response.items
})

export function searchTags(query: string, limit?: number): Promise<TagEntry[]> {
  // 두 글자 미만은 워커를 깨우지 않는다
  if (normalizeTagQuery(query).length < 2) return Promise.resolve([])
  return client.request({ query, limit })
}
