import JSZip from 'jszip'
import type { MessageId } from '../../shared/i18n'
import type { GenerationRequest, OpusUsageStatus, SubscriptionInfo } from '../../shared/types'
import { parseSubscriptionResponse, type NaiSubscriptionResponse } from '../../shared/subscription'
import { t } from '../i18n'
import { ENDPOINTS } from './endpoints'
import { buildGenerateImagePayload, type BuildOptions } from './payload'
import { readImageStream } from './stream'

export { parseSubscriptionResponse }

/**
 * NAI HTTP 클라이언트. 메인 프로세스 전용 (CORS/CSP 무관).
 * 응답 zip 해제·파일 저장은 큐 쪽 책임 — 여기는 순수 API 호출만.
 */

/**
 * NAI가 non-OK 응답을 준 경우. status를 담아 큐가 재시도 여부를 판단하게 한다
 * (429/5xx = 전이성 → 재시도, 4xx = 영구 → 실패). status는 응답 헤더 도착 시점이라
 * 여기서 throw되면 생성이 서버에서 시작되지 않았음이 보장된다 (재시도해도 이중 과금 없음).
 */
export class NaiHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'NaiHttpError'
  }
}

/** Retry-After 헤더(초 또는 HTTP-date) → ms. 없으면 undefined */
function parseRetryAfterMs(res: Response): number | undefined {
  const h = res.headers.get('retry-after')
  if (!h) return undefined
  const secs = Number(h)
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000)
  const at = Date.parse(h)
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now())
}

/** non-OK 응답이면 본문 앞부분을 담은 NaiHttpError를 던진다 */
async function assertOk(res: Response, messageId: MessageId): Promise<void> {
  if (res.ok) return
  const text = await res.text().catch(() => '')
  throw new NaiHttpError(
    t(messageId, res.status, text.slice(0, 300)),
    res.status,
    parseRetryAfterMs(res)
  )
}

/** ZIP 응답에서 결과 이미지 하나를 꺼낸다. 어느 엔트리가 결과인지는 엔드포인트마다 다르다 */
async function readZipEntry(
  res: Response,
  pick: (names: string[]) => string | undefined,
  missingMessageId: MessageId
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await res.arrayBuffer())
  const entry = pick(Object.keys(zip.files))
  if (!entry) throw new Error(t(missingMessageId))
  return Buffer.from(await zip.file(entry)!.async('nodebuffer'))
}

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    'Content-Type': 'application/json',
    // 500 에러 리포트용 상관관계 ID (docs/nai-api-2026-07.md)
    'x-correlation-id': Math.random().toString(36).slice(2, 8)
  }
}

/** 토큰 확인을 기다리는 최대 시간 — 온보딩·계정 설정이 확인하는 동안 조작을 막으므로 끝이 있어야 한다 */
export const VERIFY_TOKEN_TIMEOUT_MS = 15_000

export async function verifyToken(
  token: string,
  timeoutMs = VERIFY_TOKEN_TIMEOUT_MS
): Promise<{ valid: boolean; subscription?: SubscriptionInfo; error?: string }> {
  try {
    // 신호는 본문을 읽는 동안에도 유효해서, 응답이 중간에 멈춰도 시간이 지나면 끝난다
    const res = await fetch(ENDPOINTS.subscription, {
      headers: headers(token),
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (res.status === 401) return { valid: false, error: t('ui.invalidApiToken') }
    if (!res.ok) return { valid: false, error: t('ui.apiErrorValue', res.status) }

    const data = (await res.json()) as NaiSubscriptionResponse
    return {
      valid: true,
      subscription: parseSubscriptionResponse(data)
    }
  } catch {
    // 시간 초과·통신 실패·잘못된 응답은 IPC 예외 대신 평범한 검증 실패로 돌려준다
    return { valid: false, error: t('ui.tokenValidationFailed') }
  }
}

/** 현재 Anlas 잔액(fixed + purchased)과 구독 tier. 실패 시 둘 다 null */
export async function fetchAnlasBalance(token: string): Promise<{
  anlas: number | null
  tier: SubscriptionInfo['tier'] | null
  usage?: OpusUsageStatus
  expired?: boolean
}> {
  try {
    const res = await fetch(ENDPOINTS.subscription, { headers: headers(token) })
    if (!res.ok) return { anlas: null, tier: null }
    const data = (await res.json()) as NaiSubscriptionResponse
    const parsed = parseSubscriptionResponse(data)
    return {
      anlas: parsed.anlasFixed + parsed.anlasPurchased,
      tier: parsed.tier,
      ...(parsed.usage ? { usage: parsed.usage } : {}),
      ...(parsed.expired ? { expired: true } : {})
    }
  } catch {
    return { anlas: null, tier: null }
  }
}

/**
 * 스트리밍 생성. 진행 이벤트를 중계하고 최종 PNG를 반환한다.
 * sentPayload는 재현성을 위해 히스토리에 그대로 저장된다.
 */
export async function generateImageStream(
  token: string,
  request: GenerationRequest,
  buildOpts: Omit<BuildOptions, 'stream'> = {},
  onProgress?: (stepIx: number, previewPng?: Buffer) => void,
  signal?: AbortSignal
): Promise<{ png: Buffer; sentPayload: string }> {
  const payload = buildGenerateImagePayload(request, { ...buildOpts, stream: 'msgpack' })
  const sentPayload = JSON.stringify(payload)
  const res = await fetch(ENDPOINTS.generateImageStream, {
    method: 'POST',
    headers: { ...headers(token), Accept: 'application/x-msgpack' },
    body: sentPayload,
    signal
  })
  await assertOk(res, 'ui.generationFailedValueValue')
  if (!res.body) throw new Error(t('ui.noStreamingResponse'))

  const png = await readImageStream(res.body as ReadableStream<Uint8Array>, { onProgress, signal })
  return { png, sentPayload }
}

/**
 * 디렉터 툴 (augment-image). bg-removal/lineart/sketch/colorize/emotion/declutter 등.
 * ZIP 응답에서 PNG를 추출한다 (생성과 동일). colorize/emotion만 prompt·defry를 보낸다.
 */
export async function augmentImage(
  token: string,
  opts: {
    method: string
    imageBase64: string
    width: number
    height: number
    prompt?: string
    defry?: number
  }
): Promise<Buffer> {
  const body: Record<string, unknown> = {
    req_type: opts.method,
    image: opts.imageBase64,
    width: opts.width,
    height: opts.height
  }
  if (opts.prompt !== undefined) body.prompt = opts.prompt
  if (opts.defry !== undefined) body.defry = opts.defry

  const res = await fetch(ENDPOINTS.augmentImage, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify(body)
  })
  await assertOk(res, 'ui.directorToolsFailedValueValue')
  // 마지막 엔트리가 결과
  return readZipEntry(res, (names) => names.at(-1), 'ui.noImageInDirectorToolsResponse')
}

export { UPSCALE_MODEL, UPSCALE_SCALE } from './upscale-request'
import { upscaleRequest } from './upscale-request'

/** V5 Curated 기반 2x 업스케일. 현재 생성 모델과 무관한 공통 전용 모델을 사용한다. */
export async function upscaleImage(token: string, imageBase64: string): Promise<Buffer> {
  const res = await fetch(ENDPOINTS.upscale, upscaleRequest(token, imageBase64))
  await assertOk(res, 'ui.upscaleFailedValueValue')
  return readZipEntry(
    res,
    (names) => names.find((name) => /^image.*\.png$/i.test(name)),
    'ui.noImageInUpscaleResponse'
  )
}

/**
 * 비스트리밍 생성 (zip 응답). i2i/인페인트에 사용 — NAIS2 검증.
 * 스트리밍의 최종 프레임은 서버 합성 전 raw라 인페인트 경계가 깨지므로,
 * 이쪽은 서버가 원본과 합성을 끝낸 최종 이미지를 zip으로 준다.
 */
export async function generateImageZip(
  token: string,
  request: GenerationRequest,
  buildOpts: Omit<BuildOptions, 'stream'> = {},
  signal?: AbortSignal
): Promise<{ png: Buffer; sentPayload: string }> {
  const payload = buildGenerateImagePayload(request, buildOpts)
  const sentPayload = JSON.stringify(payload)
  const res = await fetch(ENDPOINTS.generateImage, {
    method: 'POST',
    headers: headers(token),
    body: sentPayload,
    signal
  })
  await assertOk(res, 'ui.generationFailedValueValue')
  const png = await readZipEntry(res, (names) => names[0], 'ui.noImageInZipResponse')
  return { png, sentPayload }
}
