import { useEffect, useState } from 'react'

/** Тихая заглушка вместо сломанной картинки: файл могли переместить или удалить с диска. */
export function MissingFile({ path, className = '' }: { path?: string | null; className?: string }) {
  return (
    <div role="img" aria-label="Файл не найден" className={`grid place-items-center gap-1 bg-raise p-3 text-center text-ink/75 ${className}`}>
      <span className="text-[12px] leading-snug">файл не найден — перемещён или удалён</span>
      {path && <span className="max-w-full break-all font-mono text-[10px] text-mute">{path}</span>}
    </div>
  )
}

interface Props { src: string; alt: string; path?: string | null; className?: string; loading?: 'lazy' | 'eager'; fit?: 'contain' | 'cover' }

/** Картинка, которая при ошибке загрузки показывает заглушку «файл не найден», а не значок сломанной картинки. */
export function SafeImg({ src, alt, path, className = '', loading, fit = 'contain' }: Props) {
  const [bad, setBad] = useState(false)
  useEffect(() => setBad(false), [src])
  if (bad) return <MissingFile path={path} className={className} />
  return <img src={src} alt={alt} loading={loading} draggable={false} onError={() => setBad(true)} className={`${fit === 'cover' ? 'object-cover' : 'object-contain'} ${className}`} />
}

/** То же для ролика: первый кадр как миниатюра. */
export function SafeVideo({ src, path, className = '', ...rest }: { src: string; path?: string | null; className?: string } & Omit<React.VideoHTMLAttributes<HTMLVideoElement>, 'src'>) {
  const [bad, setBad] = useState(false)
  useEffect(() => setBad(false), [src])
  if (bad) return <MissingFile path={path} className={className} />
  return <video src={src} onError={() => setBad(true)} className={className} {...rest} />
}
