import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { EXAMPLE_SCREEN } from '../reference.mjs'
import { createStore, fileForPath } from '../store.mjs'
import { runTool } from '../tools.mjs'

const BROKEN = EXAMPLE_SCREEN.replace('> section [gap=sm pad=md]:', '> section [gap=sm pad=md]:\n    > blink: hi <')
let dir, store
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jot-voice-'))
  store = createStore(dir)
  await store.ensureUser('ana')
})
after(() => rm(dir, { recursive: true, force: true }))

const call = (name, args, session = {}) => {
  let notified = 0
  return runTool({ store, userId: 'ana', session, name, args, notify: () => notified++ }).then((r) => ({ ...r, result: JSON.parse(r.output), notified }))
}

test('paths map to files and reject anything else', () => {
  assert.equal(fileForPath('/'), 'index.jot')
  assert.equal(fileForPath('/walks'), 'walks.jot')
  assert.equal(fileForPath('/a/b'), 'a/b.jot')
  for (const bad of ['walks', '/../x', '/Walks', '/a/b/c/d', '/index', '/a//b', '/a b']) assert.equal(fileForPath(bad), null, bad)
})

test('a screen with errors is not saved; the model gets diagnostics and a try count', async () => {
  const session = {}
  const first = await call('write_screen', { path: '/walks', source: BROKEN }, session)
  assert.equal(first.result.ok, false)
  assert.equal(first.result.saved, false)
  assert.match(first.result.diagnostics, /unknown-tag/)
  assert.match(first.result.diagnostics, /36 \| +> blink: hi </)
  assert.match(first.result.diagnostics, /hint: Did you mean `link`/)
  assert.equal(first.event.attempt, 1)
  assert.deepEqual(first.event.codes, ['unknown-tag'])
  assert.equal(first.notified, 0)
  assert.equal(await store.readScreen('ana', '/walks'), null)

  await call('write_screen', { path: '/walks', source: BROKEN }, session)
  const third = await call('write_screen', { path: '/walks', source: BROKEN }, session)
  assert.equal(third.event.attempt, 3)
  assert.match(third.result.next, /third failed try/)
})

test('a valid screen is saved, the app is notified and the try count resets', async () => {
  const session = { 'fails:/walks': 1 }
  const { result, event, notified } = await call('write_screen', { path: '/walks', source: EXAMPLE_SCREEN }, session)
  assert.equal(result.ok, true)
  assert.equal(result.saved, '/walks')
  assert.equal(event.attempt, 2)
  assert.equal(notified, 1)
  assert.equal(session['fails:/walks'], 0)
  assert.equal(await store.readScreen('ana', '/walks'), EXAMPLE_SCREEN)
})

test('bad paths and empty sources fail without writing', async () => {
  assert.equal((await call('write_screen', { path: '../etc/passwd', source: EXAMPLE_SCREEN })).result.ok, false)
  assert.equal((await call('write_screen', { path: '/x', source: '  ' })).result.ok, false)
})

test('list, read, undo and delete', async () => {
  const list = (await call('list_screens', {})).result.screens
  assert.deepEqual(list.map((s) => s.path).sort(), ['/', '/walks'])
  assert.equal(list.find((s) => s.path === '/walks').title, 'Today')

  const changed = EXAMPLE_SCREEN.replace('Maya', 'Ana')
  await call('write_screen', { path: '/walks', source: changed })
  assert.equal((await call('read_screen', { path: '/walks' })).result.source, changed)
  const undo = await call('undo', { path: '/walks' })
  assert.equal(undo.result.now, 'restored')
  assert.equal(await store.readScreen('ana', '/walks'), EXAMPLE_SCREEN)

  assert.equal((await call('delete_screen', { path: '/' })).result.ok, false, 'home cannot be deleted')
  assert.equal((await call('delete_screen', { path: '/walks' })).result.ok, true)
  assert.equal(await store.readScreen('ana', '/walks'), null)
  await call('undo', {})
  assert.equal(await store.readScreen('ana', '/walks'), EXAMPLE_SCREEN, 'undo brings a deleted screen back')
})

test('remember and forget facts', async () => {
  const saved = await call('remember', { fact: 'Walks the dog twice a day.' })
  assert.equal(saved.result.ok, true)
  assert.deepEqual((await store.profile('ana')).facts.map((f) => f.text), ['Walks the dog twice a day.'])
  assert.equal((await call('forget', { fact_id: saved.result.id })).result.ok, true)
  assert.equal((await call('forget', { fact_id: saved.result.id })).result.ok, false)
  assert.deepEqual((await store.profile('ana')).facts, [])
})

test('unknown tools fail', async () => {
  assert.equal((await call('format_disk', {})).result.ok, false)
})
