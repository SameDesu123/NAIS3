import { useState } from 'react'

export interface ThumbnailPreview {
  src: string
  top: number
  left: number
}

// 미리보기 이미지의 size-44와 같은 값
const PREVIEW_SIZE = 176

/** 썸네일 호버 미리보기 — 카드 오른쪽 바깥에 고정 위치로 (카드 내용을 가리지 않게) */
export function useThumbnailPreview(): {
  preview: ThumbnailPreview | null
  /** 카드(data-preview-card) 안의 썸네일에 마우스를 올렸을 때 */
  showPreview: (e: React.MouseEvent, thumbnail: string) => void
  hidePreview: () => void
} {
  const [preview, setPreview] = useState<ThumbnailPreview | null>(null)

  const showPreview = (e: React.MouseEvent, thumbnail: string): void => {
    const card = e.currentTarget.closest('[data-preview-card]')
    if (!card) return
    const rect = card.getBoundingClientRect()
    const top = Math.max(
      8,
      Math.min(rect.top + rect.height / 2 - PREVIEW_SIZE / 2, window.innerHeight - PREVIEW_SIZE - 8)
    )
    const rightSpace = window.innerWidth - (rect.right + 10)
    const left =
      rightSpace >= PREVIEW_SIZE + 8
        ? rect.right + 10
        : Math.max(8, Math.min(rect.left - PREVIEW_SIZE - 10, window.innerWidth - PREVIEW_SIZE - 8))
    setPreview({ src: thumbnail, top, left })
  }

  return { preview, showPreview, hidePreview: () => setPreview(null) }
}
