import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { withPhoneCsp } from './vite.mobile.config'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  plugins: [
    svelte(),
    { name: 'mplay3r-web-csp', transformIndexHtml: withPhoneCsp }
  ],
  server: { port: 5180, strictPort: true }
})
