// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { McpSettingsSection } from '../src/renderer/src/components/mcp-settings'
import { useLanguageStore } from '../src/renderer/src/lib/i18n'
import type { NaisApi } from '../src/preload/index'
import { mcpConfig, mcpDefaults, type McpUpdate } from '../src/shared/mcp'

it('copies client-specific config with the correct loopback port and bearer header', () => {
  for (const client of ['cursor', 'claude'] as const) {
    expect(JSON.parse(mcpConfig(client, 18000, 'sample')).mcpServers.nais3).toMatchObject({
      url: 'http://127.0.0.1:18000/mcp',
      headers: { Authorization: 'Bearer sample' }
    })
  }
  expect(mcpConfig('codex', 18000, 'sample')).toContain(
    'http_headers = { Authorization = "Bearer sample" }'
  )
})

it('requires separate opt-ins and preserves the dialog when switching languages', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const invoke = vi.fn(async (channel: string, update?: McpUpdate) => {
    const enabled = channel === 'mcp:update'
    return {
      settings: { ...mcpDefaults, enabled, images: update?.action === 'permission' },
      running: enabled,
      hasKey: enabled,
      activity: [],
      usage: { daily: 0, anlas: 0 }
    }
  })
  window.nais = { invoke, on: () => () => {} } as unknown as NaisApi
  useLanguageStore.setState({ lang: 'en' })
  const click = async (selector: string): Promise<void> => {
    await act(async () => document.querySelector<HTMLElement>(selector)!.click())
  }
  try {
    await act(async () => root.render(createElement(McpSettingsSection)))
    await click('[role=switch]')
    const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role=dialog]')!
    expect(dialog().textContent).toContain('NSFW')
    expect(dialog().textContent).toContain('training')
    expect(dialog().querySelector('button[disabled]')).toBeTruthy()
    expect(invoke).toHaveBeenCalledTimes(1)
    await click('input[type=checkbox]')
    await act(async () => {
      useLanguageStore.setState({ lang: 'ko' })
    })
    expect(dialog().textContent).toContain('계정 정지')
    expect(dialog().querySelector<HTMLInputElement>('input')?.checked).toBe(true)
    await click('[role=dialog] button.bg-accent')
    expect(invoke).toHaveBeenLastCalledWith('mcp:update', { action: 'enable', consent: true })
    await click('[aria-label="생성 결과 이미지 반환"]')
    expect(dialog().querySelector<HTMLInputElement>('input')?.checked).toBe(false)
    await act(async () => {
      useLanguageStore.setState({ lang: 'zh-CN' })
    })
    expect(dialog().textContent).toContain('模型训练')
    await click('input[type=checkbox]')
    await click('[role=dialog] button.bg-accent')
    expect(invoke).toHaveBeenLastCalledWith('mcp:update', {
      action: 'permission',
      key: 'images',
      value: true,
      consent: true
    })
  } finally {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})
