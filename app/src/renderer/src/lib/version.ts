// The app's version, read from package.json at build time (only this field
// ends up in the bundle), so Settings always shows the release you're on.
import { version } from '../../../../package.json'

export const APP_VERSION: string = version
