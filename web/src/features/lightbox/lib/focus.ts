const CAN = 'a[href], button:not([disabled]), video[controls], input, select, textarea, [tabindex]:not([tabindex="-1"])'

/** Tab ходит по кругу внутри просмотра: под ним — целая страница, и фокус, ушедший туда, просто пропал бы из виду. */
export function trapTab(e: KeyboardEvent, root: HTMLElement): void {
  const list = [...root.querySelectorAll<HTMLElement>(CAN)].filter((x) => x.checkVisibility({ visibilityProperty: true }))
  const first = list[0]
  const last = list[list.length - 1]
  if (!first || !last) { e.preventDefault(); root.focus(); return }
  const at = document.activeElement
  if (!root.contains(at)) { e.preventDefault(); first.focus(); return }
  if (e.shiftKey && (at === first || at === root)) { e.preventDefault(); last.focus() } else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus() }
}
