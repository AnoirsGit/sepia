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
export const IconChevronRight = (p: P) => <Svg {...p}><path d="M10 7l5 5-5 5" /></Svg>
export const IconPin = (p: P) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></Svg>
