import './lib/engine/handoff'
import { mount } from 'svelte'
import '@fontsource-variable/manrope'
import './lib/themes/base.css'
import './lib/themes/glass.css'
import App from './App.svelte'

const target = document.getElementById('app')
if (!target) throw new Error('#app element missing')

export default mount(App, { target })
