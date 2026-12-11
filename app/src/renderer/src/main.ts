// Must run before Svelte state singletons load so browser-handoff storage applies on frame 0.
import './lib/engine/handoff'
import { mount } from 'svelte'
import './lib/themes'
import App from './App.svelte'

const target = document.getElementById('app')
if (!target) throw new Error('#app element missing')

export default mount(App, { target })
