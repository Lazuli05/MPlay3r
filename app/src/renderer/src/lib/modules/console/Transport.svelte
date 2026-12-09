<script lang="ts">
  import { library } from '../../state/library.svelte'
  import { player } from '../../state/player.svelte'
  import { settings } from '../../state/settings.svelte'
  import Icon from '../../ui/Icon.svelte'
  import DjButton from './DjButton.svelte'
</script>

<div class="transport">
  <DjButton />
  <button class="key key-prev" onclick={() => player.previous()} aria-label="Previous" title="Previous">
    <Icon name="previous" size={18} />
  </button>
  <button
    class="key key-play"
    class:playing={player.playing}
    onclick={() => (player.hasTrack ? player.toggle() : library.playRandomSong())}
    aria-label={player.playing ? 'Pause' : 'Play'}
    title={player.playing ? 'Pause (Space)' : 'Play (Space)'}
  >
    <Icon name={player.playing ? 'pause' : 'play'} size={22} />
  </button>
  <button class="key key-next" onclick={() => player.next()} aria-label="Next" title="Next">
    <Icon name="next" size={18} />
  </button>
  <button
    class="key key-toggle key-shuffle"
    class:on={settings.shuffle}
    onclick={() => player.toggleShuffle()}
    aria-pressed={settings.shuffle}
    aria-label="Shuffle"
    title="Shuffle"
  >
    <Icon name="shuffle" size={17} />
  </button>
</div>

<style>
  .transport {
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .key {
    flex: none;
    display: grid;
    place-items: center;
    cursor: pointer;
    font: inherit;
    color: inherit;
  }
</style>
