<script lang="ts">
  // Main navigation, docked on the left. Pinned by default.
  import { bridge } from '../engine/bridge'
  import { collectHandoff } from '../engine/handoff'
  import { browse } from '../state/browse.svelte'
  import { player } from '../state/player.svelte'
  import { settings, type ViewId } from '../state/settings.svelte'
  import Icon, { type IconName } from '../ui/Icon.svelte'
  import Dock from './Dock.svelte'

  const ITEMS: Array<{ id: ViewId; label: string; icon: IconName }> = [
    { id: 'now-playing', label: 'Now Playing', icon: 'nowPlaying' },
    { id: 'albums', label: 'Albums', icon: 'albums' },
    { id: 'playlists', label: 'Playlists', icon: 'playlists' },
    { id: 'settings', label: 'Settings', icon: 'settings' }
  ]

  let { forceFloat = false, onHandedOff }: { forceFloat?: boolean; onHandedOff?: () => void } = $props()
  let switching = $state(false)

  function go(id: ViewId): void {
    if (id === 'albums' || id === 'playlists') browse.show(id)
    settings.view = id
  }

  async function toggleSurface(): Promise<void> {
    if (!bridge.host || switching) return
    switching = true
    try {
      const handoff = collectHandoff(player.queue, player.queueSource, settings.view, browse.detail, player.origin)
      const returning = bridge.host.mode === 'browser'
      await bridge.host.switchSurface(handoff)
      if (returning) onHandedOff?.()
    } finally {
      switching = false
    }
  }
</script>

<Dock side="left" label="Main" bind:pinned={settings.sidebarPinned} {forceFloat}>
  {#each ITEMS as item (item.id)}
    <button
      class="nav-item"
      class:active={settings.view === item.id}
      aria-current={settings.view === item.id ? 'page' : undefined}
      onclick={() => go(item.id)}
      title={item.label}
    >
      <Icon name={item.icon} size={22} />
      <span class="nav-label">{item.label}</span>
    </button>
  {/each}
  {#if bridge.host}
    {@const inBrowser = bridge.host.mode === 'browser'}
    <button
      class="nav-item"
      onclick={() => void toggleSurface()}
      disabled={switching}
      title={inBrowser ? 'Close this tab and reopen the desktop app' : 'Close this window and open in your browser'}
    >
      <Icon name={inBrowser ? 'appWindow' : 'browser'} size={22} />
      <span class="nav-label">{inBrowser ? 'Open app' : 'Open in browser'}</span>
    </button>
  {/if}
</Dock>
