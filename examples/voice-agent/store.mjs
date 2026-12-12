// Per-person storage on disk. Each person has their own folder of screens,
// which their own jotlang-server instance serves, plus what the agent has
// learned about them, a short conversation history and an undo history.
//
//   data/users/<id>/screens/index.jot     route /
//   data/users/<id>/screens/<name>.jot    route /<name>
//   data/users/<id>/profile.json          { facts: [{ id, text, at }] }
//   data/users/<id>/chat.json             [{ role, text, at }]
//   data/users/<id>/history.json          [{ path, before, after, at, by }]
//   data/users/<id>/tools.jsonl           every tool call (writes with their diagnostics)
//   data/users/<id>/responses.jsonl       token usage of every model response
import { appendFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

const USER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const SEGMENT = /^[a-z0-9][a-z0-9-]{0,39}$/
const CHAT_KEEP = 24
const HISTORY_KEEP = 60

export const STARTER_SCREEN = `>> meta [title="Welcome"]
>> document:
  > section [gap=md pad=md]:
    > heading.1: Hi there <
    > text.lead: This app is built for you, by voice. <
    > text: Tell the assistant who you are and what you want to do here. It will design these screens around you and keep changing them when you ask. <
    > card.bordered [gap=sm]:
      > heading.4: Try saying <
      > list:
        - I walk my dog twice a day, help me track it
        - Make the text bigger and keep only what I use
        - Add a page for my grocery list
      <
    <
  <
<< document
`

export function validUserId(id) {
  return typeof id === 'string' && USER_ID.test(id)
}

/** `/` → `index.jot`, `/habits/water` → `habits/water.jot`. Returns null for anything else. */
export function fileForPath(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return null
  if (path === '/') return 'index.jot'
  const parts = path.slice(1).split('/')
  if (parts.length > 3 || !parts.every((p) => SEGMENT.test(p)) || parts.at(-1) === 'index') return null
  return `${parts.join('/')}.jot`
}

export function pathForFile(file) {
  const rel = file.split(sep).join('/').replace(/\.jot$/, '')
  if (rel === 'index') return '/'
  return `/${rel.replace(/\/index$/, '')}`
}

export function createStore(dataDir) {
  const usersDir = join(dataDir, 'users')
  const dir = (id) => {
    if (!validUserId(id)) throw new Error(`Invalid user id: ${id}`)
    return join(usersDir, id)
  }
  const screensDir = (id) => join(dir(id), 'screens')

  async function readJson(file, fallback) {
    try {
      return JSON.parse(await readFile(file, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return fallback
      throw error
    }
  }
  const writeJson = (file, value) => writeFile(file, `${JSON.stringify(value, null, 2)}\n`)

  /** Creates the person's folder with a starter screen the first time. */
  async function ensureUser(id) {
    const screens = screensDir(id)
    await mkdir(screens, { recursive: true })
    const files = await listScreenFiles(id)
    if (files.length === 0) await writeFile(join(screens, 'index.jot'), STARTER_SCREEN)
    return screens
  }

  async function listUsers() {
    try {
      const entries = await readdir(usersDir, { withFileTypes: true })
      return entries.filter((e) => e.isDirectory() && validUserId(e.name)).map((e) => e.name).sort()
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }

  async function listScreenFiles(id) {
    const root = screensDir(id)
    const out = []
    async function walk(folder) {
      let entries
      try {
        entries = await readdir(folder, { withFileTypes: true })
      } catch (error) {
        if (error.code === 'ENOENT') return
        throw error
      }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name.startsWith('_')) continue
        const full = join(folder, e.name)
        if (e.isDirectory()) await walk(full)
        else if (e.name.endsWith('.jot') && e.name !== 'jotl.config.jot') out.push(relative(root, full))
      }
    }
    await walk(root)
    return out.sort()
  }

  /** Every screen of the person, `/` first. */
  async function screens(id) {
    const files = await listScreenFiles(id)
    const list = await Promise.all(
      files.map(async (file) => ({ path: pathForFile(file), source: await readFile(join(screensDir(id), file), 'utf8') })),
    )
    return list.sort((a, b) => (a.path === '/' ? -1 : b.path === '/' ? 1 : a.path.localeCompare(b.path)))
  }

  async function readScreen(id, path) {
    const file = fileForPath(path)
    if (!file) return null
    try {
      return await readFile(join(screensDir(id), file), 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }

  async function pushHistory(id, entry) {
    const file = join(dir(id), 'history.json')
    const history = await readJson(file, [])
    history.push({ ...entry, at: new Date().toISOString() })
    await writeJson(file, history.slice(-HISTORY_KEEP))
  }

  /** Writes a screen (already validated by the caller) and records the change for undo. */
  async function writeScreen(id, path, source, by) {
    const file = fileForPath(path)
    if (!file) throw new Error(`Invalid screen path: ${path}`)
    const full = join(screensDir(id), file)
    const before = await readScreen(id, path)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, source.endsWith('\n') ? source : `${source}\n`)
    await pushHistory(id, { path, before, after: source, by })
  }

  async function deleteScreen(id, path, by) {
    const file = fileForPath(path)
    if (!file || path === '/') throw new Error(`Cannot delete ${path}`)
    const before = await readScreen(id, path)
    if (before === null) return false
    await rm(join(screensDir(id), file))
    await pushHistory(id, { path, before, after: null, by })
    return true
  }

  /** Reverts the most recent change (of one path, if given). Returns the reverted entry or null. */
  async function undo(id, path) {
    const file = join(dir(id), 'history.json')
    const history = await readJson(file, [])
    let index = history.length - 1
    while (index >= 0 && path && history[index].path !== path) index--
    if (index < 0) return null
    const [entry] = history.splice(index, 1)
    const target = join(screensDir(id), fileForPath(entry.path))
    if (entry.before === null) await rm(target, { force: true })
    else {
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, entry.before)
    }
    await writeJson(file, history)
    return entry
  }

  async function profile(id) {
    return readJson(join(dir(id), 'profile.json'), { facts: [] })
  }

  async function remember(id, text) {
    const p = await profile(id)
    const fact = { id: `f${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 2).toString(36)}`, text, at: new Date().toISOString() }
    p.facts.push(fact)
    await writeJson(join(dir(id), 'profile.json'), p)
    return fact
  }

  async function forget(id, factId) {
    const p = await profile(id)
    const before = p.facts.length
    p.facts = p.facts.filter((f) => f.id !== factId)
    await writeJson(join(dir(id), 'profile.json'), p)
    return p.facts.length < before
  }

  async function chat(id) {
    return readJson(join(dir(id), 'chat.json'), [])
  }

  async function appendChat(id, ...messages) {
    const file = join(dir(id), 'chat.json')
    const list = await readJson(file, [])
    const at = new Date().toISOString()
    list.push(...messages.map((m) => ({ ...m, at })))
    await writeJson(file, list.slice(-CHAT_KEEP))
  }

  const LOGS = new Set(['tools', 'responses'])

  async function log(id, name, entry) {
    if (!LOGS.has(name)) throw new Error(`Unknown log ${name}`)
    await appendFile(join(dir(id), `${name}.jsonl`), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
  }

  async function readLog(id, name) {
    if (!LOGS.has(name)) throw new Error(`Unknown log ${name}`)
    try {
      const text = await readFile(join(dir(id), `${name}.jsonl`), 'utf8')
      return text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }

  async function exists(id) {
    try {
      return (await stat(dir(id))).isDirectory()
    } catch {
      return false
    }
  }

  return {
    screensDir,
    ensureUser,
    exists,
    listUsers,
    screens,
    readScreen,
    writeScreen,
    deleteScreen,
    undo,
    profile,
    remember,
    forget,
    chat,
    appendChat,
    log,
    readLog,
  }
}
