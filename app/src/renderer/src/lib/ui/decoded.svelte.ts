function loaded(initial: string | null, load: () => Promise<string> | null): { readonly current: string | null } {
  let shown = $state(initial)
  $effect(() => {
    const pending = load()
    if (!pending) {
      shown = null
      return
    }
    let live = true
    void pending.then((url) => {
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

function image(src: string): HTMLImageElement {
  const img = new Image()
  img.src = src
  return img
}

export function decoded(get: () => string | null): { readonly current: string | null } {
  return loaded(get(), () => {
    const src = get()
    return src ? image(src).decode().catch(() => {}).then(() => src) : null
  })
}

export function shrunk(get: () => string | null, getSize: () => number): { readonly current: string | null } {
  return loaded(null, () => {
    const src = get()
    const size = getSize()
    if (!src) return null
    const img = image(src)
    return img
      .decode()
      .then(() => {
        const k = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight, 1))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.naturalWidth * k))
        canvas.height = Math.max(1, Math.round(img.naturalHeight * k))
        const ctx = canvas.getContext('2d')
        if (!ctx) return src
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        return canvas.toDataURL('image/png')
      })
      .catch(() => src)
  })
}
