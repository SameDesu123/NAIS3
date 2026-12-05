// @vitest-environment happy-dom
import { MotionGlobalConfig } from 'motion/react'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NaisApi } from '../src/preload/index'
import { SettingsDialog } from '../src/renderer/src/components/token-dialog'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import { useLayoutStore } from '../src/renderer/src/stores/layout-store'
import { bindShortcuts, useShortcutsStore } from '../src/renderer/src/stores/shortcuts-store'

let root: Root
let container: HTMLDivElement
const invoke = vi.fn()
const onOpenChange = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  MotionGlobalConfig.skipAnimations = true
  invoke.mockReset()
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'settings:get') return { value: null }
    if (channel === 'nai:listAccounts') return { accounts: [] }
    if (channel === 'nai:anlas') return { anlas: null }
    if (channel === 'window:getZoom' || channel === 'window:zoom') return { factor: 1 }
    if (channel === 'settings:getSaveDir') return { dir: '/tmp/NAIS3', isDefault: true }
    return undefined
  })
  window.nais = { invoke, on: () => () => {} } as NaisApi
  useLanguageStore.setState({ lang: 'ko' })
  useShortcutsStore.setState(useShortcutsStore.getInitialState())
  useLayoutStore.setState({ onboardingOpen: false, leftOpen: true })
  onOpenChange.mockReset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  MotionGlobalConfig.skipAnimations = false
  vi.unstubAllGlobals()
})

function tab(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (el) => el.textContent?.trim() === label
  )
  if (!found) throw new Error(`tab "${label}" not found`)
  return found
}

async function selectTab(label: string): Promise<void> {
  await act(async () => {
    tab(label).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  })
}

async function render(open = true): Promise<void> {
  await act(async () => root.render(h(SettingsDialog, { open, onOpenChange })))
}

/** 단축키 탭을 열고 첫 항목의 녹화를 시작한다 */
async function startRecording(): Promise<void> {
  await render()
  await selectTab('단축키')
  const recordButton = document.querySelector<HTMLButtonElement>(
    '[role="tabpanel"][data-state="active"] .divide-y button'
  )
  expect(recordButton).not.toBeNull()
  await act(async () => recordButton!.click())
  expect(useShortcutsStore.getState().recording).not.toBeNull()
}

async function pressEscape(): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => {
    ;(document.activeElement ?? document.body).dispatchEvent(event)
  })
  return event
}

describe('settings shortcut recording', () => {
  it('cancels recording with Escape without passing the key to the dialog or other listeners', async () => {
    await startRecording()
    const bubbled = vi.fn()
    window.addEventListener('keydown', bubbled)
    await pressEscape()
    window.removeEventListener('keydown', bubbled)

    expect(useShortcutsStore.getState().recording).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(bubbled).not.toHaveBeenCalled()

    // 녹화가 끝난 뒤의 Escape는 평소처럼 설정 창을 닫는다
    await pressEscape()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('does not run the shortcut that was just recorded', async () => {
    const unbind = bindShortcuts()
    try {
      await render()
      await selectTab('단축키')
      const toggleLeft = [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="tabpanel"][data-state="active"] .divide-y button'
        )
      ][1]
      await act(async () => toggleLeft.click())
      expect(useShortcutsStore.getState().recording).toBe('toggleLeft')

      const before = useLayoutStore.getState().leftOpen
      const event = new KeyboardEvent('keydown', {
        key: 'L',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true
      })
      await act(async () => document.body.dispatchEvent(event))
      expect(useShortcutsStore.getState().bindings.toggleLeft).toBe('Mod+Shift+L')
      expect(useLayoutStore.getState().leftOpen).toBe(before)
    } finally {
      unbind()
    }
  })

  it('stops recording when switching to another settings tab', async () => {
    await startRecording()
    await selectTab('모양')
    expect(useShortcutsStore.getState().recording).toBeNull()
  })

  it('stops recording when the settings dialog closes', async () => {
    await startRecording()
    await render(false)
    expect(useShortcutsStore.getState().recording).toBeNull()
  })

  it('keeps global shortcuts working after recording ends by leaving the tab', async () => {
    const unbind = bindShortcuts()
    try {
      await startRecording()
      await selectTab('모양')
      const event = new KeyboardEvent('keydown', {
        key: '[',
        ctrlKey: true,
        bubbles: true,
        cancelable: true
      })
      await act(async () => document.body.dispatchEvent(event))
      expect(event.defaultPrevented).toBe(true)
    } finally {
      unbind()
    }
  })
})
