<script lang="ts">
  import Cover from '../lib/browse/Cover.svelte'
  import type { Entry, Layer, Point } from '@shared/dj/map'
  import { displayTag } from '@shared/dj/genres'

  let { data, layer, labels, selected, current, name, summary, select, hover }: {
    data: Record<Layer, Entry[]>; layer: Layer; labels: boolean
    selected: Entry | null; current: Entry | null
    name: (entry: Entry) => string; summary: (entry: Entry) => string
    select: (entry: Entry | null) => void; hover: (entry: Entry | null) => void
  } = $props()
  type Mark = Point & { entry: Entry; radius: number }
  type Box = Point & { w: number; h: number; mark: Mark; text: string }
  let canvas: HTMLCanvasElement
  let width = $state(0), height = $state(0)
  let scale = $state(1), dx = $state(0), dy = $state(0)
  let drag: { x: number; y: number; dx: number; dy: number } | null = null
  let marks: Mark[] = [], boxes: Box[] = []
  let handle = 0
  let active = $derived(current ?? selected)
  let tooltip = $derived(current?.point ? screen(current.point) : null)
  let captions = $state.raw<Box[]>([])
  const coverIds = new WeakMap<Entry, string[]>()
  function artwork(entry: Entry) {
    if (!coverIds.has(entry)) coverIds.set(entry,[entry.id])
    return coverIds.get(entry)!
  }
  let covers = $state.raw<(Mark & { dim: boolean })[]>([])
  // Reuse each label's offset from its own map point through pans and zooms.
  const anchors = { Genres: new WeakMap<Entry, Point>(), Albums: new WeakMap<Entry, Point>(), Songs: new WeakMap<Entry, Point>() }
  let coverSize = $derived(Math.min(144, Math.max(18, Math.min(36,
    Math.sqrt(width * height / Math.max(1,data.Albums.length)) * .62)) * scale ** .68))


  function screen(p: Point): Point {
    return { x: width / 2 + (p.x - .5) * (width - 80) * scale + dx,
             y: height / 2 + (p.y - .5) * (Math.max(20,height - 140)) * scale + dy }
  }
  export function reset() { scale = 1; dx = dy = 0 }
  export function reveal(point: Point) {
    const { x, y } = screen(point)
    if (x < 25 || x > width - 25 || y < 25 || y > height - 25) {
      dx += width / 2 - x
      dy += height / 2 - y
    }
  }
  function zoom(factor: number, x = width/2, y = height/2) {
    const next = Math.max(1, Math.min(24, scale * factor))
    if (next === 1) return reset()
    dx = x - width/2 + (dx - x + width/2) * next / scale
    dy = y - height/2 + (dy - y + height/2) * next / scale
    scale = next
  }
  function radius(e: Entry) {
    if (e.layer === 'Songs') return Math.min(4, 2 + scale * .25)
    if (e.layer === 'Albums') return coverSize / 2
    return 3
  }
  function draw() {
    if (!canvas || !width || !height) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const ratio = window.devicePixelRatio || 1
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio)
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio)
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, width, height)
    boxes = []
    marks = []
    const focus = layer === 'Albums' && current?.layer === 'Albums' ? selected : active
    const member = new Set(focus?.tracks.map(t => t.path))
    const selectedMembers = new Set(selected?.tracks.map(t => t.path))
    function related(e: Entry) {
      return !focus || e === focus || e.tracks.some(t => member.has(t.path))
    }
    function mark(e: Entry): Mark | null {
      if (!e.point) return null
      const {x,y} = screen(e.point)
      const pad = e.layer === 'Genres' ? 240 : radius(e) + 6
      if (x < -pad || y < -pad || x > width+pad || y > height+pad) return null
      return { x,y,entry:e,radius:radius(e) }
    }
    function circle(m: Mark, r: number, fill: string, opacity: number, outline = '') {
      ctx!.beginPath()
      ctx!.arc(m.x,m.y,r,0,Math.PI*2)
      ctx!.globalAlpha = opacity
      ctx!.fillStyle = fill
      ctx!.fill()
      if (outline) {
        ctx!.strokeStyle = outline
        ctx!.lineWidth = 1.2
        ctx!.stroke()
      }
      ctx!.globalAlpha = 1
    }
    const style = getComputedStyle(canvas)
    const ink = style.getPropertyValue('--ink').trim()
    const accent = style.color
    const primary: Mark[] = []
    for (const e of data[layer]) {
      const m = mark(e)
      if (m) primary.push(m)
    }
    const tags: Mark[] = []
    if (labels) {
      for (const e of data.Genres) {
        const m = mark(e)
        if (m && (!selected || e.tracks.some(t => selectedMembers.has(t.path)))) tags.push(m)
      }
    }
    if (layer === 'Albums') {
      // Paint the most prominent records last. Hit testing uses this same order.
      primary.reverse()
      const tiles = primary.map(m => ({ ...m, dim: !related(m.entry) }))
      const rank = (m: typeof tiles[number]) => m.entry === selected ? 2 : m.dim ? 0 : 1
      tiles.sort((a,b) => rank(a) - rank(b))
      covers = tiles
      marks = tiles
    } else covers = []
    if (layer !== 'Albums') for (const m of primary) {
      const hit = related(m.entry)
      circle(m,m.radius,hit && focus ? accent : ink, hit ? (focus ? 1 : .68) : .1)
      marks.push(m)
    }
    const maxLabels = Math.min(32, Math.max(4, Math.floor(width * height / 34000)))
    const font = style.fontFamily
    function label(m: Mark, force = false) {
      if (!force && boxes.length >= maxLabels) return
      const genre = m.entry.layer === 'Genres'
      const color = genre ? accent : ink
      const c = ctx!
      c.font = (genre ? '650 12px' : '500 11px') + ' ' + font
      let text = name(m.entry)
      if (text.length > 24) text = text.slice(0,23) + '…'
      const w = Math.ceil(c.measureText(text).width) + 22, h = genre ? 27 : 22
      const gap = m.radius + 5
      const saved = anchors[layer].get(m.entry)
      const options = saved ? [[saved.x,saved.y]] : [gap, gap+19, gap+44].flatMap(d =>
        [[d,-h/2],[-w-d,-h/2],[-w/2,-h-d],[-w/2,d],[d,d],[-w-d,-h-d],[-w-d,d],[d,-h-d]])
      for (const [ox,oy] of options) {
        const x=m.x+ox, y=m.y+oy
        if (x+w < 0 || y+h < 0 || x > width || y > height) continue
        if (!saved && !force && (x < 0 || y < 0 || x+w > width || y+h > height)) continue
        if (boxes.some(b => x < b.x+b.w+5 && x+w+5 > b.x && y < b.y+b.h+4 && y+h+4 > b.y)) continue
        if (!saved) anchors[layer].set(m.entry,{x:ox,y:oy})
        boxes.push({ x,y,w,h,mark:m,text })
        c.strokeStyle = color
        c.globalAlpha = .62
        c.beginPath()
        c.moveTo(m.x,m.y)
        c.lineTo(Math.max(x,Math.min(m.x,x+w)),Math.max(y,Math.min(m.y,y+h)))
        c.stroke()
        c.globalAlpha = 1
        if (genre) circle(m,3,accent,1)
        return
      }
    }
    const highlight = selected && mark(selected)
    if (highlight && highlight.entry.layer !== 'Albums') {
      circle(highlight,highlight.radius+4,'#ffffff22',1,'#ffffff')
      label(highlight,true)
    }
    // Keep label hit targets stable during hover.
    const visible = primary.filter(m => m.entry !== selected &&
      (!selected || m.entry.tracks.some(t => selectedMembers.has(t.path))))
    // Give tags priority over track names. Album artwork stays unobstructed
    // by title labels, with full names in the tooltip and details panel.
    for (const m of tags) {
      if (boxes.length >= maxLabels) break
      if (m.entry !== selected) label(m)
    }
    if (layer === 'Songs' && (!labels || scale >= 2)) {
      const cells = new Set<string>()
      for (const m of visible) {
        if (boxes.length >= maxLabels) break
        const cell = Math.floor((m.x-dx)/105) + ',' + Math.floor((m.y-dy)/76)
        if (cells.has(cell)) continue
        cells.add(cell)
        label(m)
      }
    }
    captions = boxes
    const hovered = current && mark(current)
    if (hovered && hovered.entry.layer !== 'Albums') circle(hovered,hovered.radius+4,'#ffffff33',1,'#ffffff')
  }

  $effect(() => {
    // Read reactive inputs here so the canvas redraws once per animation frame.
    void [width,height,dx,dy,scale,layer,labels,data,active,selected,current,name,summary]
    cancelAnimationFrame(handle)
    handle = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(handle)
  })
  function pick(x: number, y: number) {
    const box = boxes.find(b => x >= b.x && x <= b.x+b.w && y >= b.y && y <= b.y+b.h)
    if (box) return box.mark.entry
    if (layer === 'Albums') {
      for (let i=marks.length-1; i>=0; i--) {
        const m = marks[i]
        if (Math.abs(m.x-x) <= m.radius && Math.abs(m.y-y) <= m.radius) return m.entry
      }
      return null
    }
    let nearest: Entry | null = null, d = Infinity
    for (const m of marks) {
      const distance = Math.hypot(m.x-x,m.y-y)
      if (distance <= Math.max(7,m.radius) && distance < d) { nearest = m.entry; d = distance }
    }
    return nearest
  }
  function move(e: PointerEvent) {
    if (drag) {
      dx = drag.dx + e.clientX - drag.x
      dy = drag.dy + e.clientY - drag.y
    } else hover(pick(e.offsetX,e.offsetY))
  }
  function down(e: PointerEvent) {
    if (e.button !== 0) return
    hover(null)
    canvas.setPointerCapture(e.pointerId)
    drag = { x:e.clientX, y:e.clientY, dx, dy }
  }
  function up(e: PointerEvent) {
    if (drag && Math.hypot(e.clientX-drag.x,e.clientY-drag.y) < 5) select(pick(e.offsetX,e.offsetY))
    drag = null
    hover(null)
  }
</script>

<div class="plot" bind:clientWidth={width} bind:clientHeight={height}>
  {#each covers as tile (tile.entry.id)}
    <div class="tile" class:dim={tile.dim} class:focus={tile.entry === selected || tile.entry === current}
      style:width={tile.radius*2+'px'}
      style:transform={'translate('+(tile.x-tile.radius)+'px,'+(tile.y-tile.radius)+'px)'}>
      <Cover ids={artwork(tile.entry)} size={160}/>
    </div>
  {/each}
  <canvas bind:this={canvas} aria-label={layer + ' by acoustic similarity. Select a point for details.'}
    onpointermove={move} onpointerdown={down} onpointerup={up} onpointercancel={() => drag = null}
    onpointerleave={() => hover(null)}
    onwheel={e => { e.preventDefault(); hover(null); zoom(Math.exp(-e.deltaY * .0015),e.offsetX,e.offsetY) }}>
  </canvas>
  {#each captions as b (b.mark.entry)}
    <div class="caption" style:transform={'translate('+b.x+'px,'+b.y+'px)'} style:width={b.w+'px'}>
      <span class="pill" class:on={selected === b.mark.entry} class:song={b.mark.entry.layer === 'Songs'}>{b.text}</span>
    </div>
  {/each}
  <div class="zoom">
    <button class="pill" aria-label="Zoom out" disabled={scale === 1} onclick={() => zoom(.7)}>−</button>
    <button class="pill" aria-label="Reset map" onclick={reset}>{Math.round(scale * 100)}%</button>
    <button class="pill" aria-label="Zoom in" onclick={() => zoom(1.45)}>+</button>
  </div>
  {#if current && tooltip && tooltip.x >= 0 && tooltip.x <= width && tooltip.y >= 0 && tooltip.y <= height}
    <div class="tooltip surface" style:left={Math.max(5,Math.min(width-245,tooltip.x+14)) + 'px'} style:top={Math.max(4,tooltip.y > 105 ? tooltip.y-100 : tooltip.y+15) + 'px'}>
      <strong>{name(current)}</strong><span>{summary(current)}</span>
      {#if current.layer !== 'Genres'}
        <small>{[...new Set(current.tracks.flatMap(t => t.tags))].slice(0,4).map(displayTag).join(' · ')}</small>
      {/if}
    </div>
  {/if}
</div>
<style>
  .plot { position:absolute; inset:0; overflow:hidden; color:var(--ink) }
  .tile { position:absolute; top:0; left:0; pointer-events:none; aspect-ratio:1; border-radius:12%; overflow:hidden; background:rgb(var(--album-base)); color:var(--ink-2); box-shadow:0 0 0 1px #ffffff33,0 2px 5px #0006 }
  .tile.dim { opacity:.2 }
  .tile.focus { outline:2px solid var(--accent); outline-offset:2px }
  canvas { position:absolute; inset:0; width:100%; height:100%; cursor:grab; touch-action:none; color:var(--accent) }
  canvas:active { cursor:grabbing }
  .caption { position:absolute; pointer-events:none; top:0; left:0 }
  .caption .pill { display:block; text-align:center; overflow:hidden; text-overflow:ellipsis; font-size:12px; line-height:17px; padding:4px 8px; text-shadow:0 1px 3px #0008 }
  .caption .on { text-shadow:none }
  .caption .song { font-size:11px; line-height:15px; font-weight:500; padding-block:3px }
  .zoom { position:absolute; bottom:0; right:0; display:flex; align-items:center; gap:6px }
  .zoom .pill { padding:0 12px; height:34px; justify-content:center; min-width:34px; font-size:18px }
  .zoom button:nth-child(2) { font-size:13px; font-variant-numeric:tabular-nums }
  .plot .tooltip { pointer-events:none; position:absolute; width:min(238px,95%); display:grid; gap:4px; border-radius:16px; padding:12px; font-size:13px }
  .tooltip > * { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  .tooltip span,small { color:var(--ink-2) }
</style>
