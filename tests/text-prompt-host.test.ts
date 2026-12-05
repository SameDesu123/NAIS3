// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { MotionGlobalConfig } from 'motion/react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TextPromptHost } from '../src/renderer/src/components/text-prompt-host'
import { useDialogStore } from '../src/renderer/src/stores/dialog-store'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useLanguageStore.setState({ lang: 'ko' })
  useDialogStore.setState(useDialogStore.getInitialState())
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  MotionGlobalConfig.skipAnimations = false
})

async function openPrompt(value: string): Promise<{
  input: HTMLInputElement
  result: Promise<string | null>
  settled: () => boolean
}> {
  await act(async () => root.render(h(TextPromptHost)))
  let done = false
  let result!: Promise<string | null>
  await act(async () => {
    result = useDialogStore.getState().askText('이름', value)
    void result.then(() => (done = true))
  })
  const input = document.querySelector('input')!
  expect(input.value).toBe(value)
  return { input, result, settled: () => done }
}

async function key(
  input: HTMLElement,
  key: string,
  init: { isComposing?: boolean; keyCode?: number } = {}
): Promise<void> {
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    )
  })
}

describe('text prompt IME composition', () => {
  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229', { keyCode: 229 }]
  ])('does not submit on a composing Enter (%s)', async (_label, init) => {
    const { input, result, settled } = await openPrompt('한글')
    await key(input, 'Enter', init)
    expect(settled()).toBe(false)
    expect(useDialogStore.getState().textPrompt).not.toBeNull()

    await key(input, 'Enter')
    await expect(result).resolves.toBe('한글')
  })

  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229', { keyCode: 229 }]
  ])('does not cancel on a composing Escape (%s)', async (_label, init) => {
    const { input, result, settled } = await openPrompt('한글')
    await key(input, 'Escape', init)
    expect(settled()).toBe(false)
    expect(useDialogStore.getState().textPrompt).not.toBeNull()

    await key(input, 'Escape')
    await expect(result).resolves.toBeNull()
  })
})
