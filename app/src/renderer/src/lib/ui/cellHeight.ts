export function cellHeight(wall: HTMLElement): { destroy(): void } {
  const measure = (): void => {
    const height = wall.querySelector('.wall-cell > .card')?.getBoundingClientRect().height
    if (height) wall.style.setProperty('--cell-h', `${height}px`)
  }
  const observer = new ResizeObserver(measure)
  observer.observe(wall)
  measure()
  return { destroy: () => observer.disconnect() }
}
