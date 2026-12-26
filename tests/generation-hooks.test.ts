// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { useAnlasEstimateInput } from '../src/renderer/src/lib/use-anlas-estimate'
import { usePromptTokens, type PromptTokens } from '../src/renderer/src/lib/use-prompt-tokens'
import { DEFAULT_REQUEST, useGenerationStore } from '../src/renderer/src/stores/generation-store'
import { estimateAnlas } from '../src/shared/anlas'

let root: Root
const invoke = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  window.nais = { invoke, on: () => () => {} } as unknown as NaisApi
  root = createRoot(document.createElement('div'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  invoke.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('usePromptTokens', () => {
  let tokens: PromptTokens
  function Probe(props: { positive: string[]; negative: string[] }): null {
    tokens = usePromptTokens('nai-diffusion-4-5-full', props.positive, props.negative)
    return null
  }
  const render = (positive: string[], negative: string[]): Promise<void> =>
    act(async () => root.render(h(Probe, { positive, negative })))

  it('sums each side, skips blank prompts, and counts equal prompts once', async () => {
    invoke.mockResolvedValue({ counts: [3, 4, 5] })
    await render(['base', ' ', 'girl'], ['bad'])
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(tokens).toEqual({ positive: 7, negative: 5 })
    await render(['base', ' ', 'girl'], ['bad'])
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('tokens:count', {
      texts: ['base', 'girl', 'bad'],
      model: 'nai-diffusion-4-5-full'
    })
  })

  it('clears the totals when prompts become blank or counting fails', async () => {
    invoke.mockResolvedValueOnce({ counts: [3] }).mockRejectedValueOnce(new Error('failed'))
    await render(['base'], [])
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(tokens).toEqual({ positive: 3, negative: null })
    await render(['other'], [])
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(tokens).toEqual({ positive: null, negative: null })
    await render([''], [])
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(invoke).toHaveBeenCalledTimes(2)
  })
})

describe('useAnlasEstimateInput', () => {
  it('treats an empty V5 gauge without extra usage as exhausted', async () => {
    let total = -1
    function Probe(): null {
      total = estimateAnlas(useAnlasEstimateInput()).total
      return null
    }
    const usage = {
      isNegative: false,
      percent: 50,
      purchasedPercent: 0,
      timeUntilNextPercent: 60
    }
    useGenerationStore.setState({
      request: { ...DEFAULT_REQUEST, model: 'nai-diffusion-5-full', steps: 28 },
      source: null,
      batchCount: 1,
      subscriptionTier: 'opus',
      opusUsage: usage
    })
    await act(async () => root.render(h(Probe)))
    expect(total).toBe(0)
    await act(async () => useGenerationStore.setState({ opusUsage: { ...usage, percent: 0 } }))
    expect(total).toBeGreaterThan(0)
  })
})
