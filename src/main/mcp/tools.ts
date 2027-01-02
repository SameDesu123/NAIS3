import { randomInt, createHash } from 'node:crypto'
import { z } from 'zod'
import {
  NAI_V5_CURATED,
  NAI_V5_FULL,
  NAI_V5_FULL_MEDIUM,
  effectiveSteps
} from '../../shared/nai-models'
import { NAI_MAX_GENERATION_PIXELS } from '../../shared/nai-resolution'
import type { GenerationRequest, QueueItem } from '../../shared/types'
import type { McpSettings, McpState } from '../../shared/mcp'
import type { GenerationQueue } from '../queue/generation-queue'
import type { McpTools } from './server'

const models = [
  'nai-diffusion-4-5-full',
  'nai-diffusion-4-5-curated',
  NAI_V5_CURATED,
  NAI_V5_FULL,
  NAI_V5_FULL_MEDIUM
] as const
const dimension = z.int().min(64).max(3072).multipleOf(64)
const parameters = {
  model: z.enum(models).default(NAI_V5_CURATED),
  width: dimension.default(832),
  height: dimension.default(1216),
  steps: z.int().min(1).max(50).default(23),
  count: z.int().min(1).max(10).default(1)
}
const empty = z.strictObject({})
const job = { job_id: z.uuid() }
const definitions = {
  get_status: ['Check permissions and generation limits.', empty],
  list_models: ['List available text-to-image models.', empty],
  estimate_cost: ['Estimate Anlas for a batch before submitting it.', z.strictObject(parameters)],
  generate_image: [
    'Queue text-to-image generation. Reuse the same idempotency key for retries. Poll get_generation with the returned job IDs.',
    z.strictObject({
      ...parameters,
      prompt: z.string().trim().min(1).max(12000),
      negative_prompt: z.string().max(12000).default(''),
      seed: z.int().min(0).max(4294967295).optional(),
      cfg_scale: z.number().min(0).max(10).default(7),
      quality_toggle: z.boolean().default(true),
      idempotency_key: z.string().min(1).max(128).optional()
    })
  ],
  get_generation: [
    'Check a recent MCP job. Completed jobs may have a preview.',
    z.strictObject(job)
  ],
  get_queue: ['List active MCP jobs only.', empty],
  cancel_generation: ['Cancel one active MCP job.', z.strictObject(job)],
  get_image: [
    'Return a recent MCP image without metadata. Only use when the user wants the image shared.',
    z.strictObject({
      ...job,
      size: z.enum(['thumbnail', 'preview', 'original']).default('preview')
    })
  ]
} as const
type Tool = keyof typeof definitions
type Generate = z.output<(typeof definitions.generate_image)[1]>
type Cost = z.output<(typeof definitions.estimate_cost)[1]>
type Result = Awaited<ReturnType<McpTools['call']>>
class ToolError extends Error {}
function json(value: unknown): Result {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

function request(args: Cost | Generate): GenerationRequest {
  if (args.width * args.height > NAI_MAX_GENERATION_PIXELS)
    throw new ToolError('Resolution exceeds 3 Mi pixels.')
  const input = 'prompt' in args ? args : undefined
  return {
    model: args.model,
    width: args.width,
    height: args.height,
    steps: effectiveSteps(args.model, args.steps),
    prompt: input?.prompt ?? '',
    negativePrompt: input?.negative_prompt ?? '',
    seed: input?.seed ?? randomInt(4294967296),
    cfgScale: input?.cfg_scale ?? 7,
    cfgRescale: 0,
    sampler: 'k_euler_ancestral',
    noiseSchedule: 'karras',
    qualityToggle: input?.quality_toggle ?? true,
    ucPreset: 0,
    variety: false,
    useCoords: false,
    characterPrompts: [],
    vibeIds: [],
    charRefIds: []
  }
}

interface Context {
  settings: () => McpSettings
  usage: () => McpState['usage']
  queue: GenerationQueue
  estimate: (
    request: GenerationRequest,
    count: number
  ) => Promise<{ cost: number; blocked: boolean }>
  render: (image: Buffer, size: 'thumbnail' | 'preview' | 'original') => Promise<Buffer>
  record: (event: McpState['activity'][number]) => void
}

function active(item: QueueItem): boolean {
  return item.state === 'pending' || item.state === 'generating'
}
function summary(item: QueueItem): object {
  const { seed, width, height, model } = item.request
  return { job_id: item.id, status: item.state, seed, width, height, model }
}

export class GenerationTools implements McpTools {
  // A number reserves the estimated cost until dispatch. Null means already counted.
  private readonly jobs = new Map<string, number | null>()
  private readonly images = new Map<string, Buffer>()
  private readonly retries = new Map<string, { hash: string; ids: string[] }>()
  private revision = 0
  private estimating = false
  private submitting = false
  private rendering = false
  constructor(private readonly ctx: Context) {}
  private allowed(tool: Tool): boolean {
    const s = this.ctx.settings()
    if (!s.enabled) return false
    if (tool === 'get_image') return s.images
    return (
      s.generation || tool === 'get_status' || tool === 'list_models' || tool === 'estimate_cost'
    )
  }
  list(): unknown[] {
    return (Object.keys(definitions) as Tool[])
      .filter((name) => this.allowed(name))
      .map((name) => {
        const [description, schema] = definitions[name]
        return {
          name,
          description,
          inputSchema: z.toJSONSchema(schema, { io: 'input' }),
          annotations: { readOnlyHint: name !== 'generate_image' && name !== 'cancel_generation' }
        }
      })
  }
  private items(): QueueItem[] {
    const items = this.ctx.queue.mcpItems().filter((i) => this.jobs.has(i.id))
    const live = new Set(items.map((i) => i.id))
    for (const id of this.jobs.keys())
      if (!live.has(id)) {
        this.jobs.delete(id)
        this.images.delete(id)
      }
    return items
  }
  private pending(): QueueItem[] {
    return this.items().filter(active)
  }
  private checkLimits(cost: number, count: number, dispatch = false): void {
    const s = this.ctx.settings()
    const usage = this.ctx.usage()
    const pending = dispatch ? [] : this.pending()
    if (!s.generation || !s.enabled) throw new ToolError('Generation disabled.')
    if (!dispatch && (count > s.perRequest || pending.length + count > s.pending))
      throw new ToolError('Batch or pending limit reached.')
    const reservedCount = pending.filter((i) => this.jobs.get(i.id) !== null).length
    if (
      usage.hourly + reservedCount + count > s.hourly ||
      usage.daily + reservedCount + count > s.daily
    )
      throw new ToolError('Generation limit reached.')
    const reserved = pending.reduce((sum, i) => sum + (this.jobs.get(i.id) ?? 0), 0)
    if (cost > 0 && (!s.paid || usage.anlas + reserved + cost * count > s.anlas))
      throw new ToolError('Paid generation disabled or Anlas limit reached.')
  }
  // Re-evaluate the actual account and budget immediately before the upstream request.
  authorize(id: string, cost: number): void {
    if (this.jobs.get(id) == null) throw new ToolError('Job expired.')
    this.checkLimits(cost, 1, true)
    this.jobs.set(id, null)
  }
  remember(id: string, png: Buffer): void {
    if (!this.jobs.has(id) || !this.allowed('get_image')) return
    this.images.set(id, png)
    let count = 0
    let bytes = 0
    for (const [key, data] of [...this.images].reverse()) {
      bytes += data.length
      if (bytes > 64 * 1024 * 1024 || ++count > 20) this.images.delete(key)
    }
  }
  permissionsChanged(): void {
    this.revision++
    if (!this.allowed('get_image')) this.images.clear()
    if (!this.allowed('generate_image')) this.stop()
  }
  stop(): void {
    this.revision++
    const ids = this.pending().map((i) => i.id)
    if (ids.length) this.ctx.queue.cancel(ids)
  }
  reset(): void {
    this.stop()
    this.jobs.clear()
    this.images.clear()
    this.retries.clear()
  }
  async call(name: string, args: unknown, valid: () => boolean): Promise<Result> {
    if (!Object.hasOwn(definitions, name))
      return { isError: true, content: [{ type: 'text', text: 'Unknown tool.' }] }
    const tool = name as Tool
    const revision = this.revision
    const check = (): void => {
      if (!valid() || revision !== this.revision || !this.allowed(tool))
        throw new ToolError('Access denied. Check permissions in NAIS3 Settings > MCP.')
    }
    const event: McpState['activity'][number] = { tool, at: Date.now(), ok: false }
    try {
      check()
      const schema = definitions[tool][1]
      const parsed = schema.safeParse(args)
      if (!parsed.success) throw new ToolError('Invalid arguments. Check tools/list.')
      const result = await this.execute(tool, parsed.data as Record<string, unknown>, check, event)
      check()
      event.ok = true
      return result
    } catch (e) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: e instanceof ToolError ? e.message : 'Operation failed. Check NAIS3.'
          }
        ]
      }
    } finally {
      this.ctx.record(event)
    }
  }
  private async execute(
    tool: Tool,
    input: Record<string, unknown>,
    check: () => void,
    event: McpState['activity'][number]
  ): Promise<Result> {
    const settings = this.ctx.settings()
    switch (tool) {
      case 'get_status': {
        const { generation, images, paid, perRequest, pending, hourly, daily, anlas } = settings
        return json({
          permissions: { generation, images, paid },
          limits: { per_request: perRequest, pending, hourly, daily, anlas }
        })
      }
      case 'list_models':
        return json({
          models,
          default: NAI_V5_CURATED,
          max_pixels: NAI_MAX_GENERATION_PIXELS,
          medium_steps: 14
        })
      case 'estimate_cost': {
        const args = input as Cost
        if (this.estimating) throw new ToolError('Another estimate is in progress.')
        this.estimating = true
        try {
          const { cost, blocked } = await this.ctx.estimate(request(args), args.count)
          let reason: string | undefined
          try {
            this.checkLimits(cost, args.count)
          } catch (error) {
            if (!(error instanceof ToolError)) throw error
            reason = error.message
          }
          return json({
            estimated_anlas: cost * args.count,
            blocked: blocked || !!reason,
            reason: blocked ? 'NAIS3 Anlas guard' : reason
          })
        } finally {
          this.estimating = false
        }
      }
      case 'generate_image': {
        const args = input as Generate
        const key = args.idempotency_key
        const hash = createHash('sha256').update(JSON.stringify(args)).digest('hex')
        const previous = key && this.retries.get(key)
        if (previous) {
          if (previous.hash !== hash)
            throw new ToolError('Idempotency key already used for different inputs.')
          return json({ job_ids: previous.ids })
        }
        if (this.submitting) throw new ToolError('Another submission in progress. Retry shortly.')
        this.submitting = true
        try {
          const req = request(args)
          this.checkLimits(0, args.count)
          const { cost, blocked } = await this.ctx.estimate(req, args.count)
          check()
          if (blocked) throw new ToolError('Blocked by the NAIS3 Anlas guard.')
          this.checkLimits(cost, args.count)
          const ids = this.ctx.queue.enqueue(req, args.count, [], 'mcp')
          for (const id of ids) this.jobs.set(id, cost)
          if (key) {
            this.retries.set(key, { hash, ids })
            if (this.retries.size > 1000) this.retries.delete(this.retries.keys().next().value!)
          }
          event.count = ids.length
          event.cost = cost * ids.length
          return json({ job_ids: ids, estimated_anlas: event.cost })
        } finally {
          this.submitting = false
        }
      }
      case 'get_queue':
        return json({ items: this.pending().map(summary) })
      default: {
        const item = this.items().find((i) => i.id === input.job_id)
        if (!item) throw new ToolError('Unknown or expired MCP job.')
        if (tool === 'get_generation')
          return json({ ...summary(item), image_available: this.images.has(item.id) })
        if (tool === 'cancel_generation') {
          if (!active(item)) throw new ToolError('Job already finished.')
          this.ctx.queue.cancel([item.id])
          return json({ cancellation_requested: true })
        }
        const image = this.images.get(item.id)
        if (!image || item.state !== 'done') throw new ToolError('Image unavailable or expired.')
        if (this.rendering) throw new ToolError('Image conversion busy.')
        this.rendering = true
        try {
          const data = await this.ctx.render(
            image,
            input.size as 'thumbnail' | 'preview' | 'original'
          )
          check()
          return {
            content: [{ type: 'image', mimeType: 'image/png', data: data.toString('base64') }]
          }
        } finally {
          this.rendering = false
        }
      }
    }
  }
}
