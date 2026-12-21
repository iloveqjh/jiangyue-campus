import { register } from 'node:module'

// Use the project's existing compiler for the real TS repository graph, including
// Vite-style extensionless imports and parameter properties. No test dependency.
register('./typescript-loader.mjs', import.meta.url)
