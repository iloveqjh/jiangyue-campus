import manifest from '../manifest.json' with { type: 'json' }

export const appVersionStamp = `${manifest.versionCode}:${manifest.versionName}`
