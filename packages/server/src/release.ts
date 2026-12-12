/**
 * Static releases (spec/PROTOCOL.md §8, D47): every screen rendered once, data
 * loaders included, into files any static host serves (a CDN, GitHub Pages, a
 * bucket). Apps that serve screens on the device (`JotlLocalClient` and
 * `JotlPublishedScreens` in jotl_flutter) sync them, so changing a screen is
 * a deploy, not an app release, and needs no server at runtime.
 *
 *   manifest.json            {"jotl": "0.5", "release": "…", "screens": {"/": "screens/<hash>.json"}}
 *   screens/<hash>.json      one screen's IR, named after its contents
 */
import { IR_VERSION } from 'jotlang/v05'
import { isLocalPath } from './protocol'
import type { JotlServer } from './server'

export interface ReleaseOptions {
  /**
   * Paths to render for routes with parameters, e.g. `["/products/tote"]`.
   * Routes without parameters are always included.
   */
  paths?: string[]
}

export interface ReleaseManifest {
  /** The IR version of every screen in the release. */
  jotl: string
  /** Changes whenever any screen does; the same screens give the same id. */
  release: string
  /** Path → screen file, relative to the manifest. */
  screens: Record<string, string>
}

export interface Release {
  manifest: ReleaseManifest
  /** Every file of the release by its path in the release folder, `manifest.json` included. */
  files: Record<string, string>
  /** Routes with parameters that no path in `options.paths` matched, so they are not in the release. */
  skipped: string[]
}

const hex = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const isScreenPath = (path: string) => isLocalPath(path) && path !== '/_jotl' && !path.startsWith('/_jotl/') && !/[?#]/.test(path)

/**
 * Renders every screen of `server` into a static release. Throws when a
 * screen does not compile (a `JotlRenderError` with its diagnostics) or a
 * loader answers with something other than data, so a broken screen never
 * ships.
 */
export async function exportRelease(server: JotlServer, options: ReleaseOptions = {}): Promise<Release> {
  const routes = await server.routes()
  const fixed = routes.filter((r) => !r.split('/').some((s) => s.startsWith(':')))
  const paths = [...new Set([...fixed, ...(options.paths ?? [])])].sort()
  for (const path of paths) if (!isScreenPath(path)) throw new Error(`"${path}" is not a screen path: it starts with "/" and has no query.`)

  const files: Record<string, string> = {}
  const screens: Record<string, string> = {}
  for (const path of paths) {
    const response = await server.screen(path)
    if (response.status !== 200) throw new Error(`${path}: the loader answered ${response.status} instead of data.`)
    const body = await response.text()
    const file = `screens/${(await hex(body)).slice(0, 20)}.json`
    files[file] = body
    screens[path] = file
  }

  // A route with parameters is in the release when some path has its shape.
  const covers = (pattern: string, path: string) => {
    const want = pattern.split('/')
    const have = path.split('/')
    return want.length === have.length && want.every((w, i) => (w.startsWith(':') ? have[i] !== '' : w === have[i]))
  }
  const skipped = routes.filter((r) => r.includes('/:') && !paths.some((p) => covers(r, p)))

  const release = (await hex(JSON.stringify(screens))).slice(0, 12)
  const manifest: ReleaseManifest = { jotl: IR_VERSION, release, screens }
  files['manifest.json'] = `${JSON.stringify(manifest, null, 2)}\n`
  return { manifest, files, skipped }
}

/**
 * Writes a release into `dir` (Node, Bun, Deno). Screen files from earlier
 * releases are kept, so an app that is still downloading an older release can
 * finish; `manifest.json` is written last.
 */
export async function writeRelease(dir: string, release: Release): Promise<void> {
  const [fs, path] = await Promise.all([import('node:fs/promises'), import('node:path')])
  const write = async (name: string, text: string) => {
    const file = path.join(dir, ...name.split('/'))
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, text)
  }
  for (const [name, text] of Object.entries(release.files)) if (name !== 'manifest.json') await write(name, text)
  await write('manifest.json', release.files['manifest.json'] as string)
}
