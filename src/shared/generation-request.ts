import { effectiveGenerationStrength } from './anlas'
import type { CharacterCard, CharacterPromptInput, GenerationRequest, PromptParts } from './types'

/**
 * Builds the generation request the queue receives. Kept free of renderer state and storage
 * access so every process that enqueues images assembles requests the same way.
 */

export const DEFAULT_REQUEST: GenerationRequest = {
  prompt: '',
  negativePrompt: '',
  model: 'nai-diffusion-5-curated',
  width: 832,
  height: 1216,
  steps: 23,
  cfgScale: 7,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  seed: -1, // -1 = 랜덤
  variety: false,
  qualityToggle: true,
  ucPreset: 0,
  characterPrompts: [],
  useCoords: false
}

export function mergePromptParts(parts: PromptParts): string {
  return [parts.base, parts.additional, parts.detail].filter((p) => p.trim()).join(', ')
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 4294967295)
}

/** The i2i/inpaint source lives only in memory — it is never saved with the parameters */
export function withoutTransientSource(request: GenerationRequest): GenerationRequest {
  const rest = { ...request }
  delete rest.source
  return rest
}

/** Reads the saved `main_params` setting. null = nothing saved, or the value is damaged */
export function parseStoredRequest(value: string | null | undefined): GenerationRequest | null {
  if (!value) return null
  try {
    return withoutTransientSource({ ...DEFAULT_REQUEST, ...JSON.parse(value) })
  } catch {
    return null
  }
}

/** Cards the user turned on. List order is kept because it becomes the v4 use_order order */
export function activeCharacters<T extends Pick<CharacterCard, 'enabled' | 'prompt'>>(
  cards: readonly T[]
): T[] {
  return cards.filter((card) => card.enabled && card.prompt.trim())
}

/** Every given card is sent, whether or not it is turned on in the library */
export function toCharacterPrompts(
  cards: readonly Pick<CharacterCard, 'prompt' | 'negativePrompt' | 'center'>[]
): CharacterPromptInput[] {
  return cards.map((card) => ({
    prompt: card.prompt,
    negativePrompt: card.negativePrompt,
    center: card.center,
    enabled: true
  }))
}

export interface RequestSourceImage {
  imageBase64: string
  maskBase64?: string
  width: number
  height: number
}

export interface GenerationRequestOptions {
  characters: readonly Pick<CharacterCard, 'prompt' | 'negativePrompt' | 'center'>[]
  /** When off, the split prompt must not reach the request or the image metadata */
  promptSplitEnabled: boolean
  /** i2i, or inpaint when it has a mask. The request takes the source image's size */
  source?: RequestSourceImage | null
  /** Used when the base request has no i2iStrength. Defaults to NAI web: 0.7 i2i, 1 inpaint */
  defaultStrength?: number
  /**
   * Library references to use instead of the enabled ones; empty lists mean none.
   * When omitted, the main process attaches whatever is enabled in the library.
   */
  references?: { vibeIds: number[]; charRefIds: number[] }
}

export function buildGenerationRequest(
  base: GenerationRequest,
  options: GenerationRequestOptions
): GenerationRequest {
  const { characters, promptSplitEnabled, source, references } = options
  const request: GenerationRequest = {
    ...withoutTransientSource(base),
    characterPrompts: toCharacterPrompts(characters),
    ...(references ? { vibeIds: references.vibeIds, charRefIds: references.charRefIds } : {})
  }
  if (!promptSplitEnabled) delete request.promptParts
  if (!source) return request
  return {
    ...request,
    width: source.width,
    height: source.height,
    source: {
      imageBase64: source.imageBase64,
      maskBase64: source.maskBase64,
      strength: effectiveGenerationStrength(
        true,
        Boolean(source.maskBase64),
        base.i2iStrength ?? options.defaultStrength
      ),
      noise: base.i2iNoise ?? 0
    }
  }
}
