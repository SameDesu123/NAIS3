/** Replaces the characters Windows does not allow in file names. The result can be empty */
export function replaceForbiddenChars(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, '_')
}
