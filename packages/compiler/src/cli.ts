#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compile } from './compiler/index'
import { serve } from './cli/serve'
import { compileFileToIR, printDiagnostics, readDataFile } from './cli/v05'
import { irToDart } from './v05/dart'

function printHelp(): void {
  console.log(`jotl — compile JOTL

Usage:
  jotl compile <input.jot> [options]
  jotl check <input.jot> [--data <file.json> | --template] [--json]
  jotl serve <input.jot> [options]   (alias: server)

compile options:
  -o, --output <file>   Write the result to this file (default: stdout)
  -t, --target <name>   html (default; JOTL v0.4), ir (JOTL v0.5 JSON IR) or
                        flutter-dart (JOTL v0.5: a Dart widget embedding the IR,
                        rendered with package:jotl_flutter)
  --data <file.json>    Render with this data: references, {expressions},
                        ~ for and ~ if are resolved (ir and flutter-dart)

check (JOTL v0.5):
  Reports diagnostics and exits with 1 when there are errors.
  --data <file.json>    Check the document rendered with this data
  --template            Check a server template without data
  --json                Print diagnostics as a JSON array on stdout

The v0.5 commands read the nearest jotl.config.jot above the input file.

serve options:
  --host <addr>         Bind address (default: 127.0.0.1)
  --port <n>            Port (default: 3847)
  --open                Open the preview in your default browser

Global:
  -h, --help            Show this help

Examples:
  jotl compile page.jot -o page.html
  jotl compile screen.jot --target ir -o screen.ir.json
  jotl compile screen.jot --target ir --data screen.data.json
  jotl compile screen.jot --target flutter-dart -o lib/screen.jot.dart
  jotl check screen.jot --json
  jotl serve page.jot --open
`)
}

function main(): void {
  const argv = process.argv.slice(2)
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help') {
    printHelp()
    process.exit(argv.length === 0 ? 1 : 0)
  }

  const command = argv[0]
  if (command === 'serve' || command === 'server') {
    runServe(argv.slice(1))
    return
  }
  if (command === 'check') {
    runCheck(argv.slice(1))
    return
  }
  if (command !== 'compile') {
    console.error(`Unknown command: ${command}`)
    printHelp()
    process.exit(1)
  }

  const inputPath = argv[1]
  if (!inputPath) {
    console.error('Missing input file.')
    printHelp()
    process.exit(1)
  }

  let outPath: string | undefined
  let target = 'html'
  let data: unknown
  let dataName: string | undefined
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i] ?? ''
    if (arg === '-o' || arg === '--output') {
      outPath = argv[i + 1]
      i += 1
      continue
    }
    if (arg === '-t' || arg === '--target') {
      target = argv[i + 1] ?? ''
      i += 1
      continue
    }
    if (arg === '--data') {
      dataName = argv[i + 1] ?? ''
      data = readDataFile(dataName)
      i += 1
      continue
    }
    if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`)
      process.exit(1)
    }
  }

  let output: string
  if (data !== undefined && target === 'html') {
    console.error('--data needs --target ir or --target flutter-dart.')
    process.exit(1)
  }
  if (target === 'html') {
    const abs = resolve(process.cwd(), inputPath)
    output = compile(readFileSync(abs, 'utf8'))
  } else if (target === 'ir') {
    const result = compileFileToIR(inputPath, { data })
    printDiagnostics(result, inputPath)
    if (!result.ir) process.exit(1)
    output = JSON.stringify(result.ir, null, 2) + '\n'
  } else if (target === 'flutter-dart') {
    const result = compileFileToIR(inputPath, { data })
    printDiagnostics(result, inputPath)
    if (!result.ir) process.exit(1)
    output = irToDart(result.ir, { sourceName: inputPath, dataName })
  } else {
    console.error(`Unknown target: ${target} (expected html, ir or flutter-dart)`)
    process.exit(1)
  }

  if (outPath) {
    writeFileSync(resolve(process.cwd(), outPath), output, 'utf8')
  } else {
    process.stdout.write(output)
    if (!output.endsWith('\n')) process.stdout.write('\n')
  }
}

function runCheck(args: string[]): void {
  let inputPath: string | undefined
  let json = false
  let template = false
  let data: unknown
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (arg === '--json') json = true
    else if (arg === '--template') template = true
    else if (arg === '--data') {
      data = readDataFile(args[i + 1] ?? '')
      i += 1
    } else if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`)
      process.exit(1)
    } else inputPath ??= arg
  }
  if (!inputPath) {
    console.error('Missing input file for check.')
    process.exit(1)
  }
  const result = compileFileToIR(inputPath, { data, template })
  if (json) process.stdout.write(JSON.stringify(result.diagnostics, null, 2) + '\n')
  else if (result.diagnostics.length === 0) console.log(`${inputPath}: no problems`)
  else printDiagnostics(result, inputPath)
  process.exit(result.diagnostics.some((d) => d.severity === 'error') ? 1 : 0)
}

function runServe(args: string[]): void {
  const inputPath = args[0]
  if (!inputPath) {
    console.error('Missing input file for serve.')
    printHelp()
    process.exit(1)
  }

  let host = '127.0.0.1'
  let port = 3847
  let open = false

  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (arg === '--host') {
      host = args[i + 1] ?? host
      i += 1
      continue
    }
    if (arg === '--port') {
      const raw = args[i + 1]
      if (raw === undefined) {
        console.error('Missing value for --port')
        process.exit(1)
      }
      const parsed = Number(raw)
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        console.error('Invalid --port')
        process.exit(1)
      }
      port = parsed
      i += 1
      continue
    }
    if (arg === '--open') {
      open = true
      continue
    }
    if (arg === '-h' || arg === '--help') {
      printHelp()
      process.exit(0)
    }
    if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`)
      process.exit(1)
    }
  }

  serve(inputPath, { host, port, open })
}

main()
