import { describe, expect, it } from 'vitest'
import type { ImageMetadata } from '@shared/types'
import { normalizeImageMetadata } from '@shared/image-metadata'
import {
  diffMetadata,
  diffPromptTags,
  diffScalars,
  formatWeight,
  splitPromptTags
} from '../src/renderer/src/lib/metadata-diff'

function meta(overrides: Partial<ImageMetadata> = {}): ImageMetadata {
  return {
    prompt: '1girl, solo',
    negativePrompt: 'lowres',
    seed: 1,
    steps: 28,
    cfgScale: 5,
    cfgRescale: 0,
    sampler: 'k_euler_ancestral',
    noiseSchedule: 'karras',
    width: 832,
    height: 1216,
    model: 'nai-diffusion-4-5-full',
    ...overrides
  }
}

function statuses(entries: { tag: { key: string }; status: string }[]): string[] {
  return entries.map((entry) => `${entry.tag.key}:${entry.status}`)
}

describe('splitPromptTags', () => {
  it('splits on commas and newlines and drops empty tags', () => {
    expect(splitPromptTags('1girl,  solo ,,\nblue eyes, ').map((tag) => tag.key)).toEqual([
      '1girl',
      'solo',
      'blue eyes'
    ])
  })

  it('strips weight syntax from the key and keeps the effective weight', () => {
    const tags = splitPromptTags('{{best quality}}, [bad], 1.3::sky::, -2::text::, plain')
    expect(tags.map((tag) => tag.key)).toEqual(['best quality', 'bad', 'sky', 'text', 'plain'])
    expect(tags[0].weight).toBeCloseTo(1.05 ** 2, 10)
    expect(tags[1].weight).toBeCloseTo(1 / 1.05, 10)
    expect(tags[2].weight).toBeCloseTo(1.3, 10)
    expect(tags[3].weight).toBeCloseTo(-2, 10)
    expect(tags[4].weight).toBe(1)
  })

  it('applies a numeric weight that wraps several tags to each of them', () => {
    const tags = splitPromptTags('1.2::red hair, long hair::, smile')
    expect(tags.map((tag) => [tag.key, Math.round(tag.weight * 100) / 100])).toEqual([
      ['red hair', 1.2],
      ['long hair', 1.2],
      ['smile', 1]
    ])
  })

  it('keeps artist tags and inner colons intact', () => {
    expect(splitPromptTags('artist:wlop, {artist:foo}').map((tag) => tag.key)).toEqual([
      'artist:wlop',
      'artist:foo'
    ])
  })
})

describe('diffPromptTags', () => {
  it('reports identical prompts as unchanged, ignoring order and spacing', () => {
    const diff = diffPromptTags('1girl, solo, smile', 'smile,1girl,   solo')
    expect(diff.changed).toBe(false)
    expect(diff.a.every((entry) => entry.status === 'same')).toBe(true)
  })

  it('marks tags only in A, only in B and with a different weight', () => {
    const diff = diffPromptTags('1girl, {smile}, red hair, night', '1girl, smile, blue hair, night')
    expect(diff.changed).toBe(true)
    expect(statuses(diff.a)).toEqual(['1girl:same', 'smile:weight', 'red hair:onlyA', 'night:same'])
    expect(statuses(diff.b)).toEqual([
      '1girl:same',
      'smile:weight',
      'blue hair:onlyB',
      'night:same'
    ])
    expect(diff.a[1].otherWeight).toBe(1)
    expect(diff.b[1].otherWeight).toBeCloseTo(1.05, 10)
  })

  it('matches repeated tags one to one', () => {
    const diff = diffPromptTags('star, star', 'star')
    expect(statuses(diff.a)).toEqual(['star:same', 'star:onlyA'])
    expect(statuses(diff.b)).toEqual(['star:same'])
  })

  it('handles empty prompts', () => {
    expect(diffPromptTags('', '')).toEqual({ a: [], b: [], changed: false })
    expect(statuses(diffPromptTags('', 'a').b)).toEqual(['a:onlyB'])
  })
})

describe('diffScalars', () => {
  it('returns nothing for identical settings', () => {
    expect(diffScalars(meta(), meta())).toEqual([])
  })

  it('returns only the settings that differ, in a fixed order', () => {
    const diff = diffScalars(
      meta(),
      meta({ seed: 2, steps: 23, cfgScale: 6, sampler: 'k_dpmpp_2m', width: 1216, height: 832 })
    )
    expect(diff).toEqual([
      { key: 'seed', a: '1', b: '2' },
      { key: 'steps', a: '28', b: '23' },
      { key: 'scale', a: '5', b: '6' },
      { key: 'sampler', a: 'k_euler_ancestral', b: 'k_dpmpp_2m' },
      { key: 'resolution', a: '832×1216', b: '1216×832' }
    ])
  })

  it('treats a missing value as different and shows it as null', () => {
    expect(diffScalars(meta(), meta({ cfgRescale: undefined, noiseSchedule: '' }))).toEqual([
      { key: 'cfgRescale', a: '0', b: null },
      { key: 'noiseSchedule', a: 'karras', b: null }
    ])
  })

  it('compares the model by normalized id, so an API id matches its PNG Source', () => {
    const fromPng = meta({ model: 'NovelAI Diffusion V4.5 4BDE2A90' })
    const fromDb = meta({
      model: 'NovelAI Diffusion V4.5 4BDE2A90',
      modelId: 'nai-diffusion-4-5-full'
    })
    expect(diffScalars(fromPng, fromDb)).toEqual([])
    expect(diffScalars(meta(), meta({ model: 'nai-diffusion-4-5-curated' }))).toEqual([
      { key: 'model', a: 'nai-diffusion-4-5-full', b: 'nai-diffusion-4-5-curated' }
    ])
  })

  it('compares vibe and character reference counts', () => {
    const vibes = [{ strength: 0.6 }, { strength: 0.4 }]
    expect(diffScalars(meta({ vibes }), meta({ characterReferenceCount: 1 }))).toEqual([
      { key: 'vibes', a: '2', b: '0' },
      { key: 'characterReferences', a: '0', b: '1' }
    ])
  })
})

describe('diffMetadata', () => {
  it('reports no change for the same metadata', () => {
    const diff = diffMetadata(meta(), meta())
    expect(diff.changed).toBe(false)
    expect(diff.characters).toEqual([])
  })

  it('diffs prompts, negatives and character prompts by position', () => {
    const a = meta({
      prompt: '1girl, smile',
      negativePrompt: 'lowres, bad hands',
      characterPrompts: [{ prompt: 'girl, red hair', negativePrompt: '' }]
    })
    const b = meta({
      prompt: '1girl, {smile}',
      negativePrompt: 'lowres',
      characterPrompts: [
        { prompt: 'girl, blue hair', negativePrompt: '' },
        { prompt: 'boy', negativePrompt: 'hat' }
      ]
    })
    const diff = diffMetadata(a, b)
    expect(diff.changed).toBe(true)
    expect(statuses(diff.prompt.a)).toEqual(['1girl:same', 'smile:weight'])
    expect(statuses(diff.negativePrompt.a)).toEqual(['lowres:same', 'bad hands:onlyA'])
    expect(diff.characters).toHaveLength(2)
    expect(statuses(diff.characters[0].prompt.b)).toEqual(['girl:same', 'blue hair:onlyB'])
    expect(diff.characters[1]).toMatchObject({ index: 1, inA: false, inB: true })
    expect(statuses(diff.characters[1].prompt.b)).toEqual(['boy:onlyB'])
    expect(statuses(diff.characters[1].negativePrompt.b)).toEqual(['hat:onlyB'])
  })

  it('is symmetric when A and B are swapped', () => {
    const a = meta({ prompt: 'a, b', seed: 3 })
    const b = meta({ prompt: 'b, c', seed: 4 })
    const forward = diffMetadata(a, b)
    const backward = diffMetadata(b, a)
    expect(statuses(forward.prompt.a).map((s) => s.replace('onlyA', 'only'))).toEqual(
      statuses(backward.prompt.b).map((s) => s.replace('onlyB', 'only'))
    )
    expect(backward.scalars).toEqual([{ key: 'seed', a: '4', b: '3' }])
  })
})

describe('character reference count in normalized metadata', () => {
  it('counts director references from the request parameters', () => {
    const parsed = normalizeImageMetadata(
      {
        director_reference_descriptions: [{}, {}],
        director_reference_strength_values: [1, 1]
      },
      { prompt: '', uc: '' }
    )
    expect(parsed.characterReferenceCount).toBe(2)
    expect(normalizeImageMetadata({}, { prompt: '', uc: '' })).not.toHaveProperty(
      'characterReferenceCount'
    )
  })
})

describe('formatWeight', () => {
  it('rounds to three decimals', () => {
    expect(formatWeight(1.05 ** 2)).toBe('1.103')
    expect(formatWeight(1.3)).toBe('1.3')
    expect(formatWeight(-2)).toBe('-2')
  })
})
