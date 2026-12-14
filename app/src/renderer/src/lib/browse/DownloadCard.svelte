<script lang="ts">
  // A release Tagger is still downloading, shown on the album wall straight
  // away. It can't be opened or played until it lands in the library.
  import type { Release } from '../state/downloads.svelte'
  import Icon from '../ui/Icon.svelte'
  import DownloadBadge from './DownloadBadge.svelte'

  let { release }: { release: Release } = $props()
  let failed = $state(false)
</script>

<div class="card card-album pending" title="{release.title} is downloading. It opens once it’s tagged and in your library.">
  <div class="card-main" aria-disabled="true">
    <div class="card-art">
      <div class="art cover">
        {#if release.cover_url && !failed}
          <img alt="" src={release.cover_url} loading="lazy" referrerpolicy="no-referrer" onerror={() => (failed = true)} />
        {:else}
          <Icon name="albums" size={42} />
        {/if}
        <DownloadBadge id={release.id} />
      </div>
    </div>
    <span class="card-title">{release.title}</span>
    <span class="card-sub">{[release.artist, release.year].filter(Boolean).join(' · ')}</span>
  </div>
</div>

<style>
  .card {
    position: relative;
    min-width: 0;
    container-type: inline-size;
  }
  .card-main {
    display: flex;
    flex-direction: column;
    gap: 3px;
    width: 100%;
    cursor: default;
  }
  .card-art {
    position: relative;
    margin-bottom: 8px;
  }
  .art {
    position: relative;
    display: grid;
    place-items: center;
    aspect-ratio: 1;
    overflow: hidden;
    background: color-mix(in srgb, var(--ink) 8%, transparent);
    color: var(--ink-2);
  }
  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    filter: saturate(0.6);
  }
  .card-title,
  .card-sub {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .card-title {
    color: var(--ink-2);
  }
</style>
