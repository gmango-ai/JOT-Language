import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createApp } from '../app.mjs'
import { EXAMPLE_SCREEN } from '../reference.mjs'

const BROKEN = EXAMPLE_SCREEN.replace('> section [gap=sm pad=md]:', '> section [gap=sm pad=md]:\n    > blink: hi <')
const ORIGIN = 'http://localhost:8787'
let dir, app, minted
const fakeOpenAI = {
  realtime: {
    clientSecrets: {
      create: async (params) => {
        minted.push(params)
        return { value: 'ek_test', expires_at: 123, session: {} }
      },
    },
  },
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jot-voice-app-'))
  minted = []
  app = createApp({ dataDir: dir, openai: fakeOpenAI })
})
after(async () => {
  await app.close()
  await rm(dir, { recursive: true, force: true })
})

async function call(method, path, { body, headers } = {}) {
  const response = await app.handle(
    new Request(ORIGIN + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }),
  )
  const text = await response.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: response.status, headers: response.headers, json, text }
}
const ir = (path, headers = {}) => call('GET', path, { headers: { 'JOTL-Accept': '0.5', ...headers } })

test('people are created with a starter screen; ids are checked', async () => {
  assert.equal((await call('POST', '/api/users', { body: { id: 'Not Valid' } })).status, 400)
  const ana = await call('POST', '/api/users', { body: { id: 'ana' } })
  assert.equal(ana.status, 200)
  assert.deepEqual(ana.json.screens.map((s) => s.path), ['/'])
  await call('POST', '/api/users', { body: { id: 'ben' } })
  assert.deepEqual((await call('GET', '/api/users')).json.users, ['ana', 'ben'])
})

test('each person has their own app server with live reload', async () => {
  const home = await ir('/u/ana/jotl/')
  assert.equal(home.status, 200)
  assert.equal(home.json.jotl, '0.5')
  assert.equal(home.json.meta.title, 'Welcome')
  assert.match(home.headers.get('jotl-live'), /^\/u\/ana\/jotl\/_jotl\/changes\?since=/)
  assert.equal(home.headers.get('access-control-allow-origin'), '*')
  assert.equal((await ir('/u/nobody/jotl/')).status, 404)
})

test("one person's screens never reach another person", async () => {
  assert.equal((await call('PUT', '/api/u/ana/screen', { body: { path: '/walks', source: EXAMPLE_SCREEN } })).status, 200)
  assert.equal((await ir('/u/ana/jotl/walks')).status, 200)
  assert.equal((await ir('/u/ben/jotl/walks')).status, 404)
})

test('/jotl serves the person picked in the console, or the X-Jotl-User header', async () => {
  assert.equal((await ir('/jotl/')).status, 404)
  assert.equal((await call('POST', '/api/active', { body: { id: 'nobody' } })).status, 404)
  assert.equal((await call('POST', '/api/active', { body: { id: 'ana' } })).json.active, 'ana')
  const walks = await ir('/jotl/walks')
  assert.equal(walks.status, 200)
  assert.match(walks.headers.get('jotl-live'), /^\/jotl\/_jotl\/changes/)
  assert.equal((await ir('/jotl/walks', { 'X-Jotl-User': 'ben' })).status, 404)
})

test('a write wakes the app that is waiting for changes', async () => {
  const live = (await ir('/u/ben/jotl/')).headers.get('jotl-live')
  const waiting = app.handle(new Request(ORIGIN + live))
  const tooEarly = await Promise.race([waiting.then(() => 'resolved'), new Promise((r) => setTimeout(() => r('waiting'), 150))])
  assert.equal(tooEarly, 'waiting')
  await call('PUT', '/api/u/ben/screen', { body: { path: '/', source: EXAMPLE_SCREEN } })
  const response = await Promise.race([waiting, new Promise((_, reject) => setTimeout(() => reject(new Error('no change event')), 3000))])
  assert.equal(response.status, 200)
})

test('hand edits are compiled first: errors come back as diagnostics and nothing is saved', async () => {
  const bad = await call('PUT', '/api/u/ana/screen', { body: { path: '/walks', source: BROKEN } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.diagnostics[0].code, 'unknown-tag')
  assert.match(bad.json.text, /blink/)
  assert.equal((await ir('/u/ana/jotl/walks')).json.meta.title, 'Today')
  assert.equal((await call('PUT', '/api/u/ana/screen', { body: { path: '/../../x', source: EXAMPLE_SCREEN } })).status, 400)
})

test('a session is minted with the person in the instructions; the key never leaves the server', async () => {
  await call('POST', '/api/u/ana/chat', { body: { role: 'user', text: 'I walk my dog twice a day.' } })
  const response = await call('POST', '/api/u/ana/session')
  assert.equal(response.status, 200)
  assert.equal(response.json.value, 'ek_test')
  assert.ok(response.json.sessionId)
  const { expires_after, session } = minted.at(-1)
  assert.deepEqual(expires_after, { anchor: 'created_at', seconds: 600 })
  assert.equal(session.type, 'realtime')
  assert.equal(session.model, 'gpt-realtime-2.1')
  assert.deepEqual(session.reasoning, { effort: 'low' })
  assert.equal(session.audio.input.turn_detection.type, 'semantic_vad')
  assert.deepEqual(session.tools.map((t) => t.name), ['write_screen', 'read_screen', 'list_screens', 'delete_screen', 'undo', 'remember', 'forget'])
  assert.match(session.instructions, /<screen path="\/walks">/)
  assert.match(session.instructions, /Them: I walk my dog twice a day\./)
})

test('reasoning effort is only sent to reasoning models', async () => {
  const other = createApp({ dataDir: dir, openai: fakeOpenAI, model: 'gpt-realtime' })
  await other.handle(new Request(`${ORIGIN}/api/u/ana/session`, { method: 'POST' }))
  assert.equal(minted.at(-1).session.reasoning, undefined)
  await other.close()
})

test('tool calls need a session of the same person', async () => {
  const { sessionId } = (await call('POST', '/api/u/ana/session')).json
  const tool = (person, body) => call('POST', `/api/u/${person}/tool`, { body })
  assert.equal((await tool('ana', { sessionId: 'forged', name: 'list_screens', arguments: '{}' })).status, 403)
  assert.equal((await tool('ben', { sessionId, name: 'list_screens', arguments: '{}' })).status, 403)

  const invalid = await tool('ana', { sessionId, name: 'write_screen', arguments: '{"path": "/x", "sour' })
  assert.equal(JSON.parse(invalid.json.output).ok, false)

  const bad = await tool('ana', { sessionId, name: 'write_screen', arguments: JSON.stringify({ path: '/plan', source: BROKEN }), callId: 'c1' })
  assert.equal(JSON.parse(bad.json.output).saved, false)
  const good = await tool('ana', { sessionId, name: 'write_screen', arguments: JSON.stringify({ path: '/plan', source: EXAMPLE_SCREEN }), callId: 'c2' })
  assert.equal(JSON.parse(good.json.output).saved, '/plan')
  assert.equal((await ir('/u/ana/jotl/plan')).status, 200)

  await call('POST', '/api/u/ana/usage', { body: { sessionId, responseId: 'r1', usage: { input_tokens: 100, output_tokens: 20, input_token_details: { cached_tokens: 50 } } } })
  const stats = (await call('GET', '/api/u/ana/stats')).json
  assert.equal(stats.firstTry, 1)
  assert.equal(stats.firstTryOk, 0)
  assert.equal(stats.retriesOk, 1)
  assert.deepEqual(stats.errorCodes, [['unknown-tag', 1]])
  assert.equal(stats.cachedTokens, 50)
  assert.deepEqual(stats.recent.map((w) => [w.path, w.attempt, w.ok]), [['/plan', 2, true], ['/plan', 1, false]])
})

test('undo and facts from the console', async () => {
  assert.equal((await call('POST', '/api/u/ana/undo', { body: { path: '/plan' } })).json.path, '/plan')
  assert.equal((await ir('/u/ana/jotl/plan')).status, 404)
  assert.equal((await call('DELETE', '/api/u/ana/facts/nope')).status, 404)
})

test('without a key, voice is off and sessions are refused', async () => {
  const keyless = createApp({ dataDir: dir })
  const config = await (await keyless.handle(new Request(`${ORIGIN}/api/config`))).json()
  assert.equal(config.voice, false)
  assert.equal((await keyless.handle(new Request(`${ORIGIN}/api/u/ana/session`, { method: 'POST' }))).status, 503)
  await keyless.close()
})

test('the console is served and paths cannot leave public/', async () => {
  const page = await call('GET', '/')
  assert.equal(page.status, 200)
  assert.match(page.text, /JOT voice studio/)
  for (const path of ['/../app.mjs', '/%2e%2e/app.mjs', '/..%2fapp.mjs', '/%2e%2e%2f%2e%2e%2fpackage.json']) {
    assert.equal((await call('GET', path)).status, 404, path)
  }
})
