<script lang="ts">
  // Frame for every page that isn't Now Playing: the page plus the console,
  // arranged by the theme. `showConsole` false leaves the console out (the
  // album browser does this while its player panel is open).
  import type { Snippet } from 'svelte'
  import { theme } from '../lib/themes/theme.svelte'
  import Layout from '../lib/ui/Layout.svelte'
  import Console from '../lib/modules/Console.svelte'
  import { bridge } from '../lib/engine/bridge'

  // The phone has its own mini player instead of the console.
  let { id, showConsole = bridge.platform !== 'phone', children }: { id: string; showConsole?: boolean; children: Snippet } = $props()
</script>

{#snippet page()}
  <div class="page page-{id}">{@render children()}</div>
{/snippet}
{#snippet console()}<Console grid={theme.def.layouts.pageConsole} />{/snippet}

<Layout class="view view-{id}" grid={theme.def.layouts.page} slots={{ page, console: showConsole ? console : undefined }} />
