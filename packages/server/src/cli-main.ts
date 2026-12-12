/**
 * The command line of jotlang-server (bin: `src/cli.ts`).
 *
 * `jotlang-server export <screens> <out>` renders a folder of screens into a
 * static release (spec/PROTOCOL.md §8) for a CDN or git host. It has no data
 * loaders, so it exports the routes without parameters; for data, or pages of
 * a route such as `/products/:id`, call `exportRelease(server, { paths })`
 * from a script with your loaders.
 */
import { exportRelease, writeRelease } from './release'
import { JotlRenderError, createJotlServer } from './server'

const USAGE = `Usage: jotlang-server export <screens-folder> <out-folder>

Renders every screen without parameters into <out-folder>/manifest.json and
<out-folder>/screens/, ready for a static host. For data loaders or routes
with parameters, call exportRelease(server, { paths }) from a script.`

export interface CliOutput {
  log(message: string): void
  error(message: string): void
}

/** Runs the command line; returns the exit code. */
export async function runCli(argv: string[], io: CliOutput = console): Promise<number> {
  const [command, ...rest] = argv
  if (command !== 'export') {
    io.error(USAGE)
    return command === undefined || command === '--help' || command === '-h' ? 0 : 2
  }
  const [screens, out] = rest
  if (screens === undefined || out === undefined || rest.length > 2) {
    io.error(USAGE)
    return 2
  }

  const server = createJotlServer({ screens })
  try {
    const release = await exportRelease(server)
    await writeRelease(out, release)
    const count = Object.keys(release.manifest.screens).length
    io.log(`Release ${release.manifest.release}: ${count} screen${count === 1 ? '' : 's'} in ${out}`)
    for (const [path, file] of Object.entries(release.manifest.screens)) io.log(`  ${path} → ${file}`)
    for (const route of release.skipped) io.error(`  skipped ${route}: routes with parameters need data; export them with exportRelease(server, { paths })`)
    return 0
  } catch (error) {
    io.error(error instanceof JotlRenderError ? error.message : `Export failed: ${error instanceof Error ? error.message : error}`)
    return 1
  } finally {
    await server.close()
  }
}
