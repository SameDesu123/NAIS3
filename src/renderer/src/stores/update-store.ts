import { create } from 'zustand'
import type { IpcEventMap } from '@shared/types'
import { t } from '../lib/i18n'
import { askConfirm } from './dialog-store'
import { useGenerationStore } from './generation-store'
import { isGenerationActive } from './regenerate'
import { toast } from './toast-store'

type UpdateStatus = IpcEventMap['update:status']

interface UpdateState {
  status: UpdateStatus['state'] | 'idle'
  version?: string
  percent: number
  error?: string
  start: () => void
  install: () => Promise<void>
}

function applyUpdateStatus(s: UpdateStatus, notify: boolean): void {
  const prev = useUpdateStore.getState()
  const version = s.version ?? prev.version
  useUpdateStore.setState({
    status: s.state,
    version,
    percent: s.percent ?? prev.percent,
    error: s.state === 'error' ? s.message : undefined
  })
  if (!notify) return
  if (s.state === 'ready' && prev.status !== 'ready') {
    toast(t('ui.updateReadyToInstallToast', version ?? ''), 'info')
  } else if (s.state === 'error' && s.message && prev.status !== 'error') {
    toast(s.message, 'error')
  }
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  status: 'idle',
  percent: 0,
  start: () => {
    const { status } = get()
    if (
      status === 'downloading' ||
      status === 'waiting' ||
      status === 'ready' ||
      status === 'downloaded'
    )
      return
    const queue = useGenerationStore.getState().queue
    const active = isGenerationActive(queue)
    if (active && !queue?.paused) {
      toast(t('ui.updateStartedQueuePaused'), 'info')
    }
    set({ status: 'downloading', percent: 0, error: undefined })
    void window.nais.invoke('update:start', undefined)
  },
  install: async () => {
    if (get().status !== 'ready') return
    const queue = useGenerationStore.getState().queue
    const generating = queue?.items.some((i) => i.state === 'generating') ?? false
    const pending = queue?.items.filter((i) => i.state === 'pending').length ?? 0
    if (generating || pending > 0) {
      const message =
        generating && pending > 0
          ? t('ui.updateInstallConfirmGeneratingAndPending', pending)
          : generating
            ? t('ui.updateInstallConfirmGenerating')
            : t('ui.updateInstallConfirmPending', pending)
      const confirmed = await askConfirm(t('ui.updateInstallConfirmTitle'), {
        message,
        confirmLabel: t('ui.restartAndInstall')
      })
      if (!confirmed) return
    }
    await window.nais.invoke('update:install', undefined)
  }
}))

/** update:status 이벤트 구독 — App 마운트 시 1회 */
export function bindUpdateEvents(): () => void {
  const off = window.nais.on('update:status', (s) => applyUpdateStatus(s, true))
  // F5 새로고침 등으로 렌더러가 다시 마운트돼도 준비된 업데이트 상태를 복원한다
  void window.nais.invoke('update:status', undefined).then((s) => {
    if (s) applyUpdateStatus(s, false)
  })
  return off
}
