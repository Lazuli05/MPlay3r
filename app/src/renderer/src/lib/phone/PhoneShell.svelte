<script lang="ts">
  // The phone app: Albums, Now Playing and Settings side by side, swiped
  // between (or picked from the bar at the top). Each page is the desktop
  // view itself, laid out by the theme's phone layouts (themes/phone.ts).
  // Follows settings.view, so anything that opens a page on the desktop
  // opens it here too.
  import { onMount } from 'svelte'
  import { settings, type ViewId } from '../state/settings.svelte'
  import { browse } from '../state/browse.svelte'
  import Browser from '../../views/Browser.svelte'
  import NowPlaying from '../../views/NowPlaying.svelte'
  import Settings from '../../views/Settings.svelte'
  import { pager } from './swipe'
  import './phone.css'

  const PAGES: Array<{ view: ViewId; label: string }> = [
    { view: 'albums', label: 'Library' },
    { view: 'now-playing', label: 'Now Playing' },
    { view: 'settings', label: 'Settings' }
  ]

  const index = $derived(settings.view === 'playlists' ? 0 : Math.max(0, PAGES.findIndex((p) => p.view === settings.view)))
  const go = (i: number): void => {
    settings.view = PAGES[i].view
  }

  // Android's back gesture closes an open album, then returns to Now Playing,
  // and only then leaves the app.
  let pushed = false
  $effect(() => {
    const away = index !== 1 || !!browse.detail
    if (away && !pushed) {
      history.pushState({ phonePage: true }, '')
      pushed = true
    } else if (!away && pushed && history.state?.phonePage) {
      pushed = false
      history.back()
    }
  })
  onMount(() => {
    const back = (): void => {
      pushed = false
      if (browse.detail) browse.detail = null
      else if (index !== 1) go(1)
    }
    addEventListener('popstate', back)
    return () => removeEventListener('popstate', back)
  })
</script>

<div class="phone-shell">
  <nav class="phone-nav" aria-label="Pages">
    {#each PAGES as p, i (p.view)}
      <button class="phone-nav-item" class:on={index === i} aria-current={index === i ? 'page' : undefined} onclick={() => go(i)}>
        {p.label}
      </button>
    {/each}
    <span class="phone-nav-mark" style:--i={index} aria-hidden="true"></span>
  </nav>

  <div class="phone-pages" use:pager={{ name: 'pages', count: PAGES.length, index, onChange: go }}>
    <div class="phone-track">
      <section class="phone-page page-library" inert={index !== 0}><Browser /></section>
      <section class="phone-page page-now" inert={index !== 1}><NowPlaying /></section>
      <section class="phone-page page-settings" inert={index !== 2}><Settings /></section>
    </div>
  </div>

</div>

<style>
  .phone-shell {
    position: relative;
    z-index: 1;
    height: 100%;
    display: flex;
    flex-direction: column;
    padding-top: max(env(safe-area-inset-top), var(--safe-area-inset-top, 0px), 8px);
    padding-bottom: max(env(safe-area-inset-bottom), var(--safe-area-inset-bottom, 0px));
  }
  .phone-nav {
    position: relative;
    flex: none;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    margin: 4px 16px 6px;
  }
  .phone-nav-item {
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: inherit;
    opacity: 0.5;
    background: none;
    border: none;
    padding: 8px 0 10px;
    transition: opacity 0.25s;
  }
  .phone-nav-item.on {
    opacity: 1;
  }
  .phone-nav-mark {
    position: absolute;
    bottom: 2px;
    left: calc(var(--i) * 100% / 3 + 100% / 6);
    width: 22px;
    height: 3px;
    translate: -50% 0;
    border-radius: 99px;
    background: var(--album-accent-text, currentColor);
    transition: left 0.34s cubic-bezier(0.2, 0.9, 0.2, 1);
  }
  .phone-pages {
    flex: 1 1 0;
    min-height: 0;
    overflow: hidden;
    touch-action: pan-y;
  }
  .phone-track {
    display: flex;
    height: 100%;
  }
  /* Promoted to its own layer only while a finger is dragging it. */
  :global(.swiping) .phone-track {
    will-change: transform;
  }
  .phone-page {
    flex: 0 0 100%;
    height: 100%;
    min-width: 0;
    overflow: hidden;
    container-type: size;
  }
  /* Everything inside scrolls only up and down (except horizontal sliders/knobs).
     Without this a touch drag that starts in a scrolling list is taken by the
     browser as a scroll and never reaches the swipe between pages. */
  .phone-pages :global(*:not([role='slider'], input[type='range'], .knob)) {
    touch-action: pan-y;
  }
  /* The library and settings scroll inside (their .page), not here. */
  .phone-page :global(.page) {
    overscroll-behavior: contain;
  }
</style>
