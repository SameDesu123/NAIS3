import type { useSortable } from '@dnd-kit/sortable'
import type { CSSProperties } from 'react'

// 카드 비율은 해상도와 무관하게 고정 (혼합 해상도에서도 레이아웃 균일)
export const CARD_ASPECT = {
  portrait: '832 / 1216',
  landscape: '1216 / 832',
  square: '1 / 1'
} as const

export type CardOrientation = keyof typeof CARD_ASPECT

/**
 * dnd 변환.
 * - axis 'y': 세로 리스트용 — 가로로는 움직이지 않는다 (찌부 방지)
 * - draggingOpacity: 실제 이동을 DragOverlay 클론이 맡을 때 원본을 숨기거나 흐리게 한다
 */
export function sortableStyle(
  sortable: ReturnType<typeof useSortable>,
  { axis = 'both', draggingOpacity }: { axis?: 'both' | 'y'; draggingOpacity?: number } = {}
): CSSProperties {
  const t = sortable.transform
  const x = t && axis === 'both' ? `${Math.round(t.x)}px` : '0'
  return {
    transform: t ? `translate3d(${x}, ${Math.round(t.y)}px, 0)` : undefined,
    transition: sortable.transition,
    opacity: sortable.isDragging ? draggingOpacity : undefined
  }
}
