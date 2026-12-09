<script lang="ts">
  import type { TaggerSettings } from '@shared/types'
  import { store } from '../state.svelte'

  let draft = $state<TaggerSettings>({ ...store.settings })

  async function pickDb(): Promise<void> {
    const picked = await window.tagger.pickDb()
    if (picked) draft.musicDbPath = picked
  }

  async function save(): Promise<void> {
    await store.updateSettings(draft)
    store.showSettings = false
  }

  const loadedRoots = $derived(Array.from(new Set(store.folders.map((f) => f.rootDir).filter(Boolean))))
</script>

<div class="backdrop" role="presentation" onclick={() => (store.showSettings = false)}>
  <div class="modal glass-strong" role="dialog" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
    <div class="head">
      <div>
        <h2>Tagger Settings</h2>
        <div class="live-sub">Changes apply live to all loaded albums immediately on Save</div>
      </div>
      <button class="btn btn-sm" onclick={() => (store.showSettings = false)}>Close</button>
    </div>

    <div class="content">
      <section class="group">
        <h3>Tagging & AI DJ Metadata Quality</h3>
        <label class="toggle">
          <input type="checkbox" bind:checked={draft.fillOnly} />
          <div>
            <strong>Fill empty fields only (default)</strong>
            <span>Protect existing tags unless you manually edit or force-overwrite a match.</span>
          </div>
        </label>

        <label class="toggle">
          <input type="checkbox" bind:checked={draft.preferOriginalYear} />
          <div>
            <strong>Prefer original release year over remaster / reissue date</strong>
            <span>Fixes remasters like 2016/2022 reissues back to their original album year for accurate DJ eras.</span>
          </div>
        </label>

        <label class="toggle">
          <input type="checkbox" bind:checked={draft.multiGenre} />
          <div>
            <strong>Multi-value microgenre tags (semicolon-separated)</strong>
            <span>Pulls up to {draft.maxGenres} clean community tags (e.g. "Grunge; Alternative Rock") from MusicBrainz + artist tags.</span>
          </div>
        </label>

        {#if draft.multiGenre}
          <label class="inline-field">
            <span>Max genre tags per track ({draft.maxGenres})</span>
            <input type="range" min="1" max="6" bind:value={draft.maxGenres} />
          </label>
        {/if}
      </section>

      <section class="group">
        <h3>Cover Art & Lyrics</h3>
        <label class="toggle">
          <input type="checkbox" bind:checked={draft.replaceCover} />
          <div>
            <strong>Replace existing cover art during auto-match</strong>
            <span>Otherwise only tracks missing covers are staged for cover replacement.</span>
          </div>
        </label>

        <label class="inline-col">
          <span>When embedding a different cover onto a whole album that already has a folder image (cover.jpg / folder.jpeg):</span>
          <select bind:value={draft.folderCoverAction}>
            <option value="sync">Sync &amp; back up folder image to match new cover (Recommended)</option>
            <option value="keep">Leave existing folder image untouched</option>
            <option value="remove">Back up &amp; remove stale folder image</option>
          </select>
          <span class="hint-sm">Never modifies folder images in mixed/loose folders or during single-track edits. Always fully undoable.</span>
        </label>
        <label class="toggle">
          <input type="checkbox" bind:checked={draft.fetchLyrics} />
          <div>
            <strong>Fetch synced lyrics from LRCLIB</strong>
            <span>Automatically checks for timed .lrc lyrics during album/track matching.</span>
          </div>
        </label>
        <div class="row-toggles">
          <label class="chk"><input type="checkbox" bind:checked={draft.writeLrcFile} /> Write .lrc sidecar</label>
          <label class="chk"><input type="checkbox" bind:checked={draft.embedLyrics} /> Embed in audio tag</label>
          <label class="chk"><input type="checkbox" bind:checked={draft.allowPlainLyrics} /> Allow plain lyrics</label>
        </div>
      </section>

      <section class="group">
        <h3>File & Folder Renaming</h3>
        <label class="toggle">
          <input type="checkbox" bind:checked={draft.renameFiles} />
          <div>
            <strong>Enable file rename preview</strong>
            <span>Tokens: <code>{'{track:02}'}</code> <code>{'{title}'}</code> <code>{'{artist}'}</code> <code>{'{album}'}</code> <code>{'{year}'}</code></span>
          </div>
        </label>
        <input type="text" bind:value={draft.fileTemplate} placeholder="{'{track:02}'} - {'{title}'}" />

        <label class="toggle">
          <input type="checkbox" bind:checked={draft.renameFolders} />
          <div>
            <strong>Enable album folder rename preview</strong>
            <span>Only applies to single-album folders (never renames mixed folders like Club/Downloads).</span>
          </div>
        </label>
        <input type="text" bind:value={draft.folderTemplate} placeholder="{'{artist}'} - {'{album}'} ({'{year}'})" />
      </section>

      <section class="group">
        <h3>MuQ DJ Database Sync & Optional Last.fm</h3>
        <label class="toggle">
          <input type="checkbox" bind:checked={draft.syncMusicDb} />
          <div>
            <strong>Sync applied tags & renames straight into music.db</strong>
            <span>Keeps your MuQ DJ player database up-to-date instantly without re-encoding embeddings.</span>
          </div>
        </label>
        <div class="path-row">
          <input type="text" bind:value={draft.musicDbPath} placeholder="Path to music.db" />
          <button class="btn btn-sm" onclick={pickDb}>Browse…</button>
        </div>

        <label class="inline-col">
          <span>Optional Last.fm API Key (for ultra-rich underground microgenre tags like rage, digicore, shoegaze)</span>
          <input type="password" bind:value={draft.lastfmApiKey} placeholder="Leave blank to use MusicBrainz + Deezer + iTunes only" />
        </label>
      </section>

      <section class="group">
        <h3>Smart Scan History (tagging.db)</h3>
        <div class="db-card">
          <div>
            <strong>Stored inside each scanned library folder</strong>
            <span class="db-desc">
              Tracks matched &amp; applied songs so normal <strong>Match New</strong> only fetches unapplied tracks.
              {#if loadedRoots.length > 0}
                Active in {loadedRoots.length} root folder{loadedRoots.length === 1 ? '' : 's'}.
              {/if}
            </span>
          </div>
          <button
            class="btn btn-sm btn-rose"
            disabled={loadedRoots.length === 0}
            onclick={() => store.clearTaggingDbForLoaded()}
          >
            Reset tagging.db
          </button>
        </div>
      </section>
    </div>

    <div class="foot">
      <button class="btn" onclick={() => (store.showSettings = false)}>Cancel</button>
      <button class="btn btn-primary" onclick={save}>Save Settings</button>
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
    width: min(640px, 100%);
    max-height: 86vh;
    border-radius: 22px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .head,
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 15px 20px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  }

  .foot {
    border-bottom: none;
    border-top: 1px solid rgba(255, 255, 255, 0.1);
    justify-content: flex-end;
    gap: 8px;
  }

  .head h2 {
    margin: 0;
    font-size: 17px;
    font-weight: 800;
  }

  .live-sub {
    font-size: 11px;
    color: var(--emerald);
    margin-top: 2px;
  }

  .db-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.09);
  }

  .db-card strong {
    display: block;
    font-size: 12px;
  }

  .db-desc {
    display: block;
    font-size: 11px;
    color: var(--ink-3);
    margin-top: 2px;
  }

  .content {
    padding: 16px 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .group {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .group h3 {
    margin: 0;
    font-size: 11.5px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--accent);
  }

  .toggle {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    cursor: pointer;
  }

  .toggle input {
    margin-top: 3px;
  }

  .toggle strong {
    display: block;
    font-size: 12.5px;
  }

  .toggle span {
    display: block;
    font-size: 11.5px;
    color: var(--ink-3);
  }

  .row-toggles {
    display: flex;
    gap: 16px;
    flex-wrap: wrap;
    padding-left: 24px;
  }

  .chk {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--ink-2);
    cursor: pointer;
  }

  .inline-field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-left: 24px;
    font-size: 12px;
    color: var(--ink-2);
  }

  .inline-col {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 11.5px;
    color: var(--ink-2);
  }

  .path-row {
    display: flex;
    gap: 8px;
  }

  .path-row input {
    flex: 1;
    font-family: var(--mono);
    font-size: 11.5px;
  }

  code {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--ink-2);
    background: rgba(255, 255, 255, 0.08);
    padding: 1px 4px;
    border-radius: 4px;
  }
</style>
