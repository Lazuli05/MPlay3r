import { fade, type TransitionConfig } from 'svelte/transition'

export function leave(node: Element, { duration, covered }: { duration: number; covered: boolean }): TransitionConfig {
  return covered ? { duration, css: () => '' } : fade(node, { duration })
}
