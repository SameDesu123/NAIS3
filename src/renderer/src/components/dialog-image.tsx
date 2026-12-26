import { ImageOff } from 'lucide-react'
import { cn } from '../lib/utils'

/** 다이얼로그 왼쪽의 대상 이미지. 이미지가 없으면 빈자리 아이콘 (className: 이미지 최대 높이) */
export function DialogImage({
  src,
  className
}: {
  src: string | null
  className: string
}): React.JSX.Element {
  return (
    <div className="flex items-center justify-center overflow-hidden rounded-lg border border-line bg-surface-2/40">
      {src ? (
        <img src={src} className={cn('w-full object-contain', className)} alt="" />
      ) : (
        <div className="flex h-40 items-center justify-center text-faint">
          <ImageOff size={28} strokeWidth={1.3} />
        </div>
      )}
    </div>
  )
}
