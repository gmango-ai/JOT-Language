// The voice agent server as one Fetch handler (Request → Response):
//
//   /                          the voice console (public/)
//   /api/...                   console API: sessions, tool calls, state, stats
//   /u/<id>/jotl/...           that person's screens for the app (jotlang-server)
//   /jotl/...                  the screens of the person picked in the console,
//                              or of the X-Jotl-User header, for one-device demos
//
// The OpenAI key stays here: the browser gets a short-lived client secret and
// talks to the Realtime API over WebRTC; tool calls come back through /api.
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJotlServer } from 'jotlang-server'
import { buildInstructions } from './reference.mjs'
import { summarize } from './stats.mjs'
import { createStore, validUserId } from './store.mjs'
import { TOOLS, checkScreen, formatForModel, runTool } from './tools.mjs'

const publicDir = fileURLToPath(new URL('./public/', import.meta.url))
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' }

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
const error = (status, message) => json({ error: message }, status)

async function body(request) {
  try {
    return await request.json()
  } catch {
    return {}
  }
}

/**
 * @param {object} options
 * @param {string} options.dataDir      where people's screens and logs live
 * @param {object} [options.openai]     an OpenAI client; without it voice is off
 * @param {string} [options.model]      Realtime model
 * @param {string} [options.voice]      Realtime voice
 * @param {string} [options.reasoning]  reasoning effort for reasoning-capable models, or "none"
 */
export function createApp({ dataDir, openai, model = 'gpt-realtime-2.1', voice = 'marin', reasoning = 'low', transcribe = 'gpt-4o-mini-transcribe' }) {
  const store = createStore(dataDir)
  const servers = new Map() // `${id} ${basePath}` → jotlang-server
  const sessions = new Map() // console session id → per-session counters
  let active = null

  function jotlFor(id, basePath) {
    const key = `${id} ${basePath}`
    let server = servers.get(key)
    if (!server) {
      server = createJotlServer({
        screens: store.screensDir(id),
        basePath,
        dev: true,
        cors: true,
        onError: (err, request) => console.error(`[jotl ${id}] ${request.method} ${new URL(request.url).pathname}\n${err instanceof Error ? err.message : err}`),
      })
      servers.set(key, server)
    }
    return server
  }

  /** Tells every app showing this person's screens to reload them. */
  function notify(id) {
    for (const [key, server] of servers) if (key.startsWith(`${id} `)) server.notifyChange()
  }

  async function state(id) {
    const [screens, profile, chat] = await Promise.all([store.screens(id), store.profile(id), store.chat(id)])
    return { id, screens, facts: profile.facts, chat, stats: await stats(id) }
  }

  /** How the model is doing with JOTL: first-try validity, retries and diagnostics, tokens. */
  async function stats(id) {
    const [tools, responses] = await Promise.all([store.readLog(id, 'tools'), store.readLog(id, 'responses')])
    return summarize(tools, responses)
  }

  async function mintSession(id) {
    if (!openai) return error(503, 'Voice is off: start the server with OPENAI_API_KEY set.')
    const [screens, profile, chat] = await Promise.all([store.screens(id), store.profile(id), store.chat(id)])
    let instructions = buildInstructions({ userId: id, facts: profile.facts, screens })
    const recent = chat.slice(-8)
    if (recent.length) instructions += `\n\n# The end of your last conversation\n${recent.map((m) => `${m.role === 'user' ? 'Them' : 'You'}: ${m.text}`).join('\n')}`
    const session = {
      type: 'realtime',
      model,
      instructions,
      output_modalities: ['audio'],
      audio: {
        input: {
          transcription: { model: transcribe },
          turn_detection: { type: 'semantic_vad', eagerness: 'auto', create_response: true, interrupt_response: true },
        },
        output: { voice },
      },
      tools: TOOLS,
      tool_choice: 'auto',
    }
    if (reasoning !== 'none' && /^gpt-realtime-2/.test(model)) session.reasoning = { effort: reasoning }
    try {
      const secret = await openai.realtime.clientSecrets.create({ expires_after: { anchor: 'created_at', seconds: 600 }, session })
      const sessionId = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      sessions.set(sessionId, { id })
      return json({ value: secret.value, expiresAt: secret.expires_at, model, voice, sessionId, instructionsChars: instructions.length })
    } catch (err) {
      console.error('[realtime] client secret failed:', err?.message ?? err)
      return error(err?.status && err.status < 500 ? err.status : 502, `OpenAI refused the session: ${err?.message ?? err}`)
    }
  }

  async function api(request, parts) {
    const method = request.method
    if (parts[0] === 'config' && method === 'GET') return json({ voice: Boolean(openai), model, active })
    if (parts[0] === 'users' && parts.length === 1) {
      if (method === 'GET') return json({ users: await store.listUsers(), active })
      if (method === 'POST') {
        const { id } = await body(request)
        if (!validUserId(id)) return error(400, 'An id is 1–32 lowercase letters, digits or hyphens.')
        await store.ensureUser(id)
        return json(await state(id))
      }
    }
    if (parts[0] === 'active' && method === 'POST') {
      const { id } = await body(request)
      if (!validUserId(id) || !(await store.exists(id))) return error(404, 'No such person.')
      if (active !== id) {
        active = id
        for (const [key, server] of servers) if (key.endsWith(' /jotl')) server.notifyChange()
      }
      return json({ active })
    }
    if (parts[0] !== 'u' || !validUserId(parts[1])) return error(404, 'Not found')

    const id = parts[1]
    const action = parts.slice(2).join('/')
    if (!(await store.exists(id))) return error(404, 'No such person.')

    if (action === 'state' && method === 'GET') return json(await state(id))
    if (action === 'stats' && method === 'GET') return json(await stats(id))
    if (action === 'session' && method === 'POST') return mintSession(id)

    if (action === 'tool' && method === 'POST') {
      const { sessionId, name, arguments: raw, callId } = await body(request)
      const session = sessions.get(sessionId)
      if (!session || session.id !== id) return error(403, 'Unknown session.')
      let args
      try {
        args = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw ?? {}
      } catch {
        const output = JSON.stringify({ ok: false, error: 'The arguments were not valid JSON. Call the tool again.' })
        await store.log(id, 'tools', { sessionId, callId, tool: name, ok: false, error: 'invalid-json' })
        return json({ output, event: { tool: name, ok: false, error: 'invalid-json' } })
      }
      const { output, event } = await runTool({ store, userId: id, session, name, args, notify: () => notify(id) })
      await store.log(id, 'tools', { sessionId, callId, ...event })
      return json({ output, event })
    }

    if (action === 'usage' && method === 'POST') {
      const { sessionId, responseId, usage, status } = await body(request)
      if (!sessions.has(sessionId)) return error(403, 'Unknown session.')
      await store.log(id, 'responses', { sessionId, responseId, status, usage })
      return json({ ok: true })
    }

    if (action === 'chat' && method === 'POST') {
      const { role, text } = await body(request)
      if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string' || !text.trim()) return error(400, 'role and text are required.')
      await store.appendChat(id, { role, text: text.trim().slice(0, 2000) })
      return json({ ok: true })
    }

    if (action === 'screen' && method === 'PUT') {
      // A hand edit from the console: same check as the model's writes.
      const { path, source } = await body(request)
      if (typeof source !== 'string') return error(400, 'source is required.')
      const result = checkScreen(source)
      if (!result.ok) return json({ ok: false, diagnostics: result.diagnostics, text: formatForModel(result.diagnostics, source) }, 422)
      try {
        await store.writeScreen(id, path, source, 'person')
      } catch (err) {
        return error(400, err.message)
      }
      notify(id)
      return json({ ok: true, diagnostics: result.diagnostics })
    }

    if (action === 'undo' && method === 'POST') {
      const { path } = await body(request)
      const entry = await store.undo(id, path || undefined)
      if (!entry) return error(409, 'Nothing to undo.')
      notify(id)
      return json({ ok: true, path: entry.path })
    }

    if (parts[2] === 'facts' && parts[3] && method === 'DELETE') {
      return (await store.forget(id, parts[3])) ? json({ ok: true }) : error(404, 'No such fact.')
    }

    return error(404, 'Not found')
  }

  async function staticFile(pathname) {
    let rel
    try {
      rel = normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname))
    } catch {
      return error(400, 'Bad request')
    }
    const file = join(publicDir, rel)
    if (!file.startsWith(publicDir) || file.includes(`${sep}..`)) return error(404, 'Not found')
    try {
      return new Response(await readFile(file), { headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' } })
    } catch {
      return error(404, 'Not found')
    }
  }

  async function handle(request) {
    const url = new URL(request.url)
    const parts = url.pathname.split('/').filter(Boolean)

    // The app's screens, per person.
    if (parts[0] === 'u' && parts[2] === 'jotl' && validUserId(parts[1])) {
      if (!(await store.exists(parts[1]))) return error(404, 'No such person.')
      return jotlFor(parts[1], `/u/${parts[1]}/jotl`).handle(request)
    }
    if (parts[0] === 'jotl') {
      const header = request.headers.get('x-jotl-user')
      const id = validUserId(header) ? header : active
      if (!id || !(await store.exists(id))) return error(404, 'No person picked: choose one in the console or send X-Jotl-User.')
      return jotlFor(id, '/jotl').handle(request)
    }
    if (parts[0] === 'api') {
      try {
        return await api(request, parts.slice(1))
      } catch (err) {
        console.error(err)
        return error(500, err?.message ?? 'Server error')
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return error(405, 'Method not allowed')
    return staticFile(url.pathname)
  }

  async function close() {
    await Promise.all([...servers.values()].map((s) => s.close()))
  }

  return { handle, close, store }
}
