<script lang="ts">
  // The Now Playing toggles, docked on the right like the menu on the left.
  import { settings } from '../state/settings.svelte'
  import { theme } from '../themes/theme.svelte'
  import Icon, { type IconName } from '../ui/Icon.svelte'
  import Dock from './Dock.svelte'

  type Key = 'showCover' | 'showVisualizer' | 'showBeat' | 'showLyrics' | 'showQueue'
  const ITEMS: Array<{ key: Key; label: string; icon: IconName }> = [
    { key: 'showCover', label: 'Album art', icon: 'image' },
    { key: 'showVisualizer', label: 'Visualizer', icon: 'wave' },
    { key: 'showBeat', label: 'Beats', icon: 'beat' },
    { key: 'showLyrics', label: 'Lyrics', icon: 'lyrics' },
    { key: 'showQueue', label: 'Queue', icon: 'queue' }
  ]
</script>

<!-- Only pops out; it has no pin. -->
<Dock side="right" label="Now Playing panels" pinnable={false}>
  {#each ITEMS as item (item.key)}
    {@const on = settings[item.key]}
    <button
      class="nav-item toggle"
      class:active={on}
      aria-pressed={on}
      onclick={() => (settings[item.key] = !on)}
      title={item.key === 'showLyrics' && on && !theme.hasLyrics ? 'This song has no lyrics' : `${on ? 'Hide' : 'Show'} ${item.label.toLowerCase()}`}
    >
      <Icon name={item.icon} size={22} />
      <span class="nav-label">{item.label}</span>
    </button>
  {/each}
</Dock>
