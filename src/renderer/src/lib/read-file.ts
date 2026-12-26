/** 파일을 data URL로 읽는다 */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('File read failed'))
    reader.onabort = () => reject(new Error('File read aborted'))
    reader.readAsDataURL(file)
  })
}

/** 이름을 붙여 메인 프로세스에 넘길 이미지 파일 읽기 */
export async function readNamedImage(file: File): Promise<{ name: string; base64: string }> {
  return { name: file.name, base64: await readFileAsDataUrl(file) }
}
