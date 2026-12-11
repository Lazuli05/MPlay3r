// Builds the UI for the Android app (../mobile) into ../mobile/www.
// The DJ's analysis module (../mobile/djwasm, WebAssembly) is copied beside it.
import { resolve } from 'node:path'
import { copyFileSync, existsSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'

const outDir = resolve(__dirname, '../mobile/www')
const wasm = resolve(__dirname, '../mobile/djwasm/target/wasm32-unknown-unknown/release/mplay3r_djwasm.wasm')

// The phone loads covers and talks to library servers by address, and runs WebAssembly.
export const PHONE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  'img-src * data: blob:',
  'connect-src *',
  "font-src 'self' data:"
].join('; ')

function phonePage(): Plugin {
  return {
    name: 'mplay3r-phone-page',
    transformIndexHtml(html) {
      return html
        .replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, `<meta http-equiv="Content-Security-Policy" content="${PHONE_CSP}" />`)
        // No pinch zoom in the app, and a dark status bar while it loads.
        .replace('viewport-fit=cover" />', 'viewport-fit=cover, user-scalable=no" />\n    <meta name="theme-color" content="#0d0f14" />')
    },
    writeBundle() {
      if (!existsSync(wasm)) {
        throw new Error(`DJ analysis module missing: ${wasm}\nBuild it with: cargo build --release --target wasm32-unknown-unknown --manifest-path ../mobile/djwasm/Cargo.toml`)
      }
      copyFileSync(wasm, resolve(outDir, 'djwasm.wasm'))
    }
  }
}

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  plugins: [svelte(), phonePage()],
  worker: { format: 'es' },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'chrome120',
    chunkSizeWarningLimit: 2000
  }
})
