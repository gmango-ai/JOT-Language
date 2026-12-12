// The jotlang-server command; see cli-main.ts.
import { runCli } from './cli-main'

process.exitCode = await runCli(process.argv.slice(2))
