<script lang="ts">
  import { onMount } from 'svelte'
  import { player } from './lib/state/player.svelte'
  import { settings } from './lib/state/settings.svelte'
  import { theme } from './lib/themes/theme.svelte'
  import Backdrop from './lib/shell/Backdrop.svelte'
  import Sidebar from './lib/shell/Sidebar.svelte'
  import OptionsDock from './lib/shell/OptionsDock.svelte'
  import NowPlaying from './views/NowPlaying.svelte'
  import Browser from './views/Browser.svelte'
  import Menu from './lib/browse/Menu.svelte'
  import { library } from './lib/state/library.svelte'
  import { browse } from './lib/state/browse.svelte'
  import { dj } from './lib/state/dj.svelte'
  import Settings from './views/Settings.svelte'
  import { installMarquee } from './lib/ui/marquee'

  onMount(() => {
    player.start()
    library.start()
    dj.start()
    // Clipped text scrolls while hovered.
    return installMarquee()
  })

  // The sidebar's Albums and Playlists both open the browser on that tab.
  $effect(() => {
    const v = settings.view
    if (v === 'albums' || v === 'playlists') browse.show(v)
    // The listened order holds still while these pages are open.
    browse.live = v !== 'albums' && v !== 'playlists'
  })

  // Theme id, fonts and album colours go on <html> so every stylesheet sees them.
  $effect(() => {
    const root = document.documentElement
    root.dataset.theme = theme.def.id
    root.style.setProperty('--font-display', theme.def.fonts.display)
    root.style.setProperty('--font-body', theme.def.fonts.body)
  })
  $effect(() => {
    const root = document.documentElement
    // With album colours off, a calm fixed blue stands in for the cover's.
    // A chosen background colour replaces the album's colours altogether.
    const fixed = hexRgb(settings.bgColor)
    const { accent, base } = fixed
      ? { base: fixed, accent: fixed.map((c) => Math.round(c + (255 - c) * 0.4)) }
      : settings.albumColors
        ? player.palette
        : { accent: [120, 165, 255], base: [22, 30, 50] }
    root.style.setProperty('--album-accent', accent.join(' '))
    root.style.setProperty('--album-base', base.join(' '))
    // When the album colours behind the glass are light, white text is hard to
    // read: the theme switches to dark text.
    root.dataset.tone = luminance(base) * 0.6 + luminance(accent) * 0.4 > 0.5 ? 'light' : 'dark'
  })

  /** `#rrggbb` as [r, g, b], or null when it is not a colour. */
  function hexRgb(hex: string): number[] | null {
    const m = /^#([0-9a-f]{6})$/i.exec(hex)
    if (!m) return null
    const n = parseInt(m[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }

  /** Relative luminance (0..1) of an sRGB colour. */
  function luminance([r, g, b]: number[]): number {
    const lin = (c: number): number => {
      const v = c / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  }
  // Appearance settings, as CSS variables the themes read.
  $effect(() => {
    const s = document.documentElement.style
    s.setProperty('--glass-tint', String(settings.glassTint))
    s.setProperty('--glass-blur', settings.glassBlur + 'px')
    s.setProperty('--backdrop-blur', settings.backdropBlur + 'px')
    s.setProperty('--reflection', String(settings.reflection))
    s.setProperty('--np-cover', String(settings.npCover))
    s.setProperty('--np-queue-w', String(settings.npQueueW))
    s.setProperty('--np-queue-h', String(settings.npQueueH))
    s.setProperty('--np-lyrics-w', String(settings.npLyricsW))
    s.setProperty('--np-lyrics-h', String(settings.npLyricsH))
  })

  function keydown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null
    if (target?.closest('input, textarea, select, [contenteditable], [role="slider"]')) return
    if (e.code === 'Space') {
      e.preventDefault()
      if (player.hasTrack) player.toggle()
      else library.playRandomSong()
    } else if (e.key === 'ArrowRight' && e.ctrlKey) player.next()
    else if (e.key === 'ArrowLeft' && e.ctrlKey) player.previous()
    else if (e.key === 'ArrowRight') player.seek(player.status.positionSecs + 5)
    else if (e.key === 'ArrowLeft') player.seek(Math.max(0, player.status.positionSecs - 5))
  }
</script>

<svelte:window onkeydown={keydown} />

<!-- On Now Playing the docks float over the page, so showing or hiding them
     never moves the player. Other pages make room for a pinned sidebar. -->
<div class="shell" class:sidebar-pinned={settings.sidebarPinned && settings.view !== 'now-playing'} class:album-tint={theme.def.albumTint}>
  <Backdrop />
  <Sidebar />
  {#if settings.view === 'now-playing'}<OptionsDock />{/if}
  <main class="stage">
    {#if settings.view === 'now-playing'}
      <NowPlaying />
    {:else if settings.view === 'albums' || settings.view === 'playlists'}
      <Browser />
    {:else}
      <Settings />
    {/if}
  </main>
  <Menu />
  {#if dj.notice}
    <div class="dj-toast surface" role="status" aria-live="polite">{dj.notice}</div>
  {/if}
</div>

<style>
  .dj-toast {
    position: fixed;
    left: 50%;
    bottom: 126px;
    translate: -50% 0;
    z-index: 60;
    padding: 8px 16px;
    border-radius: 99px;
    font-size: 13px;
    font-weight: 600;
    pointer-events: none;
    white-space: nowrap;
    max-width: calc(100vw - 48px);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .shell {
    position: relative;
    height: 100%;
    /* clip, not hidden: a hidden box can still be scrolled by code, which slid the window sideways. */
    overflow: clip;
  }
  /* A size container, so layouts can size parts against the stage. */
  .stage {
    container-type: size;
    position: relative;
    z-index: 1;
    height: 100%;
    padding-left: 0;
    transition: padding-left 0.42s cubic-bezier(0.2, 0.9, 0.2, 1);
  }
  .shell.sidebar-pinned .stage {
    padding-left: var(--sidebar-space, 110px);
  }
</style>
