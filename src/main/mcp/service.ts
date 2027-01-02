import { randomBytes } from 'node:crypto'
import { app, safeStorage } from 'electron'
import {
  mcpDefaults,
  mcpLimits,
  type McpSettings,
  type McpState,
  type McpUpdate
} from '../../shared/mcp'
import { getSetting, setSetting } from '../db/settings'
import { handle } from '../ipc/handle'
import {
  previewNaiAccountForGeneration,
  requestUsesV5Usage,
  type NaiAccountBalance
} from '../nai/account-router'
import { anlasGuardBlockForQueue, requestCharge } from '../nai/anlas-guard'
import { fetchAnlasBalance } from '../nai/client'
import type { GenerationQueue } from '../queue/generation-queue'
import sharp from '../sharp'
import type { GenerationTools } from './tools'
import type { GenerationRequest } from '../../shared/types'

const configKey = 'mcp_config_v1'
const usageKey = 'mcp_usage_v1'
interface Config {
  settings: McpSettings
  encrypted: string
}
function validLimit(key: keyof typeof mcpLimits, value: number): boolean {
  if (!Object.hasOwn(mcpLimits, key)) return false
  const [min, max] = mcpLimits[key]
  return Number.isInteger(value) && value >= min && value <= max
}
function readConfig(): Config {
  const raw = getSetting(configKey)
  if (raw) {
    try {
      const { settings, encrypted } = JSON.parse(raw)
      const safe = { ...mcpDefaults }
      for (const key of Object.keys(safe) as (keyof McpSettings)[]) {
        const value = settings[key]
        if (
          typeof mcpDefaults[key] === 'boolean'
            ? typeof value !== 'boolean'
            : !validLimit(key as keyof typeof mcpLimits, value)
        )
          throw new Error()
        Object.assign(safe, { [key]: value })
      }
      if (typeof encrypted === 'string' && encrypted) return { settings: safe, encrypted }
      if (encrypted === '')
        return {
          settings: { ...safe, enabled: false, generation: false, images: false, paid: false },
          encrypted
        }
    } catch {
      /* Invalid settings must never start a server. */
    }
  }
  return { settings: { ...mcpDefaults }, encrypted: '' }
}

function requireKeychain(): void {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  )
    throw new Error('Secure storage unavailable')
}
function issueKey(): string {
  requireKeychain()
  return safeStorage
    .encryptString('nais3_' + randomBytes(32).toString('base64url'))
    .toString('base64')
}
function decrypt(encrypted: string): string {
  requireKeychain()
  const key = safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  if (!/^nais3_[\w-]{43}$/.test(key)) throw new Error('Invalid key')
  return key
}

// Fixed local calendar windows survive restarts, changes of key and server restarts.
function usage(): McpState['usage'] & { day: string; hour: number } {
  const now = new Date()
  const day = now.toDateString()
  const hour = now.getHours()
  const data = JSON.parse(getSetting(usageKey) ?? '{}')
  if (data.day !== day) return { day, hour, daily: 0, hourly: 0, anlas: 0 }
  return {
    day,
    hour,
    daily: data.daily,
    hourly: data.hour === hour ? data.hourly : 0,
    anlas: data.anlas
  }
}

function price(request: GenerationRequest, balance: NaiAccountBalance): number {
  if (!balance.tier || balance.expired || balance.anlas === null)
    throw new Error('Cannot verify generation cost')
  return requestCharge(request, balance).cost
}

async function estimate(
  request: GenerationRequest,
  count: number
): Promise<{ cost: number; blocked: boolean }> {
  const selection = await previewNaiAccountForGeneration(requestUsesV5Usage(request))
  if (!selection) throw new Error('No account')
  const balance = selection.balance ?? (await fetchAnlasBalance(selection.account.token))
  const cost = price(request, balance)
  const blocked = await anlasGuardBlockForQueue(
    Array.from({ length: count }, () => request),
    { ...selection, balance }
  )
  return { cost, blocked: !!blocked }
}

async function render(image: Buffer, size: 'thumbnail' | 'preview' | 'original'): Promise<Buffer> {
  const output = sharp(image)
  if (size !== 'original') {
    const edge = size === 'preview' ? 1024 : 256
    output.resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
  }
  // Re-encode even at original size, stripping embedded prompts and metadata.
  return output.png().toBuffer()
}

export class McpService {
  private config = readConfig()
  private activity: McpState['activity'] = []
  private error?: McpState['error']
  private key?: string
  private listener?: { stop: () => void }
  private tools?: GenerationTools
  private closing = false

  register(queue: GenerationQueue): void {
    let pending = this.start(queue)
    handle('mcp:state', async () => {
      await pending
      return this.state()
    })
    handle('mcp:key', () => {
      try {
        return decrypt(this.config.encrypted)
      } catch {
        throw new Error('Secure storage unavailable')
      }
    })
    handle('mcp:update', async (update) => {
      pending = pending
        .then(() => this.update(update, queue))
        .catch(() => {
          this.error = 'save'
        })
      await pending
      return this.state()
    })
  }

  private state(): McpState {
    return {
      settings: this.config.settings,
      hasKey: !!this.config.encrypted,
      running: !!this.listener,
      error: this.error,
      usage: usage(),
      activity: this.activity
    }
  }

  private async start(queue: GenerationQueue): Promise<void> {
    const { settings, encrypted } = this.config
    if (this.closing || !settings.enabled || !encrypted) return
    try {
      this.key = decrypt(encrypted)
    } catch {
      this.error = 'storage'
      return
    }
    try {
      const [{ listenMcp }, { GenerationTools }] = await Promise.all([
        import('./server'),
        import('./tools')
      ])
      if (this.closing) return
      this.tools = new GenerationTools({
        queue,
        estimate,
        render,
        usage,
        settings: () => this.config.settings,
        record: (event) => {
          this.activity.unshift(event)
          this.activity.length = Math.min(this.activity.length, 50)
        }
      })
      this.listener = await listenMcp(settings.port, app.getVersion(), () => this.key, this.tools)
      if (this.closing) this.close()
    } catch {
      this.error = 'listen'
      this.key = undefined
      this.tools = undefined
    }
  }
  private async update(update: McpUpdate, queue: GenerationQueue): Promise<void> {
    if (this.closing) return
    const settings = { ...this.config.settings }
    let encrypted = this.config.encrypted
    switch (update.action) {
      case 'enable':
        if (!encrypted) {
          if (update.consent !== true) return
          try {
            encrypted = issueKey()
          } catch {
            this.error = 'storage'
            return
          }
        }
        settings.enabled = true
        break
      case 'disable':
        settings.enabled = false
        break
      case 'rotate':
        if (!encrypted) return
        try {
          encrypted = issueKey()
        } catch {
          this.error = 'storage'
          return
        }
        break
      case 'permission':
        if (
          !encrypted ||
          !['generation', 'images', 'paid'].includes(update.key) ||
          typeof update.value !== 'boolean'
        )
          return
        if (update.key === 'images' && update.value && update.consent !== true) return
        settings[update.key] = update.value
        break
      case 'limit':
        if (!validLimit(update.key, update.value)) return
        settings[update.key] = update.value
        break
      case 'stopJobs':
        this.tools?.stop()
        return
      default:
        return
    }
    const restart =
      settings.port !== this.config.settings.port || !settings.enabled || update.action === 'rotate'
    setSetting(configKey, JSON.stringify({ settings, encrypted }))
    this.error = undefined
    this.config = { settings, encrypted }
    if (restart) this.disconnect()
    else this.tools?.permissionsChanged()
    if (settings.enabled && !this.listener) await this.start(queue)
  }
  private disconnect(): void {
    this.key = undefined
    this.listener?.stop()
    this.listener = undefined
    this.tools?.reset()
    this.tools = undefined
  }
  close(): void {
    this.closing = true
    this.disconnect()
  }
  authorize(id: string, request: GenerationRequest, balance: NaiAccountBalance): void {
    if (!this.tools || !this.listener) throw new Error('MCP unavailable')
    const cost = price(request, balance)
    this.tools.authorize(id, cost)
    const totals = usage()
    totals.hourly++
    totals.daily++
    totals.anlas += cost
    setSetting(usageKey, JSON.stringify(totals))
  }
  remember(id: string, image: Buffer): void {
    this.tools?.remember(id, image)
  }
}
