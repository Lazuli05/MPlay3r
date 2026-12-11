<script lang="ts">
  // Main navigation, docked on the left. Pinned by default.
  import { browse } from '../state/browse.svelte'
  import { settings, type ViewId } from '../state/settings.svelte'
  import Icon, { type IconName } from '../ui/Icon.svelte'
  import Dock from './Dock.svelte'

  const ITEMS: Array<{ id: ViewId; label: string; icon: IconName }> = [
    { id: 'now-playing', label: 'Now Playing', icon: 'nowPlaying' },
    { id: 'albums', label: 'Albums', icon: 'albums' },
    { id: 'playlists', label: 'Playlists', icon: 'playlists' },
    { id: 'settings', label: 'Settings', icon: 'settings' }
  ]

  let { forceFloat = false }: { forceFloat?: boolean } = $props()

  function go(id: ViewId): void {
    if (id === 'albums' || id === 'playlists') browse.show(id)
    settings.view = id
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
</Dock>
