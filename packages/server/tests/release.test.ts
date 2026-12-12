import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli-main'
import { JotlRenderError, createJotlServer, exportRelease, writeRelease } from '../src/index'

const doc = (...lines: string[]) => ['>> document:', ...lines.map((l) => `  ${l}`), '<< document', ''].join('\n')
const temp: string[] = []
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'jotl-release-'))
  temp.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true })
})

const products: Record<string, { name: string }> = { tote: { name: 'Canvas tote' }, mug: { name: 'Stoneware mug' } }
const shop = (home = 'Home') =>
  createJotlServer({
    screens: {
      '/': doc(`> text: ${home} <`),
      '/about': doc('> text: About us <'),
      '/products/:id': doc('> heading.1: &product.name <'),
      '/orders/:id': doc('> text: Order &id <'),
    },
    load: { '/products/:id': ({ params }) => ({ product: products[params.id as string] }) },
  })

describe('exportRelease', () => {
  it('renders every fixed route, and routes with parameters for the paths given', async () => {
    const release = await exportRelease(shop(), { paths: ['/products/tote', '/products/mug'] })
    expect(Object.keys(release.manifest.screens)).toEqual(['/', '/about', '/products/mug', '/products/tote'])
    expect(release.manifest.jotl).toBe('0.5')
    expect(release.skipped).toEqual(['/orders/:id'])
    const tote = JSON.parse(release.files[release.manifest.screens['/products/tote'] as string] as string)
    expect(tote.children[0].content).toEqual(['Canvas tote'])
    expect(JSON.parse(release.files['manifest.json'] as string)).toEqual(release.manifest)
  })

  it('names files after their contents, and the release after its screens', async () => {
    const a = await exportRelease(shop())
    const b = await exportRelease(shop())
    expect(b.manifest).toEqual(a.manifest)
    for (const file of Object.values(a.manifest.screens)) expect(file).toMatch(/^screens\/[0-9a-f]{20}\.json$/)

    const c = await exportRelease(shop('Home, new'))
    expect(c.manifest.release).not.toBe(a.manifest.release)
    expect(c.manifest.screens['/about']).toBe(a.manifest.screens['/about'])
    expect(c.manifest.screens['/']).not.toBe(a.manifest.screens['/'])
  })

  it('fails when a screen does not compile, so a broken screen never ships', async () => {
    const server = createJotlServer({ screens: { '/': doc('> text: Fine <'), '/broken': doc('> blink: oops <') } })
    await expect(exportRelease(server)).rejects.toBeInstanceOf(JotlRenderError)
  })

  it('fails when a loader answers with a response instead of data', async () => {
    const server = createJotlServer({ screens: { '/': doc('> text: &x <') }, load: { '/': () => new Response(null, { status: 302, headers: { location: '/login' } }) } })
    await expect(exportRelease(server)).rejects.toThrow('the loader answered 302')
  })

  it('rejects paths a screen cannot have', async () => {
    await expect(exportRelease(shop(), { paths: ['/products/tote?x=1'] })).rejects.toThrow('not a screen path')
    await expect(exportRelease(shop(), { paths: ['/nowhere'] })).rejects.toThrow('no screen has this route')
  })
})

describe('writeRelease', () => {
  it('writes the release and keeps the files of earlier ones', async () => {
    const dir = tempDir()
    const first = await exportRelease(shop())
    await writeRelease(dir, first)
    const second = await exportRelease(shop('Home, new'))
    await writeRelease(dir, second)
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))).toEqual(second.manifest)
    const files = readdirSync(join(dir, 'screens'))
    expect(files).toContain((first.manifest.screens['/'] as string).replace('screens/', ''))
    expect(files).toContain((second.manifest.screens['/'] as string).replace('screens/', ''))
  })
})

describe('jotlang-server export', () => {
  const run = async (...argv: string[]) => {
    const lines: string[] = []
    const code = await runCli(argv, { log: (m) => lines.push(m), error: (m) => lines.push(m) })
    return { code, text: lines.join('\n') }
  }

  it('exports a folder of screens', async () => {
    const screens = tempDir()
    mkdirSync(join(screens, 'notes'))
    writeFileSync(join(screens, 'index.jot'), doc('> text: Home <'))
    writeFileSync(join(screens, 'notes', 'index.jot'), doc('> text: Notes <'))
    const out = join(tempDir(), 'release')
    const { code, text } = await run('export', screens, out)
    expect(code).toBe(0)
    expect(text).toMatch(/^Release [0-9a-f]{12}: 2 screens/)
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
    expect(Object.keys(manifest.screens)).toEqual(['/', '/notes'])
  })

  it('warns about routes it skipped and fails on screens with errors', async () => {
    const screens = tempDir()
    writeFileSync(join(screens, 'index.jot'), doc('> text: Home <'))
    writeFileSync(join(screens, '[id].jot'), doc('> text: &id <'))
    expect((await run('export', screens, join(tempDir(), 'out'))).text).toContain('skipped /:id')

    writeFileSync(join(screens, 'index.jot'), doc('> blink: oops <'))
    const failed = await run('export', screens, join(tempDir(), 'out'))
    expect(failed.code).toBe(1)
    expect(failed.text).toContain('blink')
  })

  it('explains its usage', async () => {
    expect((await run()).code).toBe(0)
    expect((await run('export', 'only-one')).code).toBe(2)
    expect((await run('serve')).text).toContain('Usage: jotlang-server export')
  })
})
