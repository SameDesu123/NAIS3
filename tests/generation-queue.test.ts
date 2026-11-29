import { describe, expect, it, vi } from 'vitest'
import type {
  CharacterPromptInput,
  GenerationRequest,
  QueueHalt,
  QueueItem
} from '../src/shared/types'
import { GenerationQueue } from '../src/main/queue/generation-queue'
import { FinishedQueueLog, MAX_FINISHED_QUEUE_ITEMS } from '../src/shared/queue-status'

/** NaiHttpError를 흉내낸 최소 오류 — 큐는 status 필드만 본다 */
class HttpErr extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs?: number
  ) {
    super(`http ${status}`)
    this.name = 'NaiHttpError'
  }
}

/** AnlasGuardError를 흉내낸 오류 — 큐는 haltQueue 필드만 본다 */
class HaltErr extends Error {
  readonly haltQueue = true
}

const REQ = {} as GenerationRequest // count=1이면 seed 접근 없음

const RANDOM_CANDIDATES: CharacterPromptInput[] = [
  { prompt: 'alpha', negativePrompt: '', enabled: true },
  { prompt: 'beta', negativePrompt: '', enabled: true }
]

describe('GenerationQueue 랜덤 캐릭터', () => {
  it('연속 생성의 각 큐 항목마다 후보 캐릭터를 독립 추첨한다', async () => {
    const random = vi
      .spyOn(Math, 'random')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0.75)
      .mockReturnValueOnce(0.75)
    const q = new GenerationQueue(async () => '/img.png')
    q.setDelayMs(0)

    const ids = q.enqueue(
      {
        ...REQ,
        seed: 42,
        characterPrompts: [{ prompt: 'previous', negativePrompt: '', enabled: true }]
      },
      3,
      RANDOM_CANDIDATES
    )

    await vi.waitFor(() => {
      expect(
        q
          .status()
          .items.filter((item) => ids.includes(item.id))
          .every((item) => item.state === 'done')
      ).toBe(true)
    })
    expect(
      q
        .status()
        .items.filter((item) => ids.includes(item.id))
        .map((item) => item.request.characterPrompts.map((character) => character.prompt))
    ).toEqual([['alpha'], ['beta'], ['beta']])
    random.mockRestore()
  })
})

describe('GenerationQueue 생성 간격 랜덤화', () => {
  it('활성화하면 설정한 마이너스 범위까지 생성 간격을 줄인다', async () => {
    vi.useFakeTimers()
    try {
      const startedAt: number[] = []
      const q = new GenerationQueue(
        async () => {
          startedAt.push(Date.now())
          return '/img.png'
        },
        () => 0
      )
      q.setDelayMs(1000, { enabled: true, minusMs: 300, plusMs: 700 })

      q.enqueue(REQ, 2)
      await vi.runAllTimersAsync()

      expect(startedAt[1] - startedAt[0]).toBe(700)
    } finally {
      vi.useRealTimers()
    }
  })

  it('활성화하면 설정한 플러스 범위 안에서 생성 간격을 늘린다', async () => {
    vi.useFakeTimers()
    try {
      const startedAt: number[] = []
      const q = new GenerationQueue(
        async () => {
          startedAt.push(Date.now())
          return '/img.png'
        },
        () => 0.5
      )
      q.setDelayMs(1000, { enabled: true, minusMs: 0, plusMs: 400 })

      q.enqueue(REQ, 2)
      await vi.runAllTimersAsync()

      expect(startedAt[1] - startedAt[0]).toBe(1200)
    } finally {
      vi.useRealTimers()
    }
  })

  it('비활성화하면 기존의 고정 생성 간격을 유지한다', async () => {
    vi.useFakeTimers()
    try {
      const startedAt: number[] = []
      const q = new GenerationQueue(
        async () => {
          startedAt.push(Date.now())
          return '/img.png'
        },
        () => 0
      )
      q.setDelayMs(1000, { enabled: false, minusMs: 300, plusMs: 700 })

      q.enqueue(REQ, 2)
      await vi.runAllTimersAsync()

      expect(startedAt[1] - startedAt[0]).toBe(1000)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('GenerationQueue 재시도', () => {
  it('전이성 오류(429)는 백오프 후 재시도해 성공한다', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const q = new GenerationQueue(async () => {
        calls++
        if (calls === 1) throw new HttpErr(429)
        return '/img.png'
      })
      // 방출 시점의 값을 즉시 읽어 기록 (items 객체는 재사용되므로 나중에 읽으면 뒤덮임)
      const retryingSeen: boolean[] = []
      q.on('changed', (s) => retryingSeen.push(!!s.items[0]?.retrying))
      q.enqueue(REQ, 1)
      await vi.runAllTimersAsync()

      expect(calls).toBe(2)
      expect(q.status().items[0].state).toBe('done')
      expect(q.status().items[0].filePath).toBe('/img.png')
      // 대기 중 retrying=true가 한 번은 방송됐다 (UI 안내용)
      expect(retryingSeen.some(Boolean)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('4xx 클라이언트 오류는 재시도하지 않고 즉시 실패한다', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const q = new GenerationQueue(async () => {
        calls++
        throw new HttpErr(400)
      })
      q.enqueue(REQ, 1)
      await vi.runAllTimersAsync()

      expect(calls).toBe(1)
      expect(q.status().items[0].state).toBe('failed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('전이성 오류가 계속되면 재시도를 소진하고 실패한다 (1 + 3회)', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const q = new GenerationQueue(async () => {
        calls++
        throw new HttpErr(503)
      })
      q.enqueue(REQ, 1)
      await vi.runAllTimersAsync()

      expect(calls).toBe(4)
      expect(q.status().items[0].state).toBe('failed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('백오프 대기 중 취소하면 즉시 취소되고 더는 호출하지 않는다', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const q = new GenerationQueue(async () => {
        calls++
        throw new HttpErr(429)
      })
      const [id] = q.enqueue(REQ, 1)
      // 첫 시도 실패 + 백오프 진입까지만 진행 (백오프 최소 2s라 타이머는 미만료)
      await vi.advanceTimersByTimeAsync(10)
      q.cancel([id])
      await vi.runAllTimersAsync()

      expect(calls).toBe(1)
      expect(q.status().items[0].state).toBe('cancelled')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('GenerationQueue broadcast slimming', () => {
  const SOURCE = { imageBase64: 'SOURCE', maskBase64: 'MASK', strength: 1, noise: 0 }

  it('strips the source image from broadcasts but still passes it to the generate callback', async () => {
    const seen: (GenerationRequest['source'] | undefined)[] = []
    const q = new GenerationQueue(async (request) => {
      seen.push(request.source)
      return '/img.png'
    })
    q.setDelayMs(0)
    const broadcastSources: unknown[] = []
    q.on('changed', (s) => broadcastSources.push(...s.items.map((i) => i.request.source)))

    q.enqueue({ ...REQ, source: SOURCE }, 1)
    await vi.waitFor(() => expect(q.status().items[0].state).toBe('done'))

    expect(seen).toEqual([SOURCE])
    expect(broadcastSources.length).toBeGreaterThan(0)
    expect(broadcastSources.every((s) => s === undefined)).toBe(true)
    expect(q.status().items[0].request).not.toHaveProperty('source')
  })

  it('keeps only the latest MAX_FINISHED_QUEUE_ITEMS finished items, dropping the oldest first', async () => {
    const q = new GenerationQueue(async () => '/img.png')
    q.setDelayMs(0)
    const ids = q.enqueue({ ...REQ, seed: 1 }, MAX_FINISHED_QUEUE_ITEMS + 5)
    await vi.waitFor(() => expect(q.status().running).toBe(false))

    const remaining = q.status().items.map((i) => i.id)
    expect(remaining).toEqual(ids.slice(5))
  })

  it('always includes a just-finished item in its broadcast (even with many later cancellations)', async () => {
    let release!: () => void
    const q = new GenerationQueue(
      () => new Promise<string>((resolve) => (release = () => resolve('/first.png')))
    )
    q.setDelayMs(0)
    const [first] = q.enqueue({ ...REQ, seed: 1 }, 1)
    await vi.waitFor(() => expect(release).toBeDefined())
    const rest = q.enqueue({ ...REQ, seed: 2 }, MAX_FINISHED_QUEUE_ITEMS + 3)
    q.cancel(rest)

    const doneSeen: boolean[] = []
    q.on('changed', (s) => doneSeen.push(s.items.some((i) => i.id === first && i.state === 'done')))
    release()
    await vi.waitFor(() => expect(q.status().running).toBe(false))

    expect(doneSeen.some(Boolean)).toBe(true)
    expect(q.status().items.length).toBe(MAX_FINISHED_QUEUE_ITEMS)
  })

  it('never prunes pending or generating items, even past the limit', async () => {
    const q = new GenerationQueue(() => new Promise<string>(() => {}))
    q.setDelayMs(0)
    const ids = q.enqueue({ ...REQ, seed: 1 }, MAX_FINISHED_QUEUE_ITEMS + 10)
    await vi.waitFor(() => expect(q.status().items[0].state).toBe('generating'))

    expect(q.status().items.map((i) => i.id)).toEqual(ids)
  })
})

describe('FinishedQueueLog', () => {
  it('returns the earliest-finished ids beyond the limit', () => {
    const log = new FinishedQueueLog(2)
    expect(log.record('a')).toEqual([])
    expect(log.record('b')).toEqual([])
    expect(log.record('c')).toEqual(['a'])
    expect(log.record('d')).toEqual(['b'])
  })
})

describe('GenerationQueue 정지 (Anlas 가드)', () => {
  it('보내기 전에 막히면 그 항목과 남은 예약을 취소로 돌리고 이유를 알린다', async () => {
    const generate = vi.fn(async (): Promise<string> => {
      throw new HaltErr('하루 Anlas 상한')
    })
    const q = new GenerationQueue(generate)
    q.setDelayMs(0)
    const halted: QueueHalt[] = []
    const cancelled: string[] = []
    q.on('halted', (halt: QueueHalt) => halted.push(halt))
    q.on('cancelled', (items: QueueItem[]) => cancelled.push(...items.map((item) => item.id)))

    const ids = q.enqueue({ ...REQ, seed: 1 }, 3)

    await vi.waitFor(() => expect(halted).toHaveLength(1))
    expect(halted[0]).toEqual({ reason: '하루 Anlas 상한', stopped: 2 })
    // 재시도하지 않고, 남은 항목은 보내지 않는다
    expect(generate).toHaveBeenCalledTimes(1)
    // 취소 이벤트로 씬 예약이 되돌아간다
    expect([...cancelled].sort()).toEqual([...ids].sort())
    const items = q.status().items
    expect(items.map((item) => item.state)).toEqual(['cancelled', 'cancelled', 'cancelled'])
    expect(items.find((item) => item.id === ids[0])?.error).toBe('하루 Anlas 상한')
  })
})

describe('GenerationQueue 일시정지/재개', () => {
  it('일시정지하면 현재 생성 중인 항목은 완료하고 다음 대기 항목은 보류한 뒤 재개 시 이어간다', async () => {
    const resolvers: ((path: string) => void)[] = []
    const q = new GenerationQueue(() => new Promise<string>((resolve) => resolvers.push(resolve)))
    q.setDelayMs(0)

    const ids = q.enqueue({ ...REQ, seed: 1 }, 3)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))

    q.pause()
    expect(q.status().paused).toBe(true)
    expect(q.isGenerating()).toBe(true)

    // 현재 생성 중인 첫 장 완료 — 두 번째 장은 시작되지 않고 일시정지 상태로 대기
    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(q.status().paused).toBe(true)
    expect(resolvers).toHaveLength(1)
    expect(q.status().items.map((i) => i.state)).toEqual(['done', 'pending', 'pending'])

    // 재개하면 남은 두 장을 순서대로 완료
    q.resume()
    expect(q.status().paused).toBe(false)
    await vi.waitFor(() => expect(resolvers).toHaveLength(2))
    resolvers[1]('/2.png')
    await vi.waitFor(() => expect(resolvers).toHaveLength(3))
    resolvers[2]('/3.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))

    expect(
      q
        .status()
        .items.filter((i) => ids.includes(i.id))
        .map((i) => i.state)
    ).toEqual(['done', 'done', 'done'])
  })

  it('생성 간격 대기 중 일시정지하면 즉시 대기에서 빠져나오고 재개 시 다음 항목을 실행한다', async () => {
    vi.useFakeTimers()
    try {
      const started: number[] = []
      const q = new GenerationQueue(async (req) => {
        started.push(req.seed)
        return `/${req.seed}.png`
      })
      q.setDelayMs(5000)

      q.enqueue({ ...REQ, seed: 10 }, 2)
      await Promise.resolve()
      await Promise.resolve()
      expect(started).toEqual([10])

      // 아직 5초 지연 대기 중 — 일시정지 시 즉시 running=false로 전환
      q.pause()
      await Promise.resolve()
      await Promise.resolve()
      expect(q.status().running).toBe(false)
      expect(q.status().paused).toBe(true)

      await vi.advanceTimersByTimeAsync(10000)
      expect(started).toEqual([10])

      q.resume()
      await vi.runAllTimersAsync()
      expect(started).toEqual([10, 11])
      expect(q.status().paused).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('현재 장이 끝나기 전에 바로 재개하면 멈추지 않고 다음 항목으로 이어진다', async () => {
    const resolvers: ((path: string) => void)[] = []
    const q = new GenerationQueue(() => new Promise<string>((resolve) => resolvers.push(resolve)))
    q.setDelayMs(0)

    q.enqueue({ ...REQ, seed: 1 }, 2)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))

    q.pause()
    expect(q.status().paused).toBe(true)
    q.resume()
    expect(q.status().paused).toBe(false)

    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(resolvers).toHaveLength(2))
    resolvers[1]('/2.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(q.status().items.map((i) => i.state)).toEqual(['done', 'done'])
  })

  it('비어 있는 큐에서는 일시정지되지 않고, 남은 항목이 모두 끝나거나 취소되면 paused가 해제된다', async () => {
    const resolvers: ((path: string) => void)[] = []
    const q = new GenerationQueue(() => new Promise<string>((resolve) => resolvers.push(resolve)))
    q.setDelayMs(0)

    // 빈 큐에선 무시
    q.pause()
    expect(q.status().paused).toBe(false)

    // 1장만 있을 때 일시정지 → 완료되면 paused 자동 해제
    q.enqueue({ ...REQ, seed: 1 }, 1)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))
    q.pause()
    expect(q.status().paused).toBe(true)
    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(q.status().paused).toBe(false)

    // 일시정지된 대기 항목을 모두 취소하면 paused 자동 해제
    const ids = q.enqueue({ ...REQ, seed: 2 }, 2)
    await vi.waitFor(() => expect(resolvers).toHaveLength(2))
    q.pause()
    resolvers[1]('/2.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(q.status().paused).toBe(true)

    q.cancel([ids[1]])
    expect(q.status().paused).toBe(false)
    expect(q.hasActive()).toBe(false)
  })

  it('cancelPendingItems는 대기 항목만 취소하고 cancelled 이벤트를 낸다', async () => {
    const resolvers: ((path: string) => void)[] = []
    const q = new GenerationQueue(() => new Promise<string>((resolve) => resolvers.push(resolve)))
    q.setDelayMs(0)
    const cancelled: string[] = []
    q.on('cancelled', (items: QueueItem[]) => cancelled.push(...items.map((i) => i.id)))

    const ids = q.enqueue({ ...REQ, seed: 1 }, 3)
    await vi.waitFor(() => expect(resolvers).toHaveLength(1))

    q.pause()
    const removed = q.cancelPendingItems()
    expect(removed.map((i) => i.id)).toEqual([ids[1], ids[2]])
    expect(cancelled).toEqual([ids[1], ids[2]])
    expect(q.isGenerating()).toBe(true)

    resolvers[0]('/1.png')
    await vi.waitFor(() => expect(q.status().running).toBe(false))
    expect(q.status().paused).toBe(false)
  })
})
