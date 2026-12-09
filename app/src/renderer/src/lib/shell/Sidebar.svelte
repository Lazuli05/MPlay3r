<script lang="ts">
  // Main navigation, docked on the left. Pinned by default.
  import { settings, type ViewId } from '../state/settings.svelte'
  import Icon, { type IconName } from '../ui/Icon.svelte'
  import Dock from './Dock.svelte'

  const ITEMS: Array<{ id: ViewId; label: string; icon: IconName }> = [
    { id: 'now-playing', label: 'Now Playing', icon: 'nowPlaying' },
    { id: 'albums', label: 'Albums', icon: 'albums' },
    { id: 'playlists', label: 'Playlists', icon: 'playlists' },
    { id: 'settings', label: 'Settings', icon: 'settings' }
  ]
</script>

<Dock side="left" label="Main" bind:pinned={settings.sidebarPinned}>
  {#each ITEMS as item (item.id)}
    <button
      class="nav-item"
      class:active={settings.view === item.id}
      aria-current={settings.view === item.id ? 'page' : undefined}
      onclick={() => (settings.view = item.id)}
      title={item.label}
    >
      <Icon name={item.icon} size={22} />
      <span class="nav-label">{item.label}</span>
    </button>
  {/each}
</Dock>
