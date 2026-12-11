// Runs just the UI in a normal browser, with the demo engine, for design work.
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { PHONE_CSP } from './vite.mobile.config'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  plugins: [
    svelte(),
    // The phone's rules, so library servers can be tried from here too.
    {
      name: 'mplay3r-web-csp',
      transformIndexHtml: (html) =>
        html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, `<meta http-equiv="Content-Security-Policy" content="${PHONE_CSP}" />`)
    }
  ],
  server: { port: 5180, strictPort: true }
})
