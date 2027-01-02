import { expect, it, vi } from 'vitest'
import { GenerationTools } from '../src/main/mcp/tools'
import { GenerationQueue } from '../src/main/queue/generation-queue'
import { mcpDefaults, type McpState } from '../src/shared/mcp'
import type { GenerationRequest } from '../src/shared/types'

type CallResult = ReturnType<GenerationTools['call']>
function setup(): {
  tools: GenerationTools
  queue: GenerationQueue
  events: McpState['activity']
  settings: McpState['settings']
  usage: McpState['usage']
  estimate: ReturnType<typeof vi.fn>
  render: ReturnType<typeof vi.fn>
  call: (name: string, args?: object) => CallResult
  submit: (extra?: object) => Promise<string[]>
} {
  const settings = { ...mcpDefaults, enabled: true }
  const events: McpState['activity'] = []
  const usage = { hourly: 0, daily: 0, anlas: 0 }
  const estimate = vi.fn(async () => ({ cost: 0, blocked: false }))
  const render = vi.fn(async () => Buffer.from('preview'))
  const queue = new GenerationQueue(async () => '/private/file.png')
  const tools = new GenerationTools({
    queue,
    settings: () => settings,
    usage: () => usage,
    record: (e) => events.push(e),
    estimate,
    render
  })
  const call = (name: string, args: object = {}): CallResult => tools.call(name, args, () => true)
  async function submit(extra: object = {}): Promise<string[]> {
    const result = await call('generate_image', { prompt: 'secret', ...extra })
    expect(result.isError).toBeFalsy()
    return JSON.parse((result.content[0] as { text: string }).text).job_ids as string[]
  }
  return { tools, queue, events, settings, usage, estimate, render, call, submit }
}
it('advertises only enabled tools and never exposes account, path or library inputs', async () => {
  const { settings, tools, call, estimate } = setup()
  expect(tools.list().map((t) => (t as { name: string }).name)).toEqual([
    'get_status',
    'list_models',
    'estimate_cost'
  ])
  expect((await call('generate_image', { prompt: 'secret' })).isError).toBe(true)
  settings.generation = true
  for (const extra of [
    { sceneId: 1 },
    { vibeIds: [1] },
    { filePath: 'path' },
    { count: 0 },
    { width: 65 },
    { model: 'unknown' }
  ]) {
    expect((await call('generate_image', { prompt: 'secret', ...extra })).isError).toBe(true)
  }
  expect(estimate).not.toHaveBeenCalled()
  settings.images = true
  expect(tools.list()).toHaveLength(8)
})
it('isolates UI jobs, prevents duplicate submissions, and returns only approved image data', async () => {
  const { queue, tools, settings, submit, call, events, render } = setup()
  settings.generation = true
  settings.images = true
  const [local] = queue.enqueue({ prompt: 'local', seed: 1 } as GenerationRequest, 1)
  const [id] = await submit({ idempotency_key: 'unique' })
  expect(await submit({ idempotency_key: 'unique' })).toEqual([id])
  expect(queue.mcpItems()).toHaveLength(1)
  expect(queue.mcpItems()[0].request).toMatchObject({
    vibeIds: [],
    charRefIds: [],
    characterPrompts: []
  })
  for (const name of ['get_generation', 'cancel_generation', 'get_image']) {
    expect((await call(name, { job_id: local })).isError).toBe(true)
  }
  await vi.waitFor(() => expect(queue.mcpItems()[0].state).toBe('done'))
  tools.remember(id, Buffer.from('private'))
  const result = await call('get_image', { job_id: id })
  expect(result.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' })
  expect(render).toHaveBeenCalledWith(Buffer.from('private'), 'preview')
  const data = JSON.stringify([
    events,
    await call('get_generation', { job_id: id }),
    await call('get_queue')
  ])
  expect(data).not.toMatch(/secret|private|unique|local/)
  settings.images = false
  tools.permissionsChanged()
  settings.images = true
  expect((await call('get_image', { job_id: id })).isError).toBe(true)
})
it('checks paid permission, reservations and usage again before sending', async () => {
  const { settings, submit, call, estimate, tools, usage } = setup()
  settings.generation = true
  estimate.mockResolvedValue({ cost: 5, blocked: false })
  const generate = (): CallResult => call('generate_image', { prompt: 'a' })
  expect((await generate()).isError).toBe(true)
  settings.paid = true
  expect((await generate()).isError).toBe(true)
  settings.anlas = 5
  const [id] = await submit()
  settings.paid = false
  expect(() => tools.authorize(id, 5)).toThrow()
  settings.paid = true
  usage.anlas = 1
  expect(() => tools.authorize(id, 5)).toThrow()
  usage.daily = settings.daily
  expect((await generate()).isError).toBe(true)
  usage.daily = 0
  usage.hourly = settings.hourly
  expect((await generate()).isError).toBe(true)
  usage.hourly = 0
  estimate.mockResolvedValue({ cost: 0, blocked: true })
  expect((await generate()).isError).toBe(true)
})
it('cancels only MCP jobs and rejects stale calls when permissions change during an estimate', async () => {
  const { settings, queue, call, submit, tools } = setup()
  settings.generation = true
  const [ui] = queue.enqueue({ prompt: 'local', seed: 1 } as GenerationRequest, 1)
  queue.setPaused(true)
  const [id] = await submit()
  const inflight = call('generate_image', { prompt: 'another' })
  settings.generation = false
  tools.permissionsChanged()
  expect((await inflight).isError).toBe(true)
  expect(queue.status().items.find((i) => i.id === ui)?.state).not.toBe('cancelled')
  expect(queue.mcpItems()).toMatchObject([{ id, state: 'cancelled' }])
})

it('includes queued work in cost previews and refuses to overbook the daily budget', async () => {
  const { settings, estimate, call, queue, submit } = setup()
  Object.assign(settings, { generation: true, paid: true, anlas: 5 })
  estimate.mockResolvedValue({ cost: 5, blocked: false })
  queue.enqueue({ prompt: 'local', seed: 1 } as GenerationRequest, 1)
  queue.setPaused(true)
  await submit()
  const preview = await call('estimate_cost')
  expect(preview.content[0]).toMatchObject({
    type: 'text',
    text: expect.stringContaining('"blocked":true')
  })
  expect((await call('generate_image', { prompt: 'more' })).isError).toBe(true)
  expect(queue.mcpItems()).toHaveLength(1)
})
