// Exports the storefront as a static release (spec/PROTOCOL.md §8): every
// screen rendered once with the shop's data into files any static host can
// serve. An app with JotlLocalClient syncs them, so the shop's screens change
// with a deploy and no server runs at request time.
//
//   npm run build                                  # at the repository root, once
//   node examples/server/release.mjs [out-folder]  # default examples/server/release
//
// The release is a snapshot: the cart is empty and @post actions (add to cart,
// checkout) have no handler on the device yet, so the app reports them as
// failed. Screens that change per shopper belong on a server.
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJotlServer, exportRelease, writeRelease } from 'jotlang-server'
import { cataloguePaths, createStore } from './store.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const out = resolve(process.argv[2] ?? join(here, 'release'))

const store = createStore()
const jotl = createJotlServer({ screens: join(here, 'screens'), load: store.load })
try {
  const release = await exportRelease(jotl, { paths: cataloguePaths() })
  await writeRelease(out, release)
  console.log(`Release ${release.manifest.release}: ${Object.keys(release.manifest.screens).length} screens in ${out}`)
  for (const route of release.skipped) console.log(`  not included: ${route} (it depends on the shopper)`)
} finally {
  await jotl.close()
}
