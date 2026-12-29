import { buildGenerateImagePayload } from '../../../main/nai/payload'
import type { GenerationRequest, IpcEventMap } from '@shared/types'

// Sky, horizon, distant ridge, water, shore, highlights.
const palettes = [
  ['#364e90', '#ffc38c', '#b96173', '#765586', '#201e46', '#fff6ca'],
  ['#101339', '#a4b6f5', '#6a67ad', '#364081', '#0b1232', '#dbfbff'],
  ['#1578a1', '#ffedc2', '#6ab5b2', '#2a939f', '#063547', '#fffde2'],
  ['#634c93', '#ffd3d1', '#c583a4', '#946da2', '#352049', '#fff7dd']
]

// A small procedural print for UI testing. The same prompt and seed reproduce the same print.
export function drawDemoImage(request: GenerationRequest): HTMLCanvasElement {
  const { width, height, seed, prompt } = request
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  let n = seed
  for (const char of prompt) n = Math.imul(n, 31) + char.charCodeAt(0)
  const random = (): number => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296
  const [sky, light, rock, sea, ink, glow] = palettes[Math.abs(seed) % palettes.length]
  const unit = Math.min(width, height)
  const horizon = height * (0.54 + random() * 0.18)
  const sun = width * (0.28 + random() * 0.44)
  const y = horizon * (0.47 + random() * 0.31)
  const radius = unit * (0.085 + random() * 0.085)
  const gradient = ctx.createLinearGradient(0, 0, 0, height)
  gradient.addColorStop(0, sky)
  gradient.addColorStop(horizon / height, light)
  gradient.addColorStop(1, sea)
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)

  ctx.fillStyle = glow
  for (let i = 0; i < 160; i++) {
    ctx.globalAlpha = random() * 0.8
    const size = unit * random() * 0.003
    ctx.fillRect(random() * width, random() * horizon, size, size)
  }
  ctx.globalAlpha = 1
  ctx.shadowColor = light
  ctx.shadowBlur = radius * 0.65
  ctx.beginPath()
  ctx.arc(sun, y, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.shadowBlur = 0

  // Layered mountain silhouettes and their broken reflections.
  for (let layer = 0; layer < 5; layer++) {
    const phase = random() * 6
    const shore = horizon + layer * height * 0.025
    ctx.fillStyle = layer < 2 ? rock : ink
    ctx.globalAlpha = 0.35 + layer * 0.14
    ctx.beginPath()
    ctx.moveTo(0, shore)
    let drift = 0
    for (let x = 0; x <= width; x++) {
      drift = drift * 0.985 + (random() - 0.5) * 3
      const slope = Math.abs(x - sun) / width
      const ridge =
        0.08 * Math.sin((x / unit) * 9 + phase) + 0.035 * Math.sin((x / unit) * 23 + phase)
      const peak = (0.36 - layer * 0.045) * slope + ridge + 0.13 - layer * 0.055
      ctx.lineTo(x, shore - Math.max(0, unit * peak + drift))
    }
    ctx.lineTo(width, shore)
    ctx.fill()
  }
  for (let i = 0; i < 1600; i++) {
    const depth = random()
    const x = random() * width
    ctx.fillStyle = Math.abs(x - sun) < radius * (depth + random()) ? glow : sea
    ctx.globalAlpha = random() * 0.65
    ctx.fillRect(x, horizon + depth * (height - horizon), random() * unit * 0.065, 1 + depth * 2)
  }

  // A sailboat and a flock of gulls give the landscape a sense of scale.
  ctx.globalAlpha = 1
  const mast = unit * (0.08 + random() * 0.08)
  const x = width * (0.24 + random() * 0.52)
  const deck = horizon + (height - horizon) * 0.53
  ctx.fillStyle = ink
  ctx.beginPath()
  ctx.moveTo(x - mast * 0.55, deck)
  ctx.lineTo(x + mast * 0.48, deck)
  ctx.lineTo(x + mast * 0.3, deck + mast * 0.1)
  ctx.lineTo(x - mast * 0.4, deck + mast * 0.1)
  ctx.fill()
  for (const side of [-1, 1]) {
    ctx.fillStyle = side < 0 ? glow : light
    ctx.beginPath()
    ctx.moveTo(x, deck - mast * (side < 0 ? 1 : 0.76))
    ctx.lineTo(x + side * mast * 0.43, deck - mast * 0.05)
    ctx.lineTo(x + side * 2, deck - mast * 0.05)
    ctx.fill()
  }
  for (let i = 0; i < 7; i++) {
    const bx = width * (0.2 + random() * 0.6)
    const by = horizon * (0.18 + random() * 0.3)
    const r = unit * (0.005 + random() * 0.019)
    ctx.strokeStyle = ink
    ctx.lineWidth = r * 0.13
    ctx.beginPath()
    ctx.moveTo(bx - r, by - r / 2)
    ctx.quadraticCurveTo(bx, by - r / 3, bx, by)
    ctx.quadraticCurveTo(bx, by - r / 3, bx + r, by - r * 0.7)
    ctx.stroke()
  }
  return canvas
}

export function demoResult(
  request: GenerationRequest,
  canvas: HTMLCanvasElement
): {
  base64: string
  payloadJson: string
  vibeEncodings: []
} {
  return {
    base64: canvas.toDataURL('image/webp', 0.91).split(',')[1],
    payloadJson: JSON.stringify(buildGenerateImagePayload(request, { imageFormat: 'webp' })),
    vibeEncodings: []
  }
}

type Progress = Omit<IpcEventMap['generation:progress'], 'id'>

export async function generateDemo(
  request: GenerationRequest,
  signal: AbortSignal,
  progress: (event: Progress) => void
): Promise<ReturnType<typeof demoResult>> {
  signal.throwIfAborted()
  const image = drawDemoImage(request)
  const preview = document.createElement('canvas')
  const totalSteps = Math.max(1, request.steps)
  for (let stepIx = 1; stepIx <= totalSteps; stepIx++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 180))
    signal.throwIfAborted()
    const event: Progress = { stepIx, totalSteps }
    if ((stepIx - 1) % 4 === 0) {
      const scale = (32 + 416 * (stepIx / totalSteps) ** 2) / Math.max(image.width, image.height)
      preview.width = Math.max(1, Math.round(image.width * scale))
      preview.height = Math.max(1, Math.round(image.height * scale))
      preview.getContext('2d')!.drawImage(image, 0, 0, preview.width, preview.height)
      event.previewPng = preview.toDataURL().split(',')[1]
    }
    progress(event)
  }
  return demoResult(request, image)
}
