<script lang="ts" module>
  // A styled yes/no dialog in place of the browser's plain confirm().
  // One at a time; `await ask({...})` from anywhere resolves true on OK.
  export interface ConfirmOptions {
    title: string
    message?: string
    /** The OK button's label, e.g. "Delete". */
    confirm?: string
    cancel?: string
    /** Red OK button, for things that can't be undone. */
    danger?: boolean
  }

  let current = $state<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null)

  export function ask(options: ConfirmOptions): Promise<boolean> {
    // A dialog already open counts as cancelled.
    current?.resolve(false)
    return new Promise((resolve) => {
      current = { ...options, resolve }
    })
  }
</script>

<script lang="ts">
  import { fade, scale } from 'svelte/transition'

  let okButton = $state<HTMLButtonElement>()

  function close(ok: boolean): void {
    const c = current
    current = null
    c?.resolve(ok)
  }

  // Enter confirms straight away, as the old dialog did.
  $effect(() => {
    if (current && okButton) okButton.focus()
  })

  function key(e: KeyboardEvent): void {
    if (!current) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close(false)
    }
  }
</script>

<svelte:window onkeydowncapture={key} />

{#if current}
  <div class="confirm-scrim" role="presentation" transition:fade={{ duration: 140 }} onpointerdown={() => close(false)}></div>
  <div
    class="confirm surface"
    role="alertdialog"
    aria-modal="true"
    aria-labelledby="confirm-title"
    aria-describedby={current.message ? 'confirm-message' : undefined}
    transition:scale={{ duration: 160, start: 0.94 }}
  >
    <h2 id="confirm-title">{current.title}</h2>
    {#if current.message}<p id="confirm-message">{current.message}</p>{/if}
    <div class="confirm-actions">
      <button class="pill" onclick={() => close(false)}>{current.cancel ?? 'Cancel'}</button>
      <button class="pill on" class:danger={current.danger} bind:this={okButton} onclick={() => close(true)}>
        {current.confirm ?? 'OK'}
      </button>
    </div>
  </div>
{/if}

<style>
  .confirm-scrim {
    position: fixed;
    inset: 0;
    z-index: 100;
    background: rgba(8, 6, 14, 0.42);
  }
  .confirm {
    /* Themes give .surface position: relative; a dialog must float. */
    position: fixed !important;
    z-index: 101;
    left: 50%;
    top: 50%;
    translate: -50% -50%;
    width: min(420px, calc(100vw - 32px));
    padding: 22px 22px 18px;
    border-radius: 22px;
    /* Smoked glass like the menus: dark whatever the album colour. */
    color: #fff;
    background: linear-gradient(135deg, rgba(28, 26, 38, 0.86), rgba(18, 16, 26, 0.8));
    backdrop-filter: blur(26px) saturate(150%);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
  }
  h2 {
    margin: 0;
    font-size: 18px;
    font-weight: 800;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }
  p {
    margin: 8px 0 0;
    font-size: 14px;
    line-height: 1.45;
    opacity: 0.72;
  }
  .confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 20px;
  }
  .confirm-actions .pill {
    padding: 8px 18px;
  }
  .confirm-actions .pill.danger {
    background: #ff5d6c;
    border-color: #ff5d6c;
    color: #fff;
  }
  .confirm-actions .pill.danger:hover {
    background: #ff7482;
  }
</style>
