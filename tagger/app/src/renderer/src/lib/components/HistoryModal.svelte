<script lang="ts">
  import { formatBytes, store } from '../state.svelte'

  const totalBackupBytes = $derived(store.backups.reduce((s, b) => s + b.sizeBytes, 0))

  function fmtDate(iso: string): string {
    try {
      return new Date(iso).toLocaleString()
    } catch {
      return iso
    }
  }
</script>

<div class="backdrop" role="presentation" onclick={() => (store.showHistory = false)}>
  <div class="modal glass-strong" role="dialog" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
    <div class="head">
      <div>
        <h2>Backup History &amp; Atomic Undo</h2>
        <div class="sub">
          {store.backups.length} session(s) · {formatBytes(totalBackupBytes)} on disk
          · New sessions save lightweight metadata snapshots only (no audio copies)
        </div>
      </div>
      <div class="head-btns">
        {#if store.backups.length > 0 || totalBackupBytes > 0}
          <button
            class="btn btn-sm btn-rose"
            onclick={() => store.clearAllBackups()}
            title="Delete all saved backup sessions and reclaim disk space immediately"
          >
            Clear All ({formatBytes(totalBackupBytes)})
          </button>
        {/if}
        <button class="btn btn-sm" onclick={() => (store.showHistory = false)}>Close</button>
      </div>
    </div>

    <div class="list">
      {#if store.backups.length === 0}
        <div class="empty">
          No undo sessions saved. Whenever you apply tags, covers, lyrics, or renames, tiny metadata
          snapshots are saved automatically so you can roll back cleanly without copying audio files.
        </div>
      {:else}
        {#each store.backups as b (b.id)}
          <div class="row" class:rolled={b.rolledBack}>
            <div class="info">
              <div class="title">
                {b.label}
                {#if b.rolledBack}
                  <span class="badge badge-muted">Rolled Back</span>
                {/if}
              </div>
              <div class="meta">
                {fmtDate(b.createdAt)} · {b.trackCount} track(s) · {formatBytes(b.sizeBytes)}
              </div>
              <div class="parts">
                {#each b.parts as p}
                  <span class="badge badge-cyan">{p}</span>
                {/each}
              </div>
            </div>

            <div class="row-actions">
              <button
                class="btn btn-sm btn-amber"
                disabled={b.rolledBack}
                onclick={() => store.rollbackSession(b.id)}
              >
                Undo Session
              </button>
              <button
                class="btn btn-sm btn-rose"
                onclick={() => store.deleteSession(b.id)}
                title="Delete backup files to reclaim disk space"
              >
                Forget
              </button>
            </div>
          </div>
        {/each}
      {/if}
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 40;
    background: rgba(0, 0, 0, 0.56);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }

  .modal {
    width: min(780px, 100%);
    max-height: 82vh;
    border-radius: 22px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 20px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  }

  .head-btns {
    display: flex;
    gap: 8px;
    flex-shrink: 0;
  }

  .head h2 {
    margin: 0;
    font-size: 17px;
    font-weight: 800;
  }

  .sub {
    font-size: 11.5px;
    color: var(--ink-3);
    margin-top: 2px;
  }

  .list {
    padding: 14px 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .empty {
    padding: 36px 12px;
    text-align: center;
    color: var(--ink-3);
    line-height: 1.5;
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 11px 14px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.09);
  }

  .row.rolled {
    opacity: 0.55;
  }

  .title {
    font-weight: 700;
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .meta {
    font-size: 11.5px;
    color: var(--ink-2);
    margin-top: 2px;
  }

  .parts {
    display: flex;
    gap: 4px;
    margin-top: 6px;
  }

  .row-actions {
    display: flex;
    gap: 6px;
    flex-shrink: 0;
  }
</style>
