<script lang="ts">
  import { onMount } from 'svelte'
  import { store } from './lib/state.svelte'
  import TopBar from './lib/components/TopBar.svelte'
  import AlbumList from './lib/components/AlbumList.svelte'
  import AlbumWorkspace from './lib/components/AlbumWorkspace.svelte'
  import InspectorPanel from './lib/components/InspectorPanel.svelte'
  import HistoryModal from './lib/components/HistoryModal.svelte'
  import SettingsModal from './lib/components/SettingsModal.svelte'

  let dragging = $state(false)

  onMount(() => {
    void store.init()
  })

  function onDragOver(e: DragEvent): void {
    e.preventDefault()
    dragging = true
  }

  function onDragLeave(e: DragEvent): void {
    if (e.currentTarget === e.target) dragging = false
  }

  async function onDrop(e: DragEvent): Promise<void> {
    e.preventDefault()
    dragging = false
    const files = Array.from(e.dataTransfer?.files ?? [])
    const paths = files.map((f) => window.tagger.pathForFile(f)).filter(Boolean)
    if (paths.length) {
      await store.scanPaths(paths, store.folders.length > 0)
    }
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      store.showHistory = false
      store.showSettings = false
      store.showGlobalMenu = false
      store.showQueuePopover = false
      return
    }
    const tag = (e.target as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      store.stepTrack(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      store.stepTrack(-1)
    }
  }
</script>

<svelte:window onkeydown={onKeyDown} />

<div
  class="shell"
  role="application"
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
>
  <TopBar />

  <div class="panes">
    <AlbumList />
    <AlbumWorkspace />
    {#if store.inspectorOpen}
      <InspectorPanel />
    {/if}
  </div>

  {#if dragging}
    <div class="drop-overlay">
      <div class="drop-card glass-strong">Drop folders or audio files to scan</div>
    </div>
  {/if}

  {#if store.toast}
    <div class="toast glass-strong toast-{store.toast.tone}">
      {store.toast.text}
    </div>
  {/if}

  {#if store.showHistory}
    <HistoryModal />
  {/if}

  {#if store.showSettings}
    <SettingsModal />
  {/if}
</div>

<style>
  .shell {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    position: relative;
  }

  .panes {
    flex: 1;
    min-height: 0;
    display: flex;
    gap: 10px;
    padding: 10px;
  }

  .drop-overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: rgba(7, 9, 14, 0.74);
    backdrop-filter: blur(12px);
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .drop-card {
    padding: 28px 42px;
    border-radius: 22px;
    font-size: 18px;
    font-weight: 800;
    color: var(--accent);
    border: 1.5px dashed rgba(103, 232, 249, 0.55);
  }

  .toast {
    position: fixed;
    bottom: 18px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 70;
    padding: 8px 18px;
    border-radius: 99px;
    font-size: 12px;
    font-weight: 650;
    pointer-events: none;
  }

  .toast-ok {
    border-color: rgba(52, 211, 153, 0.5);
    color: #a7f3d0;
  }

  .toast-warn {
    border-color: rgba(251, 191, 36, 0.5);
    color: #fde68a;
  }

  .toast-err {
    border-color: rgba(251, 113, 133, 0.55);
    color: #fecdd3;
  }
</style>
