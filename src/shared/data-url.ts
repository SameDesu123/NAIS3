/** Image data arrives either as plain base64 or as a data URL; returns the plain base64 */
export function stripDataUrl(value: string): string {
  return value.replace(/^data:[^,]+,/, '')
}
