import { beforeEach, expect, it, vi } from 'vitest'
import { GenerationQueue } from '../src/main/queue/generation-queue'
import { McpService } from '../src/main/mcp/service'
import type { McpState, McpUpdate } from '../src/shared/mcp'
import type { GenerationTools } from '../src/main/mcp/tools'
import sharp from 'sharp'

const mock = vi.hoisted(() => ({
  settings: new Map<string, string>(),
  secure: true,
  key: () => undefined as string | undefined,
  handlers: new Map<string, (arg?: unknown) => unknown>(),
  tools: undefined as GenerationTools | undefined,
  busy: false
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '1' },
  safeStorage: {
    isEncryptionAvailable: () => mock.secure,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString()
  }
}))
vi.mock('../src/main/db/settings', () => ({
  getSetting: (key: string) => mock.settings.get(key) ?? null,
  setSetting: (key: string, value: string) => mock.settings.set(key, value)
}))
vi.mock('../src/main/ipc/handle', () => ({
  handle: (name: string, fn: () => unknown) => mock.handlers.set(name, fn)
}))
vi.mock('../src/main/mcp/server', () => ({
  listenMcp: async (
    _port: number,
    _version: string,
    key: () => string | undefined,
    tools: GenerationTools
  ) => {
    if (mock.busy) throw new Error('busy')
    mock.key = key
    mock.tools = tools
    return { stop: vi.fn() }
  }
}))
vi.mock('../src/main/sharp', async () => ({ default: (await import('sharp')).default }))
vi.mock('../src/main/nai/client', () => ({
  fetchAnlasBalance: async () => ({ tier: 'opus', anlas: 1 })
}))
vi.mock('../src/main/nai/account-router', () => ({
  previewNaiAccountForGeneration: async () => ({ account: { token: 'fake' } }),
  requestUsesV5Usage: () => false
}))
vi.mock('../src/main/nai/anlas-guard', () => ({
  requestCharge: () => ({ cost: 0 }),
  anlasGuardBlockForQueue: async () => null
}))

beforeEach(() => {
  mock.settings.clear()
  mock.secure = true
  mock.busy = false
})
function open(): { service: McpService; queue: GenerationQueue } {
  const service = new McpService()
  const queue = new GenerationQueue(async (request, id, _signal, origin) => {
    await Promise.resolve()
    expect(origin).toBe('mcp')
    service.authorize(id, request, { anlas: 1, tier: 'opus' })
    const png = await sharp({
      create: { width: 320, height: 100, channels: 3, background: 'white' }
    })
      .withMetadata()
      .png()
      .toBuffer()
    service.remember(id, png)
    return 'file.png'
  })
  service.register(queue)
  return { service, queue }
}
const state = (): Promise<McpState> => mock.handlers.get('mcp:state')!() as Promise<McpState>
const update = (arg: McpUpdate): Promise<McpState> =>
  mock.handlers.get('mcp:update')!(arg) as Promise<McpState>
const enable = (): Promise<McpState> => update({ action: 'enable', consent: true })

it('requires both consents, preserves the key across restarts and never falls back to plaintext', async () => {
  const { service } = open()
  expect((await state()).hasKey).toBe(false)
  expect((await update({ action: 'enable', consent: false })).running).toBe(false)
  mock.secure = false
  expect((await enable()).error).toBe('storage')
  expect(mock.settings.size).toBe(0)
  mock.secure = true
  const value = await enable()
  expect(value.settings).toMatchObject({ generation: false, images: false, paid: false })
  const initial = mock.key()
  expect(initial).toMatch(/^nais3_[\w-]{43}$/)
  expect(JSON.stringify(value)).not.toContain(initial)
  expect((await update({ action: 'permission', key: 'images', value: true })).settings.images).toBe(
    false
  )
  await update({ action: 'disable' })
  expect(mock.key()).toBeUndefined()
  await update({ action: 'enable', consent: false })
  expect(mock.key()).toBe(initial)
  service.close()
  const restarted = open()
  expect((await state()).running).toBe(true)
  expect(mock.key()).toBe(initial)
  await update({ action: 'rotate' })
  expect(mock.key()).not.toBe(initial)
  restarted.service.close()
  mock.secure = false
  open()
  expect(await state()).toMatchObject({ running: false, error: 'storage', hasKey: true })
})
it('reports port conflicts and retries with a new port', async () => {
  mock.busy = true
  open()
  expect(await enable()).toMatchObject({ running: false, error: 'listen' })
  mock.busy = false
  expect((await update({ action: 'limit', key: 'port', value: 17222 })).running).toBe(true)
})
it('returns a scaled PNG and persists dispatch counts without storing prompts in activity', async () => {
  const { queue, service } = open()
  await enable()
  await update({ action: 'permission', key: 'generation', value: true })
  await update({ action: 'permission', key: 'images', value: true, consent: true })
  const tools = mock.tools!
  const result = await tools.call('generate_image', { prompt: 'private prompt' }, () => true)
  expect(result.isError).toBeFalsy()
  await vi.waitFor(() => expect(queue.mcpItems()[0].state).toBe('done'))
  const job_id = queue.mcpItems()[0].id
  const image = await tools.call('get_image', { job_id, size: 'thumbnail' }, () => true)
  const block = image.content[0]
  if (block.type !== 'image') throw new Error('Expected image')
  const meta = await sharp(Buffer.from(block.data, 'base64')).metadata()
  expect(meta.width).toBe(256)
  expect(meta.exif).toBeUndefined()
  expect(JSON.stringify(await state())).not.toContain('private prompt')
  service.close()
  open()
  expect((await state()).usage.daily).toBe(1)
  expect((await mock.tools!.call('get_image', { job_id }, () => true)).isError).toBe(true)
})
