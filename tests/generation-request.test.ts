import { describe, expect, it } from 'vitest'
import {
  activeCharacters,
  buildGenerationRequest,
  DEFAULT_REQUEST,
  mergePromptParts,
  parseStoredRequest
} from '../src/shared/generation-request'
import type { CharacterCard, GenerationRequest } from '../src/shared/types'

function character(id: number, patch: Partial<CharacterCard> = {}): CharacterCard {
  return {
    id,
    name: `Character ${id}`,
    prompt: `girl ${id}`,
    negativePrompt: `bad ${id}`,
    thumbnail: 'thumb',
    enabled: true,
    center: { x: 0.3, y: 0.5 },
    folderId: null,
    ...patch
  }
}

const PARTS = { base: 'base', additional: '', detail: 'detail' }
const BASE: GenerationRequest = {
  ...DEFAULT_REQUEST,
  prompt: mergePromptParts(PARTS),
  promptParts: PARTS,
  seed: 42
}
const OPTIONS = { characters: [], promptSplitEnabled: true }
const SOURCE = { imageBase64: 'image', width: 640, height: 960 }

describe('buildGenerationRequest', () => {
  it('sends only the generation fields of each card, in list order', () => {
    const request = buildGenerationRequest(BASE, {
      ...OPTIONS,
      characters: [character(2, { enabled: false }), character(1)]
    })
    expect(request.characterPrompts).toStrictEqual([
      { prompt: 'girl 2', negativePrompt: 'bad 2', center: { x: 0.3, y: 0.5 }, enabled: true },
      { prompt: 'girl 1', negativePrompt: 'bad 1', center: { x: 0.3, y: 0.5 }, enabled: true }
    ])
  })

  it('keeps the split prompt only while splitting is on', () => {
    expect(buildGenerationRequest(BASE, OPTIONS).promptParts).toEqual(PARTS)
    const merged = buildGenerationRequest(BASE, { ...OPTIONS, promptSplitEnabled: false })
    expect(merged).not.toHaveProperty('promptParts')
    expect(merged.prompt).toBe('base, detail')
  })

  it('distinguishes omitted references from empty ones', () => {
    const omitted = buildGenerationRequest(BASE, OPTIONS)
    expect(omitted).not.toHaveProperty('vibeIds')
    expect(omitted).not.toHaveProperty('charRefIds')
    expect(
      buildGenerationRequest(BASE, { ...OPTIONS, references: { vibeIds: [], charRefIds: [3] } })
    ).toMatchObject({ vibeIds: [], charRefIds: [3] })
  })

  it('takes the size of the source image', () => {
    expect(buildGenerationRequest(BASE, { ...OPTIONS, source: SOURCE })).toMatchObject({
      width: 640,
      height: 960,
      source: { imageBase64: 'image', strength: 0.7, noise: 0 }
    })
  })

  it('defaults inpaint strength to 1 unless the caller or the request sets it', () => {
    const source = { ...SOURCE, maskBase64: 'mask' }
    const strength = (base: GenerationRequest, defaultStrength?: number): number | undefined =>
      buildGenerationRequest(base, { ...OPTIONS, source, defaultStrength }).source?.strength
    expect(strength(BASE)).toBe(1)
    expect(strength(BASE, 0.7)).toBe(0.7)
    expect(strength({ ...BASE, i2iStrength: 0 }, 0.7)).toBe(0)
  })

  it('drops a source left on the base request and does not change the base', () => {
    const base = { ...BASE, source: { imageBase64: 'old', strength: 1, noise: 0 } }
    const before = structuredClone(base)
    const request = buildGenerationRequest(base, { ...OPTIONS, promptSplitEnabled: false })
    expect(request).not.toHaveProperty('source')
    expect(base).toEqual(before)
  })
})

describe('activeCharacters', () => {
  it('skips cards that are off or have no prompt', () => {
    const cards = [
      character(1),
      character(2, { enabled: false }),
      character(3, { prompt: ' ' }),
      character(4)
    ]
    expect(activeCharacters(cards).map((card) => card.id)).toEqual([1, 4])
  })
})

describe('parseStoredRequest', () => {
  it('fills missing fields with the defaults and drops a saved source', () => {
    const stored = JSON.stringify({ prompt: 'saved', source: { imageBase64: 'old' } })
    expect(parseStoredRequest(stored)).toStrictEqual({ ...DEFAULT_REQUEST, prompt: 'saved' })
  })

  it('returns null when nothing usable is saved', () => {
    expect(parseStoredRequest(null)).toBeNull()
    expect(parseStoredRequest('')).toBeNull()
    expect(parseStoredRequest('{broken')).toBeNull()
  })
})
