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

/**
 * Like decoded(), but the address shown is a tiny copy of the image (longest
 * side getSize() px). For heavily blurred art, where the full picture would only
 * cost GPU memory.
 */
export function shrunk(get: () => string | null, getSize: () => number): { readonly current: string | null } {
  let shown = $state<string | null>(null)
  $effect(() => {
    const src = get()
    const size = getSize()
    if (!src) {
      shown = null
      return
    }
    let live = true
    const img = new Image()
    img.src = src
    img
      .decode()
      .then(() => {
        const k = size / Math.max(img.naturalWidth, img.naturalHeight, 1)
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.naturalWidth * Math.min(1, k)))
        canvas.height = Math.max(1, Math.round(img.naturalHeight * Math.min(1, k)))
        const ctx = canvas.getContext('2d')
        if (!ctx) return src
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        return canvas.toDataURL('image/png')
      })
      .catch(() => src)
      .then((url) => {
        if (live) shown = url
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
