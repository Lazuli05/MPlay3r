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
