import * as DialogPrimitive from '@radix-ui/react-dialog'
import { ArrowLeftRight, ImageOff, Loader2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { imageUrl } from '../lib/constants'
import { useT } from '../lib/i18n'
import {
  diffMetadata,
  formatWeight,
  type ScalarKey,
  type TagDiff,
  type TagDiffEntry,
  type TagStatus
} from '../lib/metadata-diff'
import { cn } from '../lib/utils'
import { useCompareStore, type CompareSide } from '../stores/compare-store'
import { Button } from './ui/button'

type Translate = ReturnType<typeof useT>

/** 파일 경로 → 표시용 이름. 브라우저 작업 공간의 data:/blob: 경로는 이름이 없다 */
function fileName(filePath: string): string | null {
  if (filePath.startsWith('data:') || filePath.startsWith('blob:')) return null
  return filePath.split(/[\\/]/).pop() || null
}

/**
 * 두 이미지 비교 뷰 — 이미지 두 장을 화면에 맞춰 나란히, 오른쪽(좁으면 아래)에 메타데이터 차이.
 * Radix Dialog라 Esc로 닫히고 포커스가 갇히며, 닫으면 연 곳으로 포커스가 돌아간다.
 */
export function CompareDialog(): React.JSX.Element {
  const t = useT()
  const open = useCompareStore((s) => s.open)
  const a = useCompareStore((s) => s.a)
  const b = useCompareStore((s) => s.b)
  const swap = useCompareStore((s) => s.swap)
  const close = useCompareStore((s) => s.close)
  const returnFocus = useCompareStore((s) => s.returnFocus)

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && close()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
        <DialogPrimitive.Content
          className="fixed inset-3 z-50 flex flex-col overflow-hidden rounded-2xl border border-line bg-surface text-ink shadow-2xl outline-none"
          onCloseAutoFocus={(e) => {
            // 연 곳으로 돌려준다 — 우클릭 메뉴로 열었으면 Radix가 기억한 요소(메뉴 항목)는 이미 없다
            if (returnFocus?.isConnected) {
              e.preventDefault()
              returnFocus.focus({ preventScroll: true })
            }
          }}
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <DialogPrimitive.Title className="text-[15px] font-semibold text-ink">
                {t('ui.compareImages')}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="truncate text-[12px] text-muted">
                {t('ui.compareDescription')}
              </DialogPrimitive.Description>
            </div>
            <Button size="sm" variant="ghost" className="gap-1.5" onClick={swap}>
              <ArrowLeftRight size={14} aria-hidden /> {t('ui.compareSwap')}
            </Button>
            <DialogPrimitive.Close
              aria-label={t('ui.compareClose')}
              title={t('ui.compareClose')}
              className="grid size-8 place-items-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              <X size={16} aria-hidden />
            </DialogPrimitive.Close>
          </header>
          {a && b && (
            <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
              <div className="grid min-h-[40vh] min-w-0 flex-1 grid-cols-2 gap-3 p-3">
                <ComparePane side={a} label="A" title={t('ui.compareImageA')} />
                <ComparePane side={b} label="B" title={t('ui.compareImageB')} />
              </div>
              <section
                aria-label={t('ui.imageMetadata')}
                className="max-h-[45vh] shrink-0 overflow-y-auto border-t border-line p-4 lg:max-h-none lg:w-[420px] lg:border-l lg:border-t-0"
              >
                <DiffPanel a={a} b={b} />
              </section>
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function SideBadge({ label }: { label: 'A' | 'B' }): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-5 shrink-0 place-items-center rounded font-mono text-[11px] font-semibold',
        label === 'A' ? 'bg-danger/15 text-danger-ink' : 'bg-success/15 text-success-ink'
      )}
    >
      {label}
    </span>
  )
}

/** 한쪽 이미지 — 칸에 맞춰 비율 유지 (object-contain) */
function ComparePane({
  side,
  label,
  title
}: {
  side: CompareSide
  label: 'A' | 'B'
  title: string
}): React.JSX.Element {
  const name = fileName(side.filePath)
  return (
    <figure className="flex min-h-0 min-w-0 flex-col gap-1.5">
      <figcaption className="flex min-w-0 items-center gap-1.5 text-[12px]">
        <SideBadge label={label} />
        <span className="font-medium text-ink">{title}</span>
        {name && (
          <span className="truncate font-mono text-[11px] text-muted" title={side.filePath}>
            {name}
          </span>
        )}
      </figcaption>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg border border-line bg-paper">
        <img
          src={imageUrl(side.filePath)}
          alt={name ? `${title} — ${name}` : title}
          className="max-h-full max-w-full object-contain"
          draggable={false}
        />
      </div>
    </figure>
  )
}

function scalarLabel(key: ScalarKey, t: Translate): string {
  switch (key) {
    case 'model':
      return t('ui.model')
    case 'seed':
      return t('ui.seed')
    case 'steps':
      return t('ui.steps')
    case 'scale':
      return 'CFG'
    case 'cfgRescale':
      return 'CFG Rescale'
    case 'sampler':
      return t('ui.sampler')
    case 'noiseSchedule':
      return t('ui.schedule')
    case 'resolution':
      return t('ui.resolution')
    case 'vibes':
      return t('ui.compareVibeCount')
    case 'characterReferences':
      return t('ui.compareCharacterReferences')
  }
}

function Notice({
  children,
  tone = 'muted'
}: {
  children: React.ReactNode
  tone?: 'muted' | 'warning'
}): React.JSX.Element {
  return (
    <p
      role="status"
      className={cn(
        'flex items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px]',
        tone === 'warning'
          ? 'border-warning/40 bg-warning/10 text-warning-ink'
          : 'border-line bg-surface-2 text-muted'
      )}
    >
      {tone === 'warning' && <ImageOff size={15} className="mt-0.5 shrink-0" aria-hidden />}
      <span>{children}</span>
    </p>
  )
}

function DiffPanel({ a, b }: { a: CompareSide; b: CompareSide }): React.JSX.Element {
  const t = useT()
  const [differencesOnly, setDifferencesOnly] = useState(false)
  const diff = useMemo(() => (a.meta && b.meta ? diffMetadata(a.meta, b.meta) : null), [a, b])

  if (a.loading || b.loading) {
    return (
      <p role="status" className="flex items-center justify-center gap-2 py-10 text-muted">
        <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden />
        {t('ui.reading')}
      </p>
    )
  }
  if (!diff) {
    return (
      <Notice tone="warning">
        {!a.meta && !b.meta
          ? t('ui.compareNoMetadataBoth')
          : !a.meta
            ? t('ui.compareNoMetadataA')
            : t('ui.compareNoMetadataB')}
      </Notice>
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <Legend />
        <button
          type="button"
          aria-pressed={differencesOnly}
          onClick={() => setDifferencesOnly((v) => !v)}
          className={cn(
            'ml-auto rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors',
            differencesOnly
              ? 'border-accent bg-accent text-on-accent'
              : 'border-line text-muted hover:bg-surface-2 hover:text-ink'
          )}
        >
          {t('ui.compareDifferencesOnly')}
        </button>
      </div>
      {!diff.changed && <Notice>{t('ui.compareNoDifferences')}</Notice>}

      <section aria-labelledby="compare-settings" className="flex flex-col gap-2">
        <h3 id="compare-settings" className="text-[13px] font-semibold text-ink">
          {t('ui.compareSettings')}
        </h3>
        {diff.scalars.length === 0 ? (
          <p className="text-[12px] text-muted">{t('ui.compareSettingsSame')}</p>
        ) : (
          <table className="w-full table-fixed border-collapse text-[12px]">
            <thead>
              <tr className="text-left text-muted">
                <th scope="col" className="w-[34%] pb-1 font-medium">
                  <span className="sr-only">{t('ui.compareSettings')}</span>
                </th>
                <th scope="col" className="pb-1 font-medium">
                  {t('ui.compareImageA')}
                </th>
                <th scope="col" className="pb-1 font-medium">
                  {t('ui.compareImageB')}
                </th>
              </tr>
            </thead>
            <tbody>
              {diff.scalars.map((row) => (
                <tr key={row.key} className="border-t border-line align-top">
                  <th scope="row" className="py-1.5 pr-2 text-left font-medium text-muted">
                    {scalarLabel(row.key, t)}
                  </th>
                  <td className="break-all py-1.5 pr-2 font-mono text-danger-ink">
                    {row.a ?? '—'}
                  </td>
                  <td className="break-all py-1.5 font-mono text-success-ink">{row.b ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <TagSection
        id="compare-prompt"
        title={t('ui.prompt')}
        diff={diff.prompt}
        differencesOnly={differencesOnly}
      />
      <TagSection
        id="compare-negative"
        title={t('ui.negative')}
        diff={diff.negativePrompt}
        differencesOnly={differencesOnly}
      />
      {diff.characters.map((character) => {
        const id = `compare-character-${character.index}`
        return (
          <section key={id} aria-labelledby={id} className="flex flex-col gap-3">
            <h3 id={id} className="flex items-center gap-2 text-[13px] font-semibold text-ink">
              {t('ui.characterValue', character.index + 1)}
              {character.inA !== character.inB && (
                <StatusTag status={character.inA ? 'onlyA' : 'onlyB'} />
              )}
            </h3>
            <TagSection
              id={`${id}-prompt`}
              title={t('ui.prompt')}
              diff={character.prompt}
              differencesOnly={differencesOnly}
              nested
            />
            <TagSection
              id={`${id}-negative`}
              title={t('ui.negative')}
              diff={character.negativePrompt}
              differencesOnly={differencesOnly}
              nested
            />
          </section>
        )
      })}
    </div>
  )
}

const STATUS_STYLE: Record<TagStatus, { mark: string; className: string }> = {
  same: { mark: '', className: 'border-line text-muted' },
  onlyA: { mark: '−', className: 'border-danger/40 bg-danger/15 text-danger-ink' },
  onlyB: { mark: '+', className: 'border-success/40 bg-success/15 text-success-ink' },
  weight: { mark: '≈', className: 'border-warning/40 bg-warning/15 text-warning-ink' }
}

function statusLabel(status: TagStatus, t: Translate): string | null {
  if (status === 'onlyA') return t('ui.compareOnlyInA')
  if (status === 'onlyB') return t('ui.compareOnlyInB')
  if (status === 'weight') return t('ui.compareWeightDiffers')
  return null
}

function StatusTag({ status }: { status: TagStatus }): React.JSX.Element {
  const t = useT()
  const style = STATUS_STYLE[status]
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium',
        style.className
      )}
    >
      <span aria-hidden className="font-mono">
        {style.mark}
      </span>
      {statusLabel(status, t)}
    </span>
  )
}

function Legend(): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <StatusTag status="onlyA" />
      <StatusTag status="onlyB" />
      <StatusTag status="weight" />
    </div>
  )
}

function TagSection({
  id,
  title,
  diff,
  differencesOnly,
  nested = false
}: {
  id: string
  title: string
  diff: TagDiff
  differencesOnly: boolean
  nested?: boolean
}): React.JSX.Element {
  const t = useT()
  const Heading = nested ? 'h4' : 'h3'
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <Heading
        id={id}
        className={cn('font-semibold', nested ? 'text-[12px] text-muted' : 'text-[13px] text-ink')}
      >
        {title}
      </Heading>
      {!diff.changed && (
        <p className="text-[12px] text-muted">
          {diff.a.length === 0 && diff.b.length === 0 ? '—' : t('ui.compareTagsSame')}
        </p>
      )}
      {(diff.changed || !differencesOnly) && diff.a.length + diff.b.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <TagList
            label={`${title} — ${t('ui.compareImageA')}`}
            entries={diff.a}
            side="A"
            differencesOnly={differencesOnly}
          />
          <TagList
            label={`${title} — ${t('ui.compareImageB')}`}
            entries={diff.b}
            side="B"
            differencesOnly={differencesOnly}
          />
        </div>
      )}
    </section>
  )
}

function TagList({
  label,
  entries,
  side,
  differencesOnly
}: {
  label: string
  entries: TagDiffEntry[]
  side: 'A' | 'B'
  differencesOnly: boolean
}): React.JSX.Element {
  const t = useT()
  const shown = differencesOnly ? entries.filter((entry) => entry.status !== 'same') : entries
  return (
    <ul aria-label={label} className="flex min-w-0 flex-wrap content-start gap-1">
      {shown.length === 0 && (
        <li className="text-[12px] text-faint" aria-hidden>
          —
        </li>
      )}
      {shown.map((entry, i) => {
        const style = STATUS_STYLE[entry.status]
        const status = statusLabel(entry.status, t)
        // 가중치 방향은 양쪽 모두 A → B
        const weightChange =
          entry.status === 'weight' && entry.otherWeight !== undefined
            ? side === 'A'
              ? t(
                  'ui.compareWeightChangeValueValue',
                  formatWeight(entry.tag.weight),
                  formatWeight(entry.otherWeight)
                )
              : t(
                  'ui.compareWeightChangeValueValue',
                  formatWeight(entry.otherWeight),
                  formatWeight(entry.tag.weight)
                )
            : null
        return (
          <li
            key={`${entry.tag.key}-${i}`}
            title={weightChange ?? status ?? undefined}
            className={cn(
              'inline-flex max-w-full items-baseline gap-1 rounded border px-1.5 py-0.5 text-[12px]',
              style.className
            )}
          >
            {style.mark && (
              <span aria-hidden className="font-mono">
                {style.mark}
              </span>
            )}
            <span className="break-all">{entry.tag.key}</span>
            {entry.tag.weight !== 1 && (
              <span className="font-mono text-[11px]">×{formatWeight(entry.tag.weight)}</span>
            )}
            {(weightChange ?? status) && (
              <span className="sr-only">({weightChange ?? status})</span>
            )}
          </li>
        )
      })}
    </ul>
  )
}
