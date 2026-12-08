import type { ImageMetadata } from '@shared/types'
import { normalizeSearchModel } from '@shared/search-extract'
import { parseWeights } from './prompt-weights'

/**
 * 두 이미지 메타데이터 비교 — 비교 뷰가 쓰는 순수 함수 모음.
 * 프롬프트는 쉼표(와 줄바꿈)로 태그를 나눠 태그 단위로, 파라미터는 다른 것만 돌려준다.
 */

/** 프롬프트의 태그 하나. key는 가중치 문법을 벗긴 비교용 이름, weight는 NAI 실효 가중치 */
export interface PromptTag {
  key: string
  weight: number
}

/**
 * same: 양쪽에 같은 가중치로 있다 / onlyA·onlyB: 한쪽에만 있다 /
 * weight: 양쪽에 있지만 가중치가 다르다 (otherWeight가 반대쪽 값)
 */
export type TagStatus = 'same' | 'onlyA' | 'onlyB' | 'weight'

export interface TagDiffEntry {
  tag: PromptTag
  status: TagStatus
  otherWeight?: number
}

/** 각 쪽 태그를 원래 순서대로, 반대쪽과 비교한 상태와 함께 */
export interface TagDiff {
  a: TagDiffEntry[]
  b: TagDiffEntry[]
  /** 순서를 빼고 하나라도 다르면 true */
  changed: boolean
}

const NUMERIC_OPEN = /^-?\d+(?:\.\d+)?::/
const WEIGHT_EPSILON = 1e-6

/** 태그 앞의 가중치 문법 길이 — 공백·중괄호·대괄호·`1.2::` */
function leadingSyntax(text: string): number {
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '{' || ch === '[' || ch === ' ' || ch === '\t') {
      i++
      continue
    }
    const numeric = NUMERIC_OPEN.exec(text.slice(i))
    if (numeric) {
      i += numeric[0].length
      continue
    }
    break
  }
  return i
}

/** 비교용 이름: 가중치 문법(`{}`, `[]`, `1.2::`, `::`)을 벗기고 공백을 하나로 */
function tagKey(text: string): string {
  return text
    .replace(/-?\d+(?:\.\d+)?::/g, ' ')
    .replace(/::/g, ' ')
    .replace(/[{}[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 프롬프트 → 태그 목록. 앱의 다른 곳처럼 쉼표로 나누고(줄바꿈도 경계), 빈 태그는 버린다.
 * `1.2::a, b::`처럼 여러 태그를 감싸는 가중치도 각 태그에 적용된 값으로 계산한다.
 */
export function splitPromptTags(prompt: string): PromptTag[] {
  const segments = parseWeights(prompt)
  const weightAt = (pos: number): number =>
    segments.find((s) => s.start <= pos && pos < s.end)?.weight ?? 1
  const tags: PromptTag[] = []
  let start = 0
  for (let i = 0; i <= prompt.length; i++) {
    const ch = prompt[i]
    if (i < prompt.length && ch !== ',' && ch !== '\n') continue
    const raw = prompt.slice(start, i)
    const key = tagKey(raw)
    if (key) tags.push({ key, weight: weightAt(start + leadingSyntax(raw)) })
    start = i + 1
  }
  return tags
}

function sameWeight(a: number, b: number): boolean {
  return Math.abs(a - b) < WEIGHT_EPSILON
}

/** 한쪽 태그들을 반대쪽과 짝지어 상태를 매긴다. 같은 태그가 여러 번이면 등장 순서대로 짝짓는다 */
function markSide(own: PromptTag[], other: PromptTag[], only: 'onlyA' | 'onlyB'): TagDiffEntry[] {
  const pool = new Map<string, number[]>()
  for (const tag of other) {
    const weights = pool.get(tag.key)
    if (weights) weights.push(tag.weight)
    else pool.set(tag.key, [tag.weight])
  }
  return own.map((tag) => {
    const weights = pool.get(tag.key)
    const otherWeight = weights?.shift()
    if (otherWeight === undefined) return { tag, status: only }
    if (sameWeight(tag.weight, otherWeight)) return { tag, status: 'same' }
    return { tag, status: 'weight', otherWeight }
  })
}

/** 두 프롬프트의 태그 단위 비교. 순서만 바뀐 것은 차이로 보지 않는다 */
export function diffPromptTags(a: string, b: string): TagDiff {
  const tagsA = splitPromptTags(a)
  const tagsB = splitPromptTags(b)
  const entriesA = markSide(tagsA, tagsB, 'onlyA')
  const entriesB = markSide(tagsB, tagsA, 'onlyB')
  return {
    a: entriesA,
    b: entriesB,
    changed: [...entriesA, ...entriesB].some((entry) => entry.status !== 'same')
  }
}

export interface CharacterDiff {
  /** 0부터 — 같은 순번의 캐릭터끼리 비교한다 */
  index: number
  /** 해당 순번의 캐릭터가 각 쪽에 있는지 */
  inA: boolean
  inB: boolean
  prompt: TagDiff
  negativePrompt: TagDiff
}

export type ScalarKey =
  | 'model'
  | 'seed'
  | 'steps'
  | 'scale'
  | 'cfgRescale'
  | 'sampler'
  | 'noiseSchedule'
  | 'resolution'
  | 'vibes'
  | 'characterReferences'

/** 다른 파라미터 하나. 값이 없으면 null (표시: —) */
export interface ScalarDiff {
  key: ScalarKey
  a: string | null
  b: string | null
}

function text(value: string | number | undefined | null): string | null {
  if (value === undefined || value === null) return null
  const s = String(value).trim()
  return s === '' ? null : s
}

function modelLabel(meta: ImageMetadata): string | null {
  return text(meta.modelId ?? meta.model)
}

/** 모델 비교 키 — API id와 PNG Source 문자열이 같은 모델이면 같게 (모르면 원문) */
function modelKey(meta: ImageMetadata): string | null {
  const label = modelLabel(meta)
  return label ? (normalizeSearchModel(label) ?? label) : null
}

function resolution(meta: ImageMetadata): string | null {
  return meta.width && meta.height ? `${meta.width}×${meta.height}` : null
}

/** 순서 고정 — 비교 뷰에 이 순서로 나온다. 값이 다른 것만 돌려준다 */
export function diffScalars(a: ImageMetadata, b: ImageMetadata): ScalarDiff[] {
  const rows: { key: ScalarKey; a: string | null; b: string | null; same?: boolean }[] = [
    { key: 'model', a: modelLabel(a), b: modelLabel(b), same: modelKey(a) === modelKey(b) },
    { key: 'seed', a: text(a.seed), b: text(b.seed) },
    { key: 'steps', a: text(a.steps), b: text(b.steps) },
    { key: 'scale', a: text(a.cfgScale), b: text(b.cfgScale) },
    { key: 'cfgRescale', a: text(a.cfgRescale), b: text(b.cfgRescale) },
    { key: 'sampler', a: text(a.sampler), b: text(b.sampler) },
    { key: 'noiseSchedule', a: text(a.noiseSchedule), b: text(b.noiseSchedule) },
    { key: 'resolution', a: resolution(a), b: resolution(b) },
    { key: 'vibes', a: String(a.vibes?.length ?? 0), b: String(b.vibes?.length ?? 0) },
    {
      key: 'characterReferences',
      a: String(a.characterReferenceCount ?? 0),
      b: String(b.characterReferenceCount ?? 0)
    }
  ]
  return rows
    .filter((row) => !(row.same ?? row.a === row.b))
    .map(({ key, a: valueA, b: valueB }) => ({ key, a: valueA, b: valueB }))
}

export interface MetadataDiff {
  prompt: TagDiff
  negativePrompt: TagDiff
  characters: CharacterDiff[]
  scalars: ScalarDiff[]
  /** 프롬프트·캐릭터·파라미터 중 하나라도 다르면 true */
  changed: boolean
}

/** 두 메타데이터 비교. 캐릭터는 같은 순번끼리, 한쪽에만 있으면 그쪽 태그가 전부 onlyA/onlyB */
export function diffMetadata(a: ImageMetadata, b: ImageMetadata): MetadataDiff {
  const charsA = a.characterPrompts ?? []
  const charsB = b.characterPrompts ?? []
  const characters: CharacterDiff[] = []
  for (let i = 0; i < Math.max(charsA.length, charsB.length); i++) {
    const ca = charsA[i]
    const cb = charsB[i]
    characters.push({
      index: i,
      inA: !!ca,
      inB: !!cb,
      prompt: diffPromptTags(ca?.prompt ?? '', cb?.prompt ?? ''),
      negativePrompt: diffPromptTags(ca?.negativePrompt ?? '', cb?.negativePrompt ?? '')
    })
  }
  const prompt = diffPromptTags(a.prompt, b.prompt)
  const negativePrompt = diffPromptTags(a.negativePrompt, b.negativePrompt)
  const scalars = diffScalars(a, b)
  return {
    prompt,
    negativePrompt,
    characters,
    scalars,
    changed:
      prompt.changed ||
      negativePrompt.changed ||
      scalars.length > 0 ||
      characters.some((c) => c.inA !== c.inB || c.prompt.changed || c.negativePrompt.changed)
  }
}

/** 가중치 표시 — 소수 셋째 자리까지 (`{{a}}` 1.1025와 `1.1::a::`가 같아 보이지 않게) */
export function formatWeight(weight: number): string {
  return String(Math.round(weight * 1000) / 1000)
}
