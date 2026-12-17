<script lang="ts">
  // Library servers: a Raspberry Pi (or another computer) running
  // mplay3r-server, added by its address.
  import { onMount } from 'svelte'
  import type { RemoteStatus } from '@shared/remote'
  import { bridge } from '../engine/bridge'
  import { ask } from '../ui/Confirm.svelte'
  import Icon from '../ui/Icon.svelte'

  let list = $state<RemoteStatus[]>([])
  let adding = $state(false)
  let url = $state('')
  let key = $state('')
  let busy = $state(false)
  let error = $state<string | null>(null)

  onMount(() => {
    void bridge.library.remotes.list().then((l) => (list = l))
    return bridge.library.remotes.onChanged((l) => (list = l))
  })

  async function add(e: SubmitEvent): Promise<void> {
    e.preventDefault()
    busy = true
    error = null
    try {
      await bridge.library.remotes.add(url, key)
      url = ''
      key = ''
      adding = false
      list = await bridge.library.remotes.list()
    } catch (err) {
      // Electron wraps errors from the main process: keep just the message.
      error = (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    } finally {
      busy = false
    }
  }

  async function remove(r: RemoteStatus): Promise<void> {
    const ok = await ask({
      title: `Remove "${r.name}"?`,
      message: 'Its music leaves your library here. Nothing is deleted on the server.',
      confirm: 'Remove',
      danger: true
    })
    if (!ok) return
    await bridge.library.remotes.remove(r.id)
    list = await bridge.library.remotes.list()
  }
</script>

<section class="surface panel">
  <h2>Library servers</h2>
  <p class="muted small">Music shared from a Raspberry Pi or another computer running mplay3r-server, on the same network.</p>

  {#if list.length > 0}
    <ul class="servers">
      {#each list as r (r.id)}
        <li>
          <span class="dot" class:online={r.online} title={r.online ? 'Connected' : 'Not reachable'}></span>
          <span class="server-text">
            <span class="server-name">{r.name}</span>
            <span
              class="muted small"
              title={r.online ? `${r.url} · ${r.tracks.toLocaleString()} songs` : `${r.url} · ${r.error ?? 'not reachable'}`}
            >
              {r.url} ·
              {#if r.online}
                {r.tracks.toLocaleString()} songs{r.scanning ? ' · scanning' : ''}
              {:else}
                {r.error ?? 'not reachable'}
              {/if}
            </span>
          </span>
          <button class="pill icon-pill" onclick={() => remove(r)} aria-label="Remove {r.name}" title="Remove"><Icon name="close" size={14} /></button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if adding}
    <form class="add" onsubmit={add}>
      <label>
        <span>Address</span>
        <input type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="192.168.1.20 or http://pi.local:8723" bind:value={url} required />
      </label>
      <label>
        <span>Key <span class="muted">(if the server has one)</span></span>
        <input type="password" autocomplete="off" bind:value={key} />
      </label>
      {#if error}<p class="warn small">{error}</p>{/if}
      <div class="choice-row">
        <button class="pill on" type="submit" disabled={busy || !url.trim()}>{busy ? 'Connecting…' : 'Add'}</button>
        <button class="pill" type="button" onclick={() => { adding = false; error = null }}>Cancel</button>
      </div>
    </form>
  {:else}
    <div class="choice-row">
      <button class="pill" onclick={() => (adding = true)}><Icon name="plus" size={15} /> Add a server</button>
    </div>
  {/if}
</section>

<style>
  .servers {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .servers li {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .dot {
    flex: none;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--ink) 30%, transparent);
  }
  .dot.online {
    background: #5fd38a;
    box-shadow: 0 0 8px rgba(95, 211, 138, 0.7);
  }
  .server-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .server-name {
    font-weight: 600;
  }
  .server-text .small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .add {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .add label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
  }
  .add input {
    font: inherit;
    color: inherit;
    padding: 9px 12px;
    border-radius: 10px;
    border: 1px solid color-mix(in srgb, var(--ink) 24%, transparent);
    background: color-mix(in srgb, var(--ink) 8%, transparent);
  }
  .add input:focus {
    outline: none;
    border-color: var(--album-accent-text, #8cf);
  }
</style>
