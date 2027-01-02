import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { z } from 'zod'

const modern = '2026-07-28'
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26']
const supportedVersions = [modern, ...legacy]
const capabilities = { tools: {} }
const cache = { ttlMs: 0, cacheScope: 'private' }
const maxBytes = 65536
const rpc = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.int()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional()
})

export interface McpTools {
  list(): unknown[]
  call(
    name: string,
    args: unknown,
    valid: () => boolean
  ): Promise<{
    content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]
    isError?: boolean
  }>
}

function authorized(req: IncomingMessage, key: string | undefined): boolean {
  if (!key) return false
  const actual = Buffer.from(req.headers.authorization ?? '')
  const expected = Buffer.from('Bearer ' + key)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

async function serve(
  req: IncomingMessage,
  res: ServerResponse,
  version: string,
  getKey: () => string | undefined,
  tools: McpTools
): Promise<void> {
  const host = '127.0.0.1:' + req.socket.localPort
  res.setHeader('Cache-Control', 'no-store')
  const stop = (status: number): void => {
    res.writeHead(status).end()
  }
  if (
    req.headers.host !== host ||
    (req.headers.origin !== undefined && req.headers.origin !== 'http://' + host)
  )
    return stop(403)
  if (req.url !== '/mcp') return stop(404)
  const key = getKey()
  if (!authorized(req, key)) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="NAIS3"')
    return stop(401)
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return stop(405)
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return stop(415)
  if (Number(req.headers['content-length']) > maxBytes) return stop(413)
  const valid = (): boolean => !!key && key === getKey() && !res.destroyed
  let id: number | string | null = null
  const send = (status: number, body: object): void => {
    if (!valid()) return stop(401)
    res
      .writeHead(status, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id, ...body }))
  }
  const fail = (status: number, code: number, message: string, data?: object): void =>
    send(status, { error: { code, message, data } })
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) return stop(413)
    chunks.push(chunk)
  }
  if (!valid()) return stop(401)
  let body: unknown
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return fail(400, -32700, 'Parse error')
  }
  const parsed = rpc.safeParse(body)
  if (!parsed.success) return fail(400, -32600, 'Invalid request')
  const { method, params = {} } = parsed.data
  id = parsed.data.id ?? null
  const serverInfo = { name: 'nais3', version }
  const meta = params._meta as Record<string, unknown> | undefined
  const declared = meta?.['io.modelcontextprotocol/protocolVersion']
  const header = req.headers['mcp-protocol-version']
  const current = header === modern || declared !== undefined || method === 'server/discover'
  if (
    typeof header !== 'undefined' &&
    (typeof header !== 'string' || !supportedVersions.includes(header))
  )
    return fail(400, -32022, 'Unsupported protocol version', {
      supported: supportedVersions,
      requested: header
    })
  if (current) {
    if (
      header !== modern ||
      declared !== header ||
      req.headers['mcp-method'] !== method ||
      (method === 'tools/call' && req.headers['mcp-name'] !== params.name)
    )
      return fail(400, -32020, 'Header mismatch')
    if (
      !z
        .record(z.string(), z.unknown())
        .safeParse(meta?.['io.modelcontextprotocol/clientCapabilities']).success
    )
      return fail(400, -32602, 'Missing client capabilities')
  }
  if (id === null) return stop(202)
  const success = (result: object): void =>
    send(200, {
      result: current
        ? {
            resultType: 'complete',
            _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
            ...result
          }
        : result
    })
  if (method === 'server/discover') return success({ supportedVersions, capabilities, ...cache })
  if (method === 'initialize' && !current) {
    const v = params.protocolVersion
    return success({
      protocolVersion: typeof v === 'string' && legacy.includes(v) ? v : legacy[0],
      serverInfo,
      capabilities
    })
  }
  if (method === 'ping') return success({})
  if (method === 'tools/list') return success({ tools: tools.list(), ...(current ? cache : {}) })
  if (method !== 'tools/call') return fail(404, -32601, 'Method not found')
  if (typeof params.name !== 'string') return fail(400, -32602, 'Missing tool name')
  return success(await tools.call(params.name, params.arguments ?? {}, valid))
}

export async function listenMcp(
  port: number,
  version: string,
  getKey: () => string | undefined,
  tools: McpTools
): Promise<{ stop: () => void; port: number }> {
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    void serve(req, res, version, getKey, tools).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  server.maxConnections = 16
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing local address')
  return {
    port: address.port,
    stop: () => {
      server.close()
      server.closeAllConnections()
    }
  }
}
