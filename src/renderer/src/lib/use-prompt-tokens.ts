import { useEffect, useState } from 'react'

export interface PromptTokens {
  positive: number | null
  negative: number | null
}

const NONE: PromptTokens = { positive: null, negative: null }

function sum(counts: number[]): number | null {
  return counts.length === 0 ? null : counts.reduce((a, b) => a + b, 0)
}

/**
 * 프롬프트 묶음의 토큰 합계. 입력이 멈춘 뒤에 세고, 빈 프롬프트는 빼며,
 * 셀 것이 없거나 실패하면 null이다. 캡션별로 센 결과를 그대로 더한다 (T5만 각 캡션에 EOS 포함).
 */
export function usePromptTokens(
  model: string,
  positiveTexts: string[],
  negativeTexts: string[] = []
): PromptTokens {
  const [tokens, setTokens] = useState<PromptTokens>(NONE)
  // 배열은 렌더마다 새로 만들어지므로 내용으로 비교한다
  const key = JSON.stringify([positiveTexts, negativeTexts])

  useEffect(() => {
    const [positive, negative] = (JSON.parse(key) as [string[], string[]]).map((texts) =>
      texts.filter((text) => text.trim())
    )
    const texts = [...positive, ...negative]
    if (texts.length === 0) {
      const timer = setTimeout(() => setTokens(NONE))
      return () => clearTimeout(timer)
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.nais
        .invoke('tokens:count', { texts, model })
        .then(({ counts }) => {
          if (cancelled) return
          setTokens({
            positive: sum(counts.slice(0, positive.length)),
            negative: sum(counts.slice(positive.length))
          })
        })
        .catch(() => {
          if (!cancelled) setTokens(NONE)
        })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [model, key])

  return tokens
}
