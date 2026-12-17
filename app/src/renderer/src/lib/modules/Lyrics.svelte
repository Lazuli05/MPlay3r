<script lang="ts">
  import { fade } from 'svelte/transition'
  import { player } from '../state/player.svelte'

  let scroller = $state<HTMLDivElement>()
  let userScrolledAt = 0
  /** At the very top the first line shows in full, with no fade above it. */
  let atTop = $state(true)

  const synced = $derived(player.meta?.syncedLyrics ?? null)
  const plain = $derived(player.meta?.plainLyrics ?? null)

  /** Index of the line being sung, -1 before the first. */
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

  /** The next follow jumps straight to the line instead of gliding there. */
  let snapNext = true

  /** Puts line `i` in the middle. Returns false when it couldn't be measured
   *  (the lyrics are hidden), so a later call has to try again. */
  function center(i: number, instant: boolean): boolean {
    if (!scroller) return false
    const line = scroller.querySelector<HTMLElement>(`[data-i="${i}"]`)
    if (!line || scroller.clientHeight === 0) return false
    // Measured against the scroller itself (offsetTop counts from whichever
    // ancestor is positioned, which is not always the scroller).
    const box = scroller.getBoundingClientRect()
    const r = line.getBoundingClientRect()
    const top = scroller.scrollTop + (r.top - box.top) + r.height / 2 - scroller.clientHeight / 2
    // A long way off (a seek, or a smooth scroll that stalled while hidden):
    // gliding through every line in between looks like a glitch, so jump.
    const far = Math.abs(top - scroller.scrollTop) > scroller.clientHeight
    scroller.scrollTo({ top, behavior: instant || far || document.hidden ? 'instant' : 'smooth' })
    return true
  }

  // Keep the current line in the middle, unless the user just scrolled.
  $effect(() => {
    const i = current
    if (!scroller || i < 0 || performance.now() - userScrolledAt < 3000) return
    if (center(i, snapNext)) snapNext = false
  })

  /** Back from being minimised, covered or on another page: jump to the line
   *  being sung at once, forgetting any scroll from before it went away. */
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

  // A new song starts at the top.
  $effect(() => {
    void player.meta?.path
    scroller?.scrollTo({ top: 0 })
  })

  // A finger scrolling the lyrics pauses the follow, as the wheel does.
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
  <!-- A new song's lyrics fade in quickly after the old ones fade out. -->
  {#key player.meta?.path}
  <div class="lyrics-body" in:fade={{ duration: 200, delay: 130 }} out:fade={{ duration: 130 }}>
  {#if synced}
    <!-- No space above: the lyrics start at the top and only scroll once the
         current line reaches the middle. -->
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
  /* Room either side for the glow of the current line, and a little on the
     right of every line so the enlarged current line still fits. */
  .m-lyrics {
    height: 100%;
    /* Sizes below are measured against this box (the lyrics sit in a wrapper). */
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
  /* Half the box below, so the last lines can still reach the middle. */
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
