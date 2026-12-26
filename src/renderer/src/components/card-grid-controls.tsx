import { RectangleHorizontal, RectangleVertical, Square, type LucideIcon } from 'lucide-react'
import type { MessageId } from '@shared/i18n'
import type { CardOrientation } from '../lib/card-grid'
import { useT } from '../lib/i18n'
import { cn } from '../lib/utils'
import { IconButton } from './ui/icon-button'

const ORIENTATIONS: Record<
  CardOrientation,
  { icon: LucideIcon; tip: MessageId; next: CardOrientation }
> = {
  portrait: {
    icon: RectangleVertical,
    tip: 'ui.portraitCardsClickLandscape',
    next: 'landscape'
  },
  landscape: { icon: RectangleHorizontal, tip: 'ui.landscapeCardsClickSquare', next: 'square' },
  square: { icon: Square, tip: 'ui.squareCardsClickPortrait', next: 'portrait' }
}

/** 카드 그리드 모양 — 비율 순환(세로 → 가로 → 정사각)과 열 수(2~5) */
export function CardGridControls({
  orientation,
  onOrientationChange,
  columns,
  onColumnsChange
}: {
  orientation: CardOrientation
  onOrientationChange: (orientation: CardOrientation) => void
  columns: number
  onColumnsChange: (columns: number) => void
}): React.JSX.Element {
  const t = useT()
  // 저장된 값(localStorage)이 손상됐을 수 있다 — 버튼을 누르면 정상 값으로 돌아온다
  const { icon: Icon, tip, next } = ORIENTATIONS[orientation] ?? ORIENTATIONS.square
  return (
    <>
      <IconButton
        icon={<Icon size={16} />}
        tip={t(tip)}
        onClick={() => onOrientationChange(next)}
      />
      <div
        role="group"
        aria-label={t('ui.cardColumns')}
        className="flex items-center gap-0.5 rounded-md bg-surface-2 p-0.5"
      >
        {[2, 3, 4, 5].map((n) => (
          <button
            key={n}
            onClick={() => onColumnsChange(n)}
            aria-label={t('ui.columnCount', n)}
            aria-pressed={columns === n}
            className={cn(
              'grid size-6 place-items-center rounded text-[12px] font-medium transition-colors',
              columns === n ? 'bg-paper text-ink shadow-sm' : 'text-muted hover:text-ink'
            )}
          >
            {n}
          </button>
        ))}
      </div>
    </>
  )
}
