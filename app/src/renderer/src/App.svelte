<script lang="ts">
  import { onMount } from 'svelte'
  import type { HandoffState } from '@shared/handoff'
  import { player } from './lib/state/player.svelte'
  import { reloadSettings, settings } from './lib/state/settings.svelte'
  import { theme } from './lib/themes/theme.svelte'
  import Backdrop from './lib/shell/Backdrop.svelte'
  import Sidebar from './lib/shell/Sidebar.svelte'
  import OptionsDock from './lib/shell/OptionsDock.svelte'
  import ScannerPopup from './lib/shell/ScannerPopup.svelte'
  import NowPlaying from './views/NowPlaying.svelte'
  import Browser from './views/Browser.svelte'
  import Menu from './lib/browse/Menu.svelte'
  import Confirm from './lib/ui/Confirm.svelte'
  import { library } from './lib/state/library.svelte'
  import { browse } from './lib/state/browse.svelte'
  import { dj } from './lib/state/dj.svelte'
  import { daylists } from './lib/state/daylists.svelte'
  import Settings from './views/Settings.svelte'
  import { installMarquee } from './lib/ui/marquee'
  import { accentFor, judgeBackdrop, luminance, type Rgb } from './lib/state/contrast'
  import { GRID } from './lib/state/palette'
  import { installTones, setToneSource } from './lib/state/tones'
  import { tweenVar } from './lib/ui/tweenVar'
  import { bridge } from './lib/engine/bridge'
  import { applyHandoffStorage, initialHandoff, takeAppHandoff } from './lib/engine/handoff'
  import PhoneShell from './lib/phone/PhoneShell.svelte'

  const phone = bridge.platform === 'phone'
  if (phone) document.documentElement.classList.add('phone')

  let handedOff = $state(false)

  $effect(() => installTones())

  let winWidth = $state(innerWidth)
  let winHeight = $state(innerHeight)
  const narrowWindow = $derived(winWidth < 760)

  function restoreView({ view, detail }: HandoffState): void {
    if (view) settings.view = view
    if (detail !== undefined) browse.detail = detail
  }

  onMount(() => {
    if (initialHandoff) restoreView(initialHandoff)
    else if (bridge.host?.mode === 'app') {
      void takeAppHandoff(() => bridge.host!.takeHandoff()).then((h) => {
        if (!h) return
        applyHandoffStorage(h.storage)
        reloadSettings()
        browse.reload()
        daylists.reload()
        restoreView(h)
      })
    }
    player.start()
    library.start()
    dj.start()
    daylists.start()
    return installMarquee()
  })

  $effect(() => {
    const v = settings.view
    browse.live = v !== 'albums' && v !== 'playlists'
  })

  $effect(() => {
    const root = document.documentElement
    root.dataset.theme = theme.def.id
    root.style.setProperty('--font-display', theme.def.fonts.display)
    root.style.setProperty('--font-body', theme.def.fonts.body)
  })
  $effect(() => {
    const root = document.documentElement
    const fixed = hexRgb(settings.bgColor)
    const { accent, base } = fixed
      ? { base: fixed, accent: fixed.map((c) => Math.round(c + (255 - c) * 0.4)) }
      : settings.albumColors
        ? player.palette
        : { accent: [120, 165, 255], base: [22, 30, 50] }
    tweenVar(root, '--album-accent', accent)
    tweenVar(root, '--album-base', base)
    const cells = fixed ? [fixed] : player.palette.backdrop
    const seen = cells
      ? judgeBackdrop(cells, fixed ? 1 : GRID, winWidth, winHeight)
      : { darkText: false, ink: [255, 255, 255] as Rgb, accentAgainst: luminance([20, 24, 36]), mean: [20, 24, 36] }
    tweenVar(root, '--album-bg', seen.mean)
    root.dataset.tone = seen.darkText ? 'light' : 'dark'
    tweenVar(root, '--ink-rgb', seen.ink)
    tweenVar(root, '--album-accent-text', accentFor(accent, seen))
    setToneSource(cells ? { cells, grid: fixed ? 1 : GRID, accent } : null)
  })

  function hexRgb(hex: string): number[] | null {
    const m = /^#([0-9a-f]{6})$/i.exec(hex)
    if (!m) return null
    const n = parseInt(m[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }

  $effect(() => {
    const root = document.documentElement
    const s = root.style
    root.classList.toggle('reduced-transparency', settings.reducedTransparency)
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

<svelte:window onkeydown={keydown} bind:innerWidth={winWidth} bind:innerHeight={winHeight} />

{#snippet overlays()}
  <Menu />
  <Confirm />
  <ScannerPopup />
  {#if dj.notice}
    <div class="dj-toast surface" role="status" aria-live="polite">{dj.notice}</div>
  {/if}
{/snippet}

{#if handedOff}
<div class="shell handed-off">
  <Backdrop />
  <div class="handed-off-card surface">
    <h2>Opened in MPlay3r</h2>
    <p class="muted">Playback continued in the desktop app. You can close this tab.</p>
  </div>
</div>
{:else if phone}
<div class="shell phone-root" class:album-tint={theme.def.albumTint}>
  <Backdrop />
  <PhoneShell />
  {@render overlays()}
</div>
{:else}
<div class="shell" class:sidebar-pinned={settings.sidebarPinned && settings.view !== 'now-playing' && !narrowWindow} class:album-tint={theme.def.albumTint}>
  <Backdrop />
  <Sidebar forceFloat={narrowWindow} onHandedOff={() => (handedOff = true)} />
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
  {@render overlays()}
</div>
{/if}

<style>
  .dj-toast {
    position: fixed;
    left: 50%;
    bottom: clamp(92px, 15vh, 126px);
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
  .phone-root .dj-toast {
    bottom: calc(96px + env(safe-area-inset-bottom));
  }
  .shell {
    position: relative;
    height: 100%;
    overflow: clip;
  }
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
  .handed-off {
    display: grid;
    place-items: center;
    padding: 24px;
  }
  .handed-off-card {
    position: relative;
    z-index: 1;
    max-width: 380px;
    padding: 24px 28px;
    border-radius: 24px;
    text-align: center;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .handed-off-card h2,
  .handed-off-card p {
    margin: 0;
  }
</style>
