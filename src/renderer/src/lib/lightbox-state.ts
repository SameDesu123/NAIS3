import { useCallback, useEffect, useState } from 'react'

interface LightboxState {
  /** 보고 있는 이미지의 현재 위치, 닫혀 있으면 -1 */
  index: number
  open: (filePath: string) => void
  close: () => void
  showIndex: (index: number) => void
}

/**
 * 이미지 목록 위에 띄우는 라이트박스 상태.
 * 인덱스가 아닌 경로로 추적해, 목록을 다시 읽어 앞에 새 이미지가 끼어도 보던 이미지가 밀리지 않는다.
 */
export function useLightbox(
  images: readonly { filePath: string }[],
  loading: boolean
): LightboxState {
  const [path, setPath] = useState<string | null>(null)
  const index = path ? images.findIndex((i) => i.filePath === path) : -1
  // 보던 이미지가 목록에서 빠지면(삭제·새로고침) 닫힌 상태로 정리 — 나중에 다시 로드돼도 저절로 열리지 않게
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (path && index < 0 && !loading) setPath(null)
  }, [path, index, loading])
  return {
    index,
    open: setPath,
    close: useCallback(() => setPath(null), []),
    showIndex: (next) => setPath(images[next]?.filePath ?? null)
  }
}
