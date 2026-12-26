import { useMemo } from 'react'
import {
  effectiveGenerationStrength,
  isOpusUsageDepleted,
  type AnlasEstimateInput
} from '@shared/anlas'
import { inpaintingModelFor, modelCapabilities } from '@shared/nai-models'
import { snapNaiResolution } from '@shared/nai-resolution'
import { sentReferenceCount } from '@shared/precise-reference'
import { useGenerationStore } from '../stores/generation-store'
import { useCharRefsStore, useVibesStore } from '../stores/refs-store'

type GenerationEstimateInput = AnlasEstimateInput &
  Required<Pick<AnlasEstimateInput, 'charRefCount' | 'vibeCount'>>

/** 지금 설정으로 생성할 때의 Anlas 추정 입력 (고해상도·레퍼런스·미인코딩 바이브 등) */
export function useAnlasEstimateInput(): GenerationEstimateInput {
  const model = useGenerationStore((s) => s.request.model)
  const width = useGenerationStore((s) => s.request.width)
  const height = useGenerationStore((s) => s.request.height)
  const steps = useGenerationStore((s) => s.request.steps)
  const i2iStrength = useGenerationStore((s) => s.request.i2iStrength)
  const source = useGenerationStore((s) => s.source)
  const batchCount = useGenerationStore((s) => s.batchCount)
  const subscriptionTier = useGenerationStore((s) => s.subscriptionTier)
  const opusUsage = useGenerationStore((s) => s.opusUsage)
  const enabledVibes = useVibesStore((s) => s.items.filter((v) => v.enabled).length)
  const unencodedVibes = useVibesStore(
    (s) => s.items.filter((v) => v.enabled && !v.encodedModels?.includes(model)).length
  )
  const inpainting = Boolean(source?.maskBase64)
  const estimateModel = inpainting ? inpaintingModelFor(model) : model
  // 실제로 보낼 레퍼런스만 (Outfit 미지원 모델의 Outfit, V5 인페인트는 제외 — 각 5 Anlas)
  const charRefCount = useCharRefsStore((s) =>
    sentReferenceCount(
      s.items.filter((c) => c.enabled).map((c) => c.refType),
      estimateModel,
      inpainting
    )
  )

  return useMemo(() => {
    const size = source ? snapNaiResolution(source.width, source.height) : { width, height }
    const { vibes } = modelCapabilities(model)
    return {
      model: estimateModel,
      width: size.width,
      height: size.height,
      steps,
      strength: effectiveGenerationStrength(Boolean(source), inpainting, i2iStrength),
      charRefCount,
      isOpus: subscriptionTier === 'opus',
      // 메인 판정(isOpusUsageExhausted)과 같은 기준이어야 미리 알림이 실제 차단과 맞는다
      opusUsageExhausted: opusUsage ? isOpusUsageDepleted(opusUsage) : undefined,
      batchCount,
      vibeCount: vibes ? enabledVibes : 0,
      unencodedVibes: vibes ? unencodedVibes : 0
    }
  }, [
    model,
    estimateModel,
    width,
    height,
    steps,
    i2iStrength,
    source,
    inpainting,
    batchCount,
    subscriptionTier,
    opusUsage,
    charRefCount,
    enabledVibes,
    unencodedVibes
  ])
}
