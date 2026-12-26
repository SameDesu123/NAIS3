import { create } from 'zustand'
import type { DirectorMethod, FreeBgRemovalProgress, LocalEditKind } from '@shared/types'
import { t } from '../lib/i18n'
import { useGenerationStore } from './generation-store'
import { useLayoutStore } from './layout-store'
import { toast } from './toast-store'

interface DirectorState {
  /** 이미지 스택(base64) — 마지막이 현재. 툴 적용 시 결과가 자동으로 push되어 이어서 처리 */
  stack: string[]
  loading: boolean
  error: string | null
  /** 툴 클릭 한 번으로 바로 실행 (기본 off — 고른 뒤 하단 버튼으로 실행) */
  instantRun: boolean
  /** 무료 배경 제거(HF Space) 진행 상태 — 실행 중일 때만 */
  freeBgProgress: FreeBgRemovalProgress | null
  /** 무료 배경 제거의 외부 전송·라이선스 안내에 동의했는지 — 처음 한 번 확인 후 저장 */
  freeBgConsent: boolean

  /** 현재 이미지 (스택 top) */
  current: () => string | null
  setSource: (base64: string | null) => void
  run: (method: DirectorMethod, opts?: { prompt?: string; defry?: number }) => Promise<void>
  upscale: () => Promise<void>
  /** 공개 Hugging Face Space로 배경 제거 (Anlas 없음) — 결과는 스택 push + 히스토리 저장 */
  removeBackgroundFree: () => Promise<void>
  /** API 없는 로컬 편집(모자이크·도트화) 결과를 스택에 push + 히스토리 저장 */
  applyLocal: (base64: string, kind: LocalEditKind) => Promise<void>
  undo: () => void
  clear: () => void
  setInstantRun: (on: boolean) => void
  acceptFreeBgConsent: () => void
  hydrate: () => Promise<void>
}

export const useDirectorStore = create<DirectorState>((set, get) => ({
  stack: [],
  loading: false,
  error: null,
  instantRun: false,
  freeBgProgress: null,
  freeBgConsent: false,

  current: () => {
    const s = get().stack
    return s.length > 0 ? s[s.length - 1] : null
  },
  setSource: (base64) => set({ stack: base64 ? [base64] : [], error: null }),

  run: (method, opts) =>
    runTool((imageBase64) =>
      window.nais.invoke('director:run', {
        method,
        imageBase64,
        prompt: opts?.prompt,
        defry: opts?.defry
      })
    ),

  upscale: () => runTool((imageBase64) => window.nais.invoke('images:upscale', { imageBase64 })),

  removeBackgroundFree: () =>
    runTool(async (imageBase64) => {
      const off = window.nais.on('images:removeBackgroundFreeProgress', (freeBgProgress) => {
        if (get().loading) set({ freeBgProgress })
      })
      try {
        return await window.nais.invoke('images:removeBackgroundFree', { imageBase64 })
      } finally {
        off()
      }
    }),

  applyLocal: async (base64, kind) => {
    // 로컬 연산이라 loading 없이 즉시 push — undo/결과 뱃지는 스택 기반이라 그대로 동작
    set({ stack: [...get().stack, base64], error: null })
    try {
      const res = await window.nais.invoke('images:saveLocal', { base64, kind })
      if ('error' in res) {
        toast(res.error, 'error')
        return
      }
      void useGenerationStore.getState().refreshHistory()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  },

  undo: () => {
    const s = get().stack
    if (s.length > 1) set({ stack: s.slice(0, -1), error: null })
  },

  clear: () => {
    const stack = get().stack
    const gen = useGenerationStore.getState()
    if (gen.source && stack.includes(gen.source.imageBase64)) gen.setSource(null)
    if (gen.inpaintTarget && stack.includes(gen.inpaintTarget.base64)) gen.cancelInpaint()
    set({ stack: [], error: null })
  },

  setInstantRun: (instantRun) => {
    set({ instantRun })
    void window.nais.invoke('settings:set', {
      key: 'director_instant_run',
      value: instantRun ? '1' : '0'
    })
  },

  acceptFreeBgConsent: () => {
    set({ freeBgConsent: true })
    void window.nais.invoke('settings:set', { key: 'director_free_bg_consent', value: '1' })
  },

  hydrate: async () => {
    const [instant, consent] = await Promise.all([
      window.nais.invoke('settings:get', { key: 'director_instant_run' }),
      window.nais.invoke('settings:get', { key: 'director_free_bg_consent' })
    ])
    set({ instantRun: instant.value === '1', freeBgConsent: consent.value === '1' })
  }
}))

/** 현재 이미지에 툴을 실행한다. 이미 실행 중이면 무시하고, 실패는 토스트로 알린다 */
async function runTool(
  request: (imageBase64: string) => Promise<{ base64: string } | { error: string }>
): Promise<void> {
  const { current, loading, stack } = useDirectorStore.getState()
  const imageBase64 = current()
  if (!imageBase64 || loading) return
  useDirectorStore.setState({ loading: true, error: null, freeBgProgress: null })
  try {
    const res = await request(imageBase64)
    if ('error' in res) {
      toast(res.error, 'error')
      return
    }
    settleResult(stack, res.base64)
    void useGenerationStore.getState().refreshHistory()
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error')
  } finally {
    useDirectorStore.setState({ loading: false, freeBgProgress: null })
  }
}

/**
 * 요청을 보낼 때의 스택이 그대로면 결과를 쌓는다. 그사이 다른 이미지를 열거나 비웠으면
 * 결과는 히스토리에만 저장된 채 현재 스택에는 붙이지 않으므로, 결과가 사라진 것처럼 보이지 않게 알린다
 */
function settleResult(stack: string[], base64: string): void {
  if (useDirectorStore.getState().stack === stack) {
    useDirectorStore.setState({ stack: [...stack, base64] })
    return
  }
  toast(t('ui.directorResultSavedToHistoryOnly'), 'info')
}

/** 히스토리 등에서 이미지를 디렉터 툴로 열기 (base64 로드 후 페이지 전환) */
export async function openInDirector(filePath: string): Promise<void> {
  const res = await window.nais.invoke('images:readForSource', { filePath })
  if ('error' in res) {
    toast(res.error, 'error')
    return
  }
  useDirectorStore.getState().setSource(res.base64)
  useLayoutStore.getState().setCenterMode('director')
}
