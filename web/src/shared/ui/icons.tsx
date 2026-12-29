import type { ReactNode } from 'react'

// Значки — свои, линией в 1.5: пакет значков ради десятка картинок не нужен.
function Svg({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      {children}
    </svg>
  )
}
type P = { size?: number }
export const IconQueue = (p: P) => <Svg {...p}><path d="M4 6h16M4 12h16M4 18h10" /></Svg>
export const IconPlus = (p: P) => <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>
export const IconCompare = (p: P) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16M8 10l-2 2 2 2M16 10l2 2-2 2" /></Svg>
export const IconPipeline = (p: P) => <Svg {...p}><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="12" r="2.5" /><circle cx="6" cy="18" r="2.5" /><path d="M8.5 6H12a3 3 0 0 1 3 3v.5M8.5 18H12a3 3 0 0 0 3-3v-.5" /></Svg>
export const IconJournal = (p: P) => <Svg {...p}><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4zM8 8h7M8 12h7" /></Svg>
export const IconMap = (p: P) => <Svg {...p}><rect x="4" y="6" width="16" height="12" rx="2" /><path d="M8 18v2M16 18v2M8 10h8M8 14h4" /></Svg>
export const IconMenu = (p: P) => <Svg {...p}><path d="M4 7h16M4 12h16M4 17h16" /></Svg>
export const IconClose = (p: P) => <Svg {...p}><path d="M6 6l12 12M18 6L6 18" /></Svg>
export const IconChevronsLeft = (p: P) => <Svg {...p}><path d="M11 17l-5-5 5-5M18 17l-5-5 5-5" /></Svg>
export const IconChevronsRight = (p: P) => <Svg {...p}><path d="M13 7l5 5-5 5M6 7l5 5-5 5" /></Svg>
export const IconExternal = (p: P) => <Svg {...p}><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></Svg>
export const IconStar = ({ filled, ...p }: P & { filled?: boolean }) => (
  <svg width={p.size ?? 16} height={p.size ?? 16} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
    <path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8L12 3.5z" />
  </svg>
)
export const IconPlay = (p: P) => <Svg {...p}><path d="M7 5l12 7-12 7V5z" fill="currentColor" /></Svg>
export const IconPause = (p: P) => <Svg {...p}><path d="M8 5v14M16 5v14" strokeWidth="3" /></Svg>
export const IconStepBack = (p: P) => <Svg {...p}><path d="M6 5v14M18 6l-8 6 8 6V6z" /></Svg>
export const IconStepFwd = (p: P) => <Svg {...p}><path d="M18 5v14M6 6l8 6-8 6V6z" /></Svg>
export const IconLoop = (p: P) => <Svg {...p}><path d="M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4" /></Svg>
export const IconSound = (p: P) => <Svg {...p}><path d="M4 9v6h4l5 4V5L8 9H4zM16.5 8.5a5 5 0 0 1 0 7" /></Svg>
export const IconMute = (p: P) => <Svg {...p}><path d="M4 9v6h4l5 4V5L8 9H4zM17 9l4 6M21 9l-4 6" /></Svg>
export const IconUpload = (p: P) => <Svg {...p}><path d="M12 16V5M7 10l5-5 5 5M5 19h14" /></Svg>
export const IconStop = (p: P) => <Svg {...p}><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" /></Svg>
export const IconMore = (p: P) => <Svg {...p}><circle cx="5" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="19" cy="12" r="1.2" fill="currentColor" /></Svg>
export const IconDownload = (p: P) => <Svg {...p}><path d="M12 4v11M7 11l5 5 5-5M5 20h14" /></Svg>
export const IconFolder = (p: P) => <Svg {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" /></Svg>
export const IconFolderPlus = (p: P) => <Svg {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zM12 10v5M9.5 12.5h5" /></Svg>
export const IconMonitor = (p: P) => <Svg {...p}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></Svg>
export const IconCheck = (p: P) => <Svg {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></Svg>
export const IconSearch = (p: P) => <Svg {...p}><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></Svg>
export const IconChevronDown = (p: P) => <Svg {...p}><path d="M7 10l5 5 5-5" /></Svg>
export const IconChevronLeft = (p: P) => <Svg {...p}><path d="M14 7l-5 5 5 5" /></Svg>
export const IconChevronRight = (p: P) => <Svg {...p}><path d="M10 7l5 5-5 5" /></Svg>
export const IconPin = (p: P) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></Svg>
// Задачи (docs/ui.md, «Верхнее меню»): по значку на дело, чтобы список читался и без картинок.
export const IconUpscale = (p: P) => <Svg {...p}><rect x="4" y="12" width="8" height="8" rx="1.5" /><path d="M8 4h10a2 2 0 0 1 2 2v10M13 11l5-5M14 6h4v4" /></Svg>
export const IconVideoUp = (p: P) => <Svg {...p}><rect x="3" y="6" width="12" height="12" rx="2" /><path d="M15 10.5l6-3.5v10l-6-3.5M9 15v-5M6.8 12L9 9.8l2.2 2.2" /></Svg>
export const IconBrush = (p: P) => <Svg {...p}><path d="M20 4c-5 1.5-9 5-11 9l2 2c4-2 7.500-6 9-11zM9 13c-2.500 0-4 1.500-4 4 0 1.500-1 2.500-2 3 4 .5 8-.5 8-5" /></Svg>
export const IconFace = (p: P) => <Svg {...p}><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M9 9.500v1M15 9.500v1M9 14.500c1.700 1.700 4.300 1.700 6 0" /></Svg>
export const IconBox = (p: P) => <Svg {...p}><path d="M12 3l8 4.500v9L12 21l-8-4.500v-9L12 3zM4 7.500l8 4.500 8-4.500M12 12v9" /></Svg>
export const IconBanner = (p: P) => <Svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 9.500h6M7 12.500h4M15 15.500l2-3 2 3" /></Svg>
export const IconFilm = (p: P) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M8 4v16M16 4v16M3 9h5M3 15h5M16 9h5M16 15h5" /></Svg>
export const IconSpark = (p: P) => <Svg {...p}><path d="M12 4l1.800 5.200L19 11l-5.200 1.800L12 18l-1.800-5.200L5 11l5.200-1.800L12 4z" /></Svg>
export const IconModel = (p: P) => <Svg {...p}><path d="M12 3l8 4.500-8 4.500-8-4.500L12 3zM4 12l8 4.500 8-4.500M4 16.500L12 21l8-4.500" /></Svg>
export const IconImage = (p: P) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.500" cy="9.500" r="1.500" /><path d="M4 18l5.500-5.500 3.500 3.500 2.500-2.500L20 18" /></Svg>
export const IconGrid = (p: P) => <Svg {...p}><rect x="4" y="4" width="7" height="7" rx="1.500" /><rect x="13" y="4" width="7" height="7" rx="1.500" /><rect x="4" y="13" width="7" height="7" rx="1.500" /><rect x="13" y="13" width="7" height="7" rx="1.500" /></Svg>
export const IconSliders = (p: P) => <Svg {...p}><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></Svg>
export const IconRepeat = (p: P) => <Svg {...p}><path d="M4 12a8 8 0 0 1 13.700-5.600L20 8.500M20 4v4.500h-4.500M20 12a8 8 0 0 1-13.700 5.600L4 15.500M4 20v-4.500h4.500" /></Svg>
export const IconMinus = (p: P) => <Svg {...p}><path d="M5 12h14" /></Svg>
export const IconChevronUp = (p: P) => <Svg {...p}><path d="M7 14l5-5 5 5" /></Svg>
