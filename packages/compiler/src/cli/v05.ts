import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { type CompileIRResult, compileToIR, formatDiagnostic } from '../v05/index'

/** Nearest `jotl.config.jot`, walking up from the source file's directory (D15). */
export function findProjectConfig(sourcePath: string): string | undefined {
  let dir = dirname(resolve(sourcePath))
  while (true) {
    const candidate = join(dir, 'jotl.config.jot')
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

export function compileFileToIR(inputPath: string): CompileIRResult {
  const abs = resolve(process.cwd(), inputPath)
  const source = readFileSync(abs, 'utf8')
  const configPath = findProjectConfig(abs)
  return compileToIR(source, configPath ? { projectConfig: readFileSync(configPath, 'utf8'), projectConfigPath: relative(process.cwd(), configPath) } : {})
}

export function printDiagnostics(result: CompileIRResult, inputPath: string): void {
  for (const d of result.diagnostics) console.error(formatDiagnostic(d, inputPath))
}
