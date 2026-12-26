import { Copy, Search, Trash2, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import type { ListSelection } from '../lib/edit-selection'
import { useT } from '../lib/i18n'
import type { ThumbnailPreview } from '../lib/thumbnail-preview'
import { cn } from '../lib/utils'
import { askConfirm } from '../stores/dialog-store'
import { Button } from './ui/button'
import { Input } from './ui/input'

/** 캐릭터/조각/레퍼런스 라이브러리 오버레이가 함께 쓰는 조각들 */

export function OverlayCloseButton({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useT()
  return (
    <Button
      size="icon"
      variant="ghost"
      className="h-7 w-7 shrink-0"
      aria-label={t('ui.close')}
      title={t('ui.close')}
      onClick={onClose}
    >
      <X size={15} />
    </Button>
  )
}

export function OverlaySearch({
  value,
  placeholder,
  onChange
}: {
  value: string
  placeholder: string
  onChange: (value: string) => void
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-1.5">
      <div className="relative flex-1">
        <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-faint" />
        <Input
          className="pl-7"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </div>
  )
}

/** 선택 모드 카드의 체크 표시 */
export function SelectionMark({ checked }: { checked: boolean }): React.JSX.Element {
  return (
    <span
      className={cn(
        'grid size-4 shrink-0 place-items-center rounded border-2',
        checked ? 'border-accent bg-accent text-on-accent' : 'border-line'
      )}
    >
      {checked && <span className="text-[9px] leading-none">✓</span>}
    </span>
  )
}

/** 선택 개수 + 전체/해제, 오른쪽에 선택 항목에 대한 동작 */
export function SelectionBar({
  selection,
  hint,
  children
}: {
  selection: ListSelection
  hint?: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useT()
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-line pb-2 text-[12px]">
      {hint && <span className="text-muted">{hint}</span>}
      <span className="text-muted">{t('ui.valueItems', selection.selected.size)}</span>
      <Button size="sm" variant="ghost" onClick={selection.selectAll}>
        {t('ui.all')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={selection.selected.size === 0}
        onClick={selection.clear}
      >
        {t('ui.clear')}
      </Button>
      <div className="flex-1" />
      {children}
    </div>
  )
}

/**
 * 편집 모드 일괄 작업 바 — 복제/삭제는 공통, 라이브러리별 동작은 children으로 그 사이에 둔다.
 * 복제는 화면에 보이는 순서대로 하나씩 진행한다.
 */
export function BulkEditBar({
  selection,
  visibleIds,
  deleteMessage,
  onDuplicate,
  onDelete,
  children
}: {
  selection: ListSelection
  visibleIds: number[]
  deleteMessage: string
  onDuplicate: (id: number) => Promise<void>
  onDelete: (id: number) => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useT()
  const { selected, clear } = selection
  const duplicateSelected = async (): Promise<void> => {
    for (const id of visibleIds.filter((id) => selected.has(id))) await onDuplicate(id)
    clear()
  }
  const deleteSelected = async (): Promise<void> => {
    const confirmed = await askConfirm(t('ui.deleteSelected'), {
      message: deleteMessage,
      confirmLabel: t('ui.delete'),
      danger: true
    })
    if (!confirmed) return
    for (const id of selected) onDelete(id)
    clear()
  }
  return (
    <SelectionBar selection={selection}>
      <Button
        size="sm"
        variant="ghost"
        className="gap-1"
        disabled={selected.size === 0}
        onClick={() => void duplicateSelected()}
      >
        <Copy size={12} /> {t('ui.duplicate')}
      </Button>
      {children}
      <Button
        size="sm"
        variant="ghost"
        className="gap-1 text-danger-ink hover:text-danger-ink"
        disabled={selected.size === 0}
        onClick={() => void deleteSelected()}
      >
        <Trash2 size={12} /> {t('ui.delete')}
      </Button>
    </SelectionBar>
  )
}

/** useThumbnailPreview의 미리보기를 화면 최상단에 그린다 */
export function ThumbnailPreviewImage({
  preview
}: {
  preview: ThumbnailPreview | null
}): React.JSX.Element | null {
  if (!preview) return null
  return createPortal(
    <img
      src={`data:image/webp;base64,${preview.src}`}
      className="pointer-events-none fixed z-50 size-44 rounded-lg border border-line object-cover shadow-2xl"
      style={{ top: preview.top, left: preview.left }}
      alt=""
    />,
    document.body
  )
}
