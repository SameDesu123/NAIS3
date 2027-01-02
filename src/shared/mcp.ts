export const mcpLimits = {
  port: [1024, 65535],
  perRequest: [1, 10],
  pending: [1, 100],
  hourly: [1, 1000],
  daily: [1, 10000],
  anlas: [0, 1000000]
} as const

export const mcpDefaults = {
  enabled: false,
  generation: false,
  images: false,
  paid: false,
  port: 17321,
  perRequest: 4,
  pending: 10,
  hourly: 60,
  daily: 200,
  anlas: 0
}

export type McpSettings = typeof mcpDefaults
export type McpUpdate =
  | { action: 'enable'; consent: boolean }
  | { action: 'disable' | 'rotate' | 'stopJobs' }
  | {
      action: 'permission'
      key: 'generation' | 'images' | 'paid'
      value: boolean
      consent?: boolean
    }
  | { action: 'limit'; key: keyof typeof mcpLimits; value: number }

export interface McpState {
  settings: McpSettings
  running: boolean
  hasKey: boolean
  error?: 'storage' | 'listen' | 'save'
  usage: { hourly: number; daily: number; anlas: number }
  activity: { at: number; tool: string; ok: boolean; count?: number; cost?: number }[]
}

export function mcpUrl(port: number): string {
  return `http://127.0.0.1:${port}/mcp`
}

export function mcpConfig(
  client: 'claude' | 'cursor' | 'codex',
  port: number,
  key: string
): string {
  const url = mcpUrl(port)
  if (client === 'codex')
    return `[mcp_servers.nais3]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${key}" }`
  return JSON.stringify(
    {
      mcpServers: {
        nais3: {
          ...(client === 'claude' ? { type: 'http' } : {}),
          url,
          headers: { Authorization: 'Bearer ' + key }
        }
      }
    },
    null,
    2
  )
}
