import { create } from 'zustand'
import type { ImageMetadata } from '@shared/types'

/**
 * 두 이미지 비교 — 이미 있는 이미지 두 장을 나란히 놓고 생성 메타데이터 차이를 보여 준다.
 * 생성하지 않는다 (Anlas 사용 없음). 진입점은 openCompare(a, b) 하나 —
 * 우클릭 메뉴의 "A와 비교", 라이브러리 두 장 선택, 이후 코드(시드 고정 스윕 결과 등)가 같이 쓴다.
 */

export interface CompareSide {
  filePath: string
  loading: boolean
  meta: ImageMetadata | null
  /** 메타데이터를 읽지 못한 이유 (IPC 오류 문구) */
  error: string | null
}

export interface CompareOpenOptions {
  /** 닫을 때 포커스를 돌려줄 요소. 없으면 열 때 포커스가 있던 요소 */
  returnFocus?: HTMLElement | null
}

/** 지금 포커스가 있는 요소 — 메뉴 안(곧 사라짐)이나 body면 null */
function currentFocus(): HTMLElement | null {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || el === document.body) return null
  return el.closest('[role="menu"]') ? null : el
}

interface CompareState {
  open: boolean
  a: CompareSide | null
  b: CompareSide | null
  /** 닫을 때 포커스를 돌려줄 요소 — 연 곳 (메뉴 항목은 닫히며 사라지므로 메뉴를 띄운 요소) */
  returnFocus: HTMLElement | null
  /** 우클릭 메뉴에서 "비교 A로 지정"한 이미지 — 다른 이미지의 "A와 비교"로 비교 뷰를 연다 */
  pendingA: string | null
  setPendingA: (filePath: string | null) => void
  /** 두 이미지(파일 경로)로 비교 뷰를 연다. 메타데이터는 images:readMetadata로 양쪽을 동시에 읽는다 */
  openCompare: (aFilePath: string, bFilePath: string, options?: CompareOpenOptions) => void
  swap: () => void
  close: () => void
}

function loadingSide(filePath: string): CompareSide {
  return { filePath, loading: true, meta: null, error: null }
}

/** 늦게 끝난 이전 요청이 새 비교를 덮지 않게 요청마다 번호를 붙인다 */
let requestSerial = 0

async function readSide(filePath: string): Promise<CompareSide> {
  try {
    const res = await window.nais.invoke('images:readMetadata', { filePath })
    if ('error' in res) return { filePath, loading: false, meta: null, error: res.error }
    return { filePath, loading: false, meta: res.meta, error: null }
  } catch (e) {
    return {
      filePath,
      loading: false,
      meta: null,
      error: e instanceof Error ? e.message : String(e)
    }
  }
}

export const useCompareStore = create<CompareState>((set, get) => ({
  open: false,
  a: null,
  b: null,
  returnFocus: null,
  pendingA: null,

  setPendingA: (filePath) => set({ pendingA: filePath }),

  openCompare: (aFilePath, bFilePath, options) => {
    const serial = ++requestSerial
    set({
      open: true,
      a: loadingSide(aFilePath),
      b: loadingSide(bFilePath),
      returnFocus: options?.returnFocus !== undefined ? options.returnFocus : currentFocus()
    })
    for (const key of ['a', 'b'] as const) {
      const filePath = key === 'a' ? aFilePath : bFilePath
      void readSide(filePath).then((side) => {
        if (serial !== requestSerial) return
        // 그사이 A/B를 바꿨을 수 있다 — 파일 경로로 지금 자리를 찾는다
        const state = get()
        if (state.a?.filePath === filePath && state.a.loading) set({ a: side })
        else if (state.b?.filePath === filePath && state.b.loading) set({ b: side })
      })
    }
  },

  swap: () => {
    const { a, b } = get()
    set({ a: b, b: a })
  },

  close: () => {
    requestSerial++
    set({ open: false })
  }
}))

/** 코드에서 비교 뷰를 여는 진입점 (예: 스윕 결과 두 장) */
export function openCompare(
  aFilePath: string,
  bFilePath: string,
  options?: CompareOpenOptions
): void {
  useCompareStore.getState().openCompare(aFilePath, bFilePath, options)
}
