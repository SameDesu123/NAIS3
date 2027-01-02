import { afterEach, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { listenMcp } from '../src/main/mcp/server'
import { mcpUrl } from '../src/shared/mcp'

let stop: (() => void) | undefined
afterEach(() => stop?.())
async function setup(): Promise<{
  call: ReturnType<typeof vi.fn>
  url: URL
  headers: Record<string, string>
  post: (body: unknown, extra?: Record<string, string>) => Promise<Response>
  rotate: () => void
}> {
  let key = 'test-key'
  const call = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'ok' }] }))
  const listener = await listenMcp(0, '1', () => key, {
    list: () => [{ name: 'get_status', inputSchema: { type: 'object' } }],
    call
  })
  stop = listener.stop
  const url = new URL(mcpUrl(listener.port))
  const headers = {
    authorization: 'Bearer test-key',
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream'
  }
  function post(body: unknown, extra: Record<string, string> = {}): Promise<Response> {
    return fetch(url, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body)
    })
  }
  return {
    call,
    url,
    headers,
    post,
    rotate: () => {
      key = 'new-key'
    }
  }
}

it('connects an official SDK client and authenticates every request', async () => {
  const { url, headers, rotate, call } = await setup()
  const client = new Client({ name: 'test', version: '1' })
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }))
    expect((await client.listTools()).tools[0].name).toBe('get_status')
    expect((await client.callTool({ name: 'get_status' })).content).toEqual([
      { type: 'text', text: 'ok' }
    ])
    rotate()
    await expect(client.listTools()).rejects.toThrow()
    expect(call).toHaveBeenCalledTimes(1)
  } finally {
    await client.close()
  }
})
it('rejects foreign origins, missing credentials, oversized requests and notifications with side effects', async () => {
  const { post, call } = await setup()
  const req = { jsonrpc: '2.0', method: 'tools/call', params: { name: 'get_status' } }
  expect((await post(req, { origin: 'https://example.org' })).status).toBe(403)
  expect((await post(req, { authorization: '' })).status).toBe(401)
  expect((await post('a'.repeat(66000))).status).toBe(413)
  expect((await post(req)).status).toBe(202)
  expect(call).not.toHaveBeenCalled()
})
it('supports per-request discovery and checks mirrored MCP headers', async () => {
  const { post, call } = await setup()
  const version = '2026-07-28'
  const params = {
    _meta: {
      'io.modelcontextprotocol/protocolVersion': version,
      'io.modelcontextprotocol/clientCapabilities': {}
    }
  }
  const headers = { 'mcp-protocol-version': version, 'mcp-method': 'server/discover' }
  const req = { jsonrpc: '2.0', id: 1, method: 'server/discover', params }
  const body = await (await post(req, headers)).json()
  expect(body.result.supportedVersions).toContain(version)
  const tool = { ...req, method: 'tools/call', params: { ...params, name: 'get_status' } }
  expect((await post(tool, headers)).status).toBe(400)
  expect(call).not.toHaveBeenCalled()
  const result = await (
    await post(tool, { ...headers, 'mcp-method': 'tools/call', 'mcp-name': 'get_status' })
  ).json()
  expect(result.result.resultType).toBe('complete')
  expect(call).toHaveBeenCalledOnce()
})

it('exercises the generation and image review loop over HTTP without NovelAI', async () => {
  const { GenerationTools } = await import('../src/main/mcp/tools')
  const { GenerationQueue } = await import('../src/main/queue/generation-queue')
  const { mcpDefaults } = await import('../src/shared/mcp')
  const settings = { ...mcpDefaults, enabled: true, generation: true, images: true }
  const queue = new GenerationQueue(async () => '/private/test.png')
  const tools = new GenerationTools({
    queue,
    settings: () => settings,
    usage: () => ({ daily: 0, hourly: 0, anlas: 0 }),
    estimate: async () => ({ cost: 0, blocked: false }),
    render: async (b) => b,
    record: () => {}
  })
  const listener = await listenMcp(0, '1', () => 'test-key', tools)
  stop = listener.stop
  const client = new Client({ name: 'test', version: '1' })
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl(listener.port)), {
        requestInit: { headers: { authorization: 'Bearer test-key' } }
      })
    )
    const listed = await client.listTools()
    expect(listed.tools).toHaveLength(8)
    const run = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError).toBeFalsy()
      return result.content
    }
    await run('generate_image', { prompt: 'garden', idempotency_key: 'test-1' })
    await vi.waitFor(() => expect(queue.mcpItems()[0].state).toBe('done'))
    const job_id = queue.mcpItems()[0].id
    tools.remember(job_id, Buffer.from('image'))
    expect(JSON.stringify(await run('get_generation', { job_id }))).toContain('done')
    expect(await run('get_image', { job_id })).toMatchObject([
      { type: 'image', mimeType: 'image/png' }
    ])
    await run('generate_image', { prompt: 'garden at dusk', idempotency_key: 'test-2' })
    expect(queue.mcpItems()).toHaveLength(2)
    settings.images = false
    tools.permissionsChanged()
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('get_image')
    expect((await client.callTool({ name: 'get_image', arguments: { job_id } })).isError).toBe(true)
  } finally {
    await client.close()
  }
})
