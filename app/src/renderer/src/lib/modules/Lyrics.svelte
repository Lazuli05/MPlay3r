<script lang="ts">
  import { fade } from 'svelte/transition'
  import { player } from '../state/player.svelte'

  let scroller = $state<HTMLDivElement>()
  let userScrolledAt = 0
  let atTop = $state(true)

  const synced = $derived(player.meta?.syncedLyrics ?? null)
  const plain = $derived(player.meta?.plainLyrics ?? null)

  const current = $derived.by(() => {
    if (!synced) return -1
    const t = player.status.positionSecs + 0.15
    let lo = 0, hi = synced.length - 1, found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (synced[mid].time <= t) { found = mid; lo = mid + 1 } else hi = mid - 1
    }
    return found
  })

  let snapNext = true

  function center(i: number, instant: boolean): boolean {
    if (!scroller) return false
    const line = scroller.querySelector<HTMLElement>(`[data-i="${i}"]`)
    if (!line || scroller.clientHeight === 0) return false
    const box = scroller.getBoundingClientRect()
    const r = line.getBoundingClientRect()
    const top = scroller.scrollTop + (r.top - box.top) + r.height / 2 - scroller.clientHeight / 2
    const far = Math.abs(top - scroller.scrollTop) > scroller.clientHeight
    scroller.scrollTo({ top, behavior: instant || far || document.hidden ? 'instant' : 'smooth' })
    return true
  }

  $effect(() => {
    const i = current
    if (!scroller || i < 0 || performance.now() - userScrolledAt < 3000) return
    if (center(i, snapNext)) snapNext = false
  })

  function snap(): void {
    if (document.hidden) {
      snapNext = true
      return
    }
    userScrolledAt = 0
    if (current >= 0 ? center(current, true) : false) snapNext = false
    else snapNext = true
  }

  $effect(() => {
    const el = scroller
    if (!el) return
    const io = new IntersectionObserver((e) => {
      if (e[e.length - 1].isIntersecting) snap()
      else snapNext = true
    })
    io.observe(el)
    document.addEventListener('visibilitychange', snap)
    window.addEventListener('focus', snap)
    return () => {
      io.disconnect()
      document.removeEventListener('visibilitychange', snap)
      window.removeEventListener('focus', snap)
    }
  })

  $effect(() => {
    void player.meta?.path
    scroller?.scrollTo({ top: 0 })
  })

  $effect(() => {
    const el = scroller
    if (!el) return
    const touched = (): void => void (userScrolledAt = performance.now())
    el.addEventListener('touchmove', touched, { passive: true })
    return () => el.removeEventListener('touchmove', touched)
  })
</script>

<div
  class="m-lyrics"
  class:synced={!!synced}
  bind:this={scroller}
  class:at-top={atTop}
  onscroll={(e) => (atTop = e.currentTarget.scrollTop < 4)}
  onwheel={() => (userScrolledAt = performance.now())}
>
  {#key player.meta?.path}
  <div class="lyrics-body" in:fade={{ duration: 200, delay: 130 }} out:fade={{ duration: 130 }}>
  {#if synced}
    {#each synced as line, i (i)}
      <button
        class="lyrics-line"
        class:current={i === current}
        class:past={i < current}
        class:gap={line.text === ''}
        data-i={i}
        onclick={() => player.seek(line.time)}
      >{line.text || '♪'}</button>
    {/each}
    <div class="lyrics-pad"></div>
  {:else if plain}
    <p class="lyrics-plain">{plain}</p>
  {:else}
    <div class="lyrics-none">{player.hasTrack ? 'No lyrics for this song' : ''}</div>
  {/if}
  </div>
  {/key}
</div>

<style>
  .m-lyrics {
    height: 100%;
    container-type: size;
    padding-inline: 28px;
    margin-inline: -28px;
    overflow-y: auto;
    overflow-x: hidden;
    scrollbar-width: none;
    mask-image: linear-gradient(to bottom, transparent 0, #000 12%, #000 88%, transparent 100%);
  }
  .m-lyrics.at-top {
    mask-image: linear-gradient(to bottom, #000 88%, transparent 100%);
  }
  .m-lyrics::-webkit-scrollbar { display: none; }
  .lyrics-pad { height: 50cqh; }
  .lyrics-line {
    display: block;
    width: 100%;
    text-align: left;
    background: none;
    border: none;
    padding: 0.28em 5% 0.28em 0;
    cursor: pointer;
    font: inherit;
    color: inherit;
    transition: opacity 0.35s ease, transform 0.35s ease, color 0.35s ease, filter 0.35s ease;
    transform-origin: left center;
  }
  .lyrics-plain {
    white-space: pre-wrap;
    margin: 0;
    padding: 12% 0;
  }
  .lyrics-none {
    height: 100cqh;
    display: grid;
    place-items: center;
  }
</style>
