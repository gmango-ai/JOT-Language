// The language report across everyone: `npm run report` (or `node report.mjs
// --json`). Reads each person's logged writes and responses under DATA_DIR and
// prints first-try validity, retry recovery, the diagnostics the model hits most
// with an example message for each, and token use.
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { summarize } from './stats.mjs'
import { createStore } from './store.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const store = createStore(resolve(process.env.DATA_DIR ?? join(here, 'data')))
const people = await store.listUsers()
const all = { tools: [], responses: [] }
const rows = []
for (const id of people) {
  const [tools, responses] = await Promise.all([store.readLog(id, 'tools'), store.readLog(id, 'responses')])
  all.tools.push(...tools)
  all.responses.push(...responses)
  rows.push({ id, ...summarize(tools, responses) })
}
const total = summarize(all.tools, all.responses)

// One example message per error code, to see what the model got wrong.
const examples = {}
for (const t of all.tools) {
  if (t.tool !== 'write_screen' || t.ok) continue
  for (const d of t.diagnostics ?? []) if (d.severity === 'error' && !examples[d.code]) examples[d.code] = d.message
}

if (process.argv.includes('--json')) {
  delete total.recent
  for (const r of rows) delete r.recent
  console.log(JSON.stringify({ total, people: rows, examples }, null, 2))
} else {
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–')
  console.log(`# JOTL language report\n\n${people.length} ${people.length === 1 ? "person" : "people"}, ${total.writes} screen writes, ${total.responses} model responses.\n`)
  console.log(`| | First try valid | Retries that compiled | Gave up | Saved | Chars per screen |`)
  console.log(`|---|---|---|---|---|---|`)
  for (const r of [...rows, { id: '**All**', ...total }]) {
    console.log(`| ${r.id} | ${pct(r.firstTryOk, r.firstTry)} (${r.firstTryOk}/${r.firstTry}) | ${pct(r.retriesOk, r.retries)} (${r.retriesOk}/${r.retries}) | ${r.gaveUp} | ${r.saved} | ${r.avgChars || '–'} |`)
  }
  console.log(`\n## Diagnostics the model hit\n`)
  if (!total.errorCodes.length) console.log('None yet.')
  for (const [code, n] of total.errorCodes) console.log(`- \`${code}\` × ${n}: ${examples[code] ?? ''}`)
  console.log(`\n## Tokens\n`)
  console.log(`Input ${total.inputTokens} (${pct(total.cachedTokens, total.inputTokens)} cached), output ${total.outputTokens} (${total.outputAudioTokens} audio).`)
}
