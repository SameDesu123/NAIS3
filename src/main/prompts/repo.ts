import { getDb } from '../db'
import { nextSortOrder, reorderRows, updateRow } from '../db/helpers'
import { t } from '../i18n'
import type { PresetParams, PromptParts, PromptPreset } from '../../shared/types'

/** 프롬프트 프리셋 CRUD — 프롬프트+네거티브+생성 파라미터(+3분할 조각)를 이름 붙여 저장 */

function parseJson<T>(raw: string | null): T | null {
  try {
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null // 깨진 JSON은 없음으로
  }
}

export function listPromptPresets(): PromptPreset[] {
  const rows = getDb()
    .prepare(
      'SELECT id, name, prompt, negative_prompt AS negativePrompt, params_json, prompt_parts_json FROM prompt_presets ORDER BY sort_order, id'
    )
    .all() as (Omit<PromptPreset, 'params' | 'promptParts'> & {
    params_json: string | null
    prompt_parts_json: string | null
  })[]
  return rows.map(({ params_json, prompt_parts_json, ...r }) => ({
    ...r,
    params: parseJson<PresetParams>(params_json),
    promptParts: parseJson<PromptParts>(prompt_parts_json)
  }))
}

export function createPromptPreset(
  name: string,
  prompt: string,
  negativePrompt: string,
  params?: PresetParams
): number {
  const db = getDb()
  const info = db
    .prepare(
      'INSERT INTO prompt_presets (name, prompt, negative_prompt, params_json, sort_order) VALUES (?, ?, ?, ?, ?)'
    )
    .run(
      name,
      prompt,
      negativePrompt,
      params ? JSON.stringify(params) : null,
      nextSortOrder(db, 'prompt_presets')
    )
  return Number(info.lastInsertRowid)
}

/** 프리셋 복제 — 프롬프트·네거티브·파라미터·3분할 조각을 모두 복사해 목록 끝에 추가. 원본이 없으면 0 */
export function duplicatePromptPreset(id: number): number {
  const db = getDb()
  const source = db
    .prepare(
      'SELECT name, prompt, negative_prompt, params_json, prompt_parts_json FROM prompt_presets WHERE id = ?'
    )
    .get(id) as
    | {
        name: string
        prompt: string
        negative_prompt: string
        params_json: string | null
        prompt_parts_json: string | null
      }
    | undefined
  if (!source) return 0
  const info = db
    .prepare(
      `INSERT INTO prompt_presets (name, prompt, negative_prompt, params_json, prompt_parts_json, sort_order)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      t('ui.valueCopy', source.name),
      source.prompt,
      source.negative_prompt,
      source.params_json,
      source.prompt_parts_json,
      nextSortOrder(db, 'prompt_presets')
    )
  return Number(info.lastInsertRowid)
}

export function updatePromptPreset(
  id: number,
  patch: Partial<
    Pick<PromptPreset, 'name' | 'prompt' | 'negativePrompt' | 'params' | 'promptParts'>
  >
): void {
  const json = (value: object | null | undefined): string | null | undefined =>
    value === undefined ? undefined : value && JSON.stringify(value)
  updateRow(getDb(), 'prompt_presets', id, {
    name: patch.name,
    prompt: patch.prompt,
    negative_prompt: patch.negativePrompt,
    params_json: json(patch.params),
    prompt_parts_json: json(patch.promptParts)
  })
}

export function deletePromptPreset(id: number): void {
  getDb().prepare('DELETE FROM prompt_presets WHERE id = ?').run(id)
}

export function reorderPromptPresets(ids: number[]): void {
  reorderRows(getDb(), 'prompt_presets', ids)
}
