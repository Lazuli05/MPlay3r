<script lang="ts" module>
  // 24×24 line icons, drawn for this app.
  const PATHS = {
    download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
    network: 'M8.5 8.5l7 7M8.5 15.5l7-7M8 6h8M9 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    play: 'M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z',
    pause: 'M7 5h3.2v14H7zM13.8 5H17v14h-3.2z',
    next: 'M5 6.2v11.6a.8.8 0 0 0 1.25.66L14 13v5h2.6V6H14v5L6.25 5.54A.8.8 0 0 0 5 6.2z',
    previous: 'M19 6.2v11.6a.8.8 0 0 1-1.25.66L10 13v5H7.4V6H10v5l7.75-5.46A.8.8 0 0 1 19 6.2z',
    shuffle: 'M4 7h3.5c2 0 3 1 4.2 2.6l1.6 2.2C14.6 13.5 15.6 15 18 15h2M17.5 12.5 20 15l-2.5 2.5M4 17h3.5c1.4 0 2.3-.6 3-1.4M13.5 8.4c.8-.9 1.8-1.4 3.5-1.4h3M17.5 4.5 20 7l-2.5 2.5',
    nowPlaying: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 6a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
    albums: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
    playlists: 'M4 6h11M4 11h11M4 16h6M17 17.5V8.5l3.5-1.2M17 17.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
    settings: 'M9.69 4.45L10.05 1.99L13.95 1.99L14.31 4.45A7.9 7.9 0 0 1 17.39 6.22L19.70 5.31L21.64 8.68L19.70 10.22A7.9 7.9 0 0 1 19.70 13.78L21.64 15.32L19.70 18.69L17.39 17.78A7.9 7.9 0 0 1 14.31 19.55L13.95 22.01L10.05 22.01L9.69 19.55A7.9 7.9 0 0 1 6.61 17.78L4.30 18.69L2.36 15.32L4.30 13.78A7.9 7.9 0 0 1 4.30 10.22L2.36 8.68L4.30 5.31L6.61 6.22A7.9 7.9 0 0 1 9.69 4.45ZM12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z',
    chevronLeft: 'M14.5 6 8.5 12l6 6',
    chevronRight: 'M9.5 6l6 6-6 6',
    open: 'M4 7.5V18a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-7L10 5.5H5a1 1 0 0 0-1 1z',
    note: 'M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
    lyrics: 'M5 6h14M5 10.5h14M5 15h9',
    search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.4 15.4 20 20",
    plus: "M12 5v14M5 12h14",
    dice: "M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01",
    more: "M6 12h.01M12 12h.01M18 12h.01",
    close: "M6 6l12 12M18 6 6 18",
    panel: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM15 5v14",
    expand: "M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5",
    trash: "M5 7h14M10 7V4.5h4V7M7 7l.8 12.2a1 1 0 0 0 1 .8h6.4a1 1 0 0 0 1-.8L17 7",
    edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
    queue: "M4 6h16M4 11h16M4 16h9M17 14l4 3-4 3z",
    sort: "M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3",
    refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6",
    folder: "M4 7.5V18a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-7L10 5.5H5a1 1 0 0 0-1 1z",
    check: "M5 12.5 10 17 19 7",
    wave: 'M3 12h2l2-6 3 12 3-9 2 5 2-2h4',
    image: 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 16l5-5 4 4 2.5-2.5L20 17M15 8.5h.01',
    beat: 'M6 18v-6M10 18V6M14 18v-9M18 18v-4',
    dj: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 10.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8zM7.3 9.4A5.5 5.5 0 0 1 10 6.9M16.7 14.6A5.5 5.5 0 0 1 14 17.1',
    playRing: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM10 8.8l6 3.2-6 3.2V8.8z',
    changeGenre: 'M8 17.5V7l7-1.5M8 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM14 9l4 3.5-4 3.5M18 9l4 3.5-4 3.5',
    browser: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
    appWindow: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6zM4 9h16'
  } as const

  export type IconName = keyof typeof PATHS
  const FILLED = new Set<IconName>(['play', 'pause', 'next', 'previous', 'nowPlaying', 'albums'])
</script>

<script lang="ts">
  let { name, size = 20, class: className = '' }: { name: IconName; size?: number; class?: string } = $props()
  const filled = $derived(FILLED.has(name))
</script>

<svg
  class="icon {className}"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  aria-hidden="true"
  fill={filled ? 'currentColor' : 'none'}
  stroke={filled ? 'none' : 'currentColor'}
  stroke-width="1.8"
  stroke-linecap="round"
  stroke-linejoin="round"
  fill-rule="evenodd"
>
  <path d={PATHS[name]} />
</svg>

<style>
  .icon {
    display: block;
    flex: none;
  }
</style>
