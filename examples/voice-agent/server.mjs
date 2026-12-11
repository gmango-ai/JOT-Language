// JOT voice agent: talk to OpenAI's Realtime model, which writes each person's
// JOTL screens; jotlang-server serves them to the Flutter app with live reload.
//
//   npm run build                          # at the repository root, once
//   cd examples/voice-agent && npm install
//   OPENAI_API_KEY=sk-... node server.mjs  # http://localhost:8787
//
// Environment: OPENAI_API_KEY (voice; without it the console still edits and
// previews screens), PORT (8787), HOST (127.0.0.1; 0.0.0.0 for phones on the
// same network), DATA_DIR (./data), OPENAI_REALTIME_MODEL (gpt-realtime-2.1),
// OPENAI_REALTIME_VOICE (marin), OPENAI_REALTIME_REASONING (low; "none" to omit),
// OPENAI_TRANSCRIBE_MODEL (gpt-4o-mini-transcribe).
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { toNodeHandler } from 'jotlang-server'
import OpenAI from 'openai'
import { createApp } from './app.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const port = Number(process.env.PORT ?? 8787)
const host = process.env.HOST ?? '127.0.0.1'

const app = createApp({
  dataDir: resolve(process.env.DATA_DIR ?? join(here, 'data')),
  openai: process.env.OPENAI_API_KEY ? new OpenAI() : undefined,
  model: process.env.OPENAI_REALTIME_MODEL ?? 'gpt-realtime-2.1',
  voice: process.env.OPENAI_REALTIME_VOICE ?? 'marin',
  reasoning: process.env.OPENAI_REALTIME_REASONING ?? 'low',
  transcribe: process.env.OPENAI_TRANSCRIBE_MODEL ?? 'gpt-4o-mini-transcribe',
})

createServer(toNodeHandler(app.handle, { maxBodyBytes: 512 * 1024 })).listen(port, host, () => {
  console.log(`JOT voice agent on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`)
  if (!process.env.OPENAI_API_KEY) console.log('  OPENAI_API_KEY is not set: voice is off; the console still edits and previews screens.')
  console.log(`  app server for one person:      http://${host}:${port}/u/<id>/jotl`)
  console.log(`  app server for the console pick: http://${host}:${port}/jotl`)
  if (host === '0.0.0.0' || host === '::') {
    for (const a of Object.values(networkInterfaces()).flat()) {
      if (a && a.family === 'IPv4' && !a.internal) console.log(`  on this network: http://${a.address}:${port}/u/<id>/jotl`)
    }
  }
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await app.close()
    process.exit(0)
  })
}
