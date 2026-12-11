<script lang="ts">
  // Frame for every page that isn't Now Playing: the page plus the console,
  // arranged by the theme. `showConsole` false leaves the console out (the
  // album browser does this while its player panel is open).
  import type { Snippet } from 'svelte'
  import { theme } from '../lib/themes/theme.svelte'
  import Layout from '../lib/ui/Layout.svelte'
  import Console from '../lib/modules/Console.svelte'

  let {
    id,
    showConsole = true,
    scroller = $bindable<HTMLElement | undefined>(undefined),
    children
  }: { id: string; showConsole?: boolean; scroller?: HTMLElement; children: Snippet } = $props()
</script>

{#snippet page()}
  <div class="page page-{id}" bind:this={scroller}>{@render children()}</div>
{/snippet}
{#snippet console()}<Console grid={theme.pageConsoleGrid} />{/snippet}

<Layout class="view view-{id}" grid={theme.pageGrid} slots={{ page, console: showConsole ? console : undefined }} />
