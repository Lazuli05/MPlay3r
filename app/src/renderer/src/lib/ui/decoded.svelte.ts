// An image address that only changes once the new image has loaded, so a
// cross-fade never fades in a half-drawn or blank picture.

export function decoded(get: () => string | null): { readonly current: string | null } {
  let shown = $state<string | null>(get())
  $effect(() => {
    const src = get()
    if (!src) {
      shown = null
      return
    }
    let live = true
    const img = new Image()
    img.src = src
    // A broken image still switches, so the old cover doesn't linger.
    img.decode().catch(() => {}).then(() => {
      if (live) shown = src
    })
    return () => {
      live = false
    }
  })
  return {
    get current() {
      return shown
    }
  }
}
