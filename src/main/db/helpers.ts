import type Database from 'better-sqlite3'

/** Shared SQL for the tables behind the sidebar lists. Table and column names are never user input. */

/** The position after the last row. For gen_scenes, order is kept within one preset */
export function nextSortOrder(db: Database.Database, table: string): number
export function nextSortOrder(db: Database.Database, table: 'gen_scenes', presetId: number): number
export function nextSortOrder(db: Database.Database, table: string, presetId?: number): number {
  const scoped = presetId !== undefined
  return db
    .prepare(
      `SELECT COALESCE(MAX(sort_order), 0) + 1 FROM ${table}${scoped ? ' WHERE preset_id = ?' : ''}`
    )
    .pluck()
    .get(...(scoped ? [presetId] : [])) as number
}

/** Saves the ids in the given order */
export function reorderRows(db: Database.Database, table: string, ids: number[]): void {
  const update = db.prepare(`UPDATE ${table} SET sort_order = ? WHERE id = ?`)
  db.transaction(() => ids.forEach((id, i) => update.run(i, id)))()
}

/**
 * Updates the columns that have a value and leaves the `undefined` ones alone.
 * Booleans are stored as 1/0. `touch` also sets updated_at, for tables that have it.
 */
export function updateRow(
  db: Database.Database,
  table: string,
  id: number,
  columns: Record<string, unknown>,
  { touch = false }: { touch?: boolean } = {}
): void {
  const changed = Object.entries(columns).filter(([, value]) => value !== undefined)
  if (changed.length === 0) return
  const sets = changed.map(([column]) => `${column} = ?`)
  if (touch) sets.push(`updated_at = datetime('now')`)
  db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(
    ...changed.map(([, value]) => (typeof value === 'boolean' ? Number(value) : value)),
    id
  )
}

/** `?,?,?` for an IN (...) list */
export function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',')
}
