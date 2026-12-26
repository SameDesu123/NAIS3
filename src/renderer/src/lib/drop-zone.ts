import { useCallback, useEffect, useState } from 'react'

/** 히스토리·씬 썸네일을 앱 안에서 끌 때 싣는 이미지 경로의 타입 */
export const IMAGE_PATH_DRAG_TYPE = 'nais/file-path'

/** 외부 파일 또는 앱 안에서 끌어온 이미지인지 */
function acceptsImageDrag(e: React.DragEvent): boolean {
  const { types } = e.dataTransfer
  return types.includes('Files') || types.includes(IMAGE_PATH_DRAG_TYPE)
}

interface ImageDropZone {
  dragOver: boolean
  dropProps: Pick<React.HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>
}

/**
 * 이미지 드롭존 — 외부 파일(onFiles, 이미지가 아닌 파일도 섞일 수 있다)과
 * 앱 안에서 끌어온 이미지(onPath)를 받는다.
 */
export function useImageDropZone({
  onPath,
  onFiles,
  disabled = false,
  dropEffect
}: {
  onPath: (filePath: string) => void
  onFiles: (files: File[]) => void
  disabled?: boolean
  dropEffect?: DataTransfer['dropEffect']
}): ImageDropZone {
  const [dragOver, setDragOver] = useState(false)
  useDragEndCleanup(useCallback(() => setDragOver(false), []))
  return {
    dragOver,
    dropProps: {
      onDragOver: (e) => {
        if (disabled || !acceptsImageDrag(e)) return
        e.preventDefault()
        if (dropEffect) e.dataTransfer.dropEffect = dropEffect
        setDragOver(true)
      },
      onDragLeave: (e) => {
        if (isLeavingDropZone(e)) setDragOver(false)
      },
      onDrop: (e) => {
        e.preventDefault()
        setDragOver(false)
        if (disabled) return
        const filePath = e.dataTransfer.getData(IMAGE_PATH_DRAG_TYPE)
        if (filePath) onPath(filePath)
        else onFiles([...(e.dataTransfer.files ?? [])])
      }
    }
  }
}

/** dragleave는 자식 위를 지나도 발생하므로, relatedTarget이 컨테이너 밖일 때만 해제해야 한다 */
function isLeavingDropZone(e: React.DragEvent): boolean {
  return !e.currentTarget.contains(e.relatedTarget as Node | null)
}

/** ESC 취소·다른 곳 드롭은 dragleave가 안 올 수 있어 window dragend/drop에서도 해제한다 */
function useDragEndCleanup(clear: () => void): void {
  useEffect(() => {
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
    }
  }, [clear])
}
