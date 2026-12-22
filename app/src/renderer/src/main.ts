import './lib/engine/handoff'
import { mount } from 'svelte'
import './lib/themes'
import App from './App.svelte'

const target = document.getElementById('app')
if (!target) throw new Error('#app element missing')

export default mount(App, { target })
