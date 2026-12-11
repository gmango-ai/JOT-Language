// The function tools the voice model calls, and what the server does for each.
// write_screen runs the v0.5 compiler before anything is saved: on errors the
// model gets the diagnostics back and nothing changes on the person's app.
import { compileToIR } from 'jotlang/v05'
import { fileForPath } from './store.mjs'

const MAX_SOURCE = 60_000
const MAX_TRIES = 3

/** Tool definitions in the Realtime API's function-tool shape. */
export const TOOLS = [
  {
    type: 'function',
    name: 'write_screen',
    description:
      'Create or replace one screen of the app with a complete JOTL v0.5 document. The server compiles it first: on success it is saved and the app updates at once; on errors nothing is saved and you get the diagnostics to fix.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Screen path: "/" for home, or "/name" with lowercase letters, digits and hyphens.' },
        source: { type: 'string', description: 'The whole JOTL document, from >> meta or >> document to << document.' },
      },
      required: ['path', 'source'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'read_screen',
    description: 'Get the current JOTL source of one screen.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Screen path, e.g. "/" or "/plan".' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'list_screens',
    description: 'List the paths and titles of all screens.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function',
    name: 'delete_screen',
    description: 'Delete a screen other than "/". Remove links to it from other screens too.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'undo',
    description: 'Revert the most recent change to the screens, or the most recent change to one path.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Optional: only undo the last change to this path.' } },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'remember',
    description: 'Save one lasting fact about the person (routine, goal, need, accessibility, preference) for future sessions.',
    parameters: {
      type: 'object',
      properties: { fact: { type: 'string', description: 'One short sentence, e.g. "Has low vision; prefers large text."' } },
      required: ['fact'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'forget',
    description: 'Delete a saved fact by its id (shown in brackets in your instructions or returned by remember).',
    parameters: {
      type: 'object',
      properties: { fact_id: { type: 'string' } },
      required: ['fact_id'],
      additionalProperties: false,
    },
  },
]

/** Compiles a screen the way jotlang-server will render it (static: empty data). */
export function checkScreen(source) {
  const { ir, diagnostics } = compileToIR(source, { data: {} })
  const errors = diagnostics.filter((d) => d.severity === 'error')
  return { ok: Boolean(ir) && errors.length === 0, ir, diagnostics, errors }
}

/** Diagnostics as the model sees them: position, code, message, hint and the source line. */
export function formatForModel(diagnostics, source) {
  const lines = source.split('\n')
  return diagnostics
    .slice(0, 12)
    .map((d) => {
      const text = lines[d.line - 1] ?? ''
      const hint = d.hint ? `\n  hint: ${d.hint}` : ''
      return `line ${d.line}:${d.column} ${d.severity} ${d.code}: ${d.message}${hint}\n  ${d.line} | ${text}`
    })
    .join('\n')
}

function titleOf(source) {
  return source.match(/>>\s*meta\s*\[[^\]]*title\s*=\s*"([^"]*)"/)?.[1] ?? null
}

/**
 * Runs one tool call for a person. `session` keeps per-session counters (failed
 * tries per path). Returns `{ output, event }`: `output` goes back to the model,
 * `event` is logged and shown in the console.
 */
export async function runTool({ store, userId, session, name, args, notify }) {
  const fail = (message, extra = {}) => ({ output: JSON.stringify({ ok: false, error: message }), event: { tool: name, ok: false, error: message, ...extra } })

  switch (name) {
    case 'write_screen': {
      const { path, source } = args ?? {}
      if (typeof source !== 'string' || !source.trim()) return fail('source is empty.')
      if (!fileForPath(path)) return fail(`"${path}" is not a valid path. Use "/" or "/name" with lowercase letters, digits and hyphens.`, { path })
      if (source.length > MAX_SOURCE) return fail(`The screen is too long (${source.length} characters, limit ${MAX_SOURCE}). Split it into screens.`, { path })

      const key = `fails:${path}`
      const attempt = (session[key] ?? 0) + 1
      const { ok, diagnostics, errors } = checkScreen(source)
      const base = { tool: name, path, attempt, chars: source.length, codes: errors.map((d) => d.code) }
      if (!ok) {
        session[key] = attempt
        const stop = attempt >= MAX_TRIES ? ' This was the third failed try: stop and tell the person you could not make this change.' : ' Nothing was saved. Fix these and call write_screen again with the whole screen.'
        return {
          output: JSON.stringify({ ok: false, saved: false, errors: errors.length, diagnostics: formatForModel(diagnostics, source), next: stop.trim() }),
          event: { ...base, ok: false, diagnostics },
        }
      }
      session[key] = 0
      await store.writeScreen(userId, path, source, 'agent')
      notify?.()
      const warnings = diagnostics.filter((d) => d.severity !== 'error')
      return {
        output: JSON.stringify({ ok: true, saved: path, warnings: warnings.length ? formatForModel(warnings, source) : undefined }),
        event: { ...base, ok: true, diagnostics: warnings },
      }
    }
    case 'read_screen': {
      const source = await store.readScreen(userId, args?.path)
      if (source === null) return fail(`No screen at ${args?.path}.`)
      return { output: JSON.stringify({ ok: true, path: args.path, source }), event: { tool: name, ok: true, path: args.path } }
    }
    case 'list_screens': {
      const screens = await store.screens(userId)
      const list = screens.map((s) => ({ path: s.path, title: titleOf(s.source) }))
      return { output: JSON.stringify({ ok: true, screens: list }), event: { tool: name, ok: true } }
    }
    case 'delete_screen': {
      try {
        const deleted = await store.deleteScreen(userId, args?.path, 'agent')
        if (!deleted) return fail(`No screen at ${args?.path}.`)
      } catch (error) {
        return fail(error.message)
      }
      notify?.()
      return { output: JSON.stringify({ ok: true, deleted: args.path }), event: { tool: name, ok: true, path: args.path } }
    }
    case 'undo': {
      const entry = await store.undo(userId, args?.path || undefined)
      if (!entry) return fail('There is nothing to undo.')
      notify?.()
      const now = entry.before === null ? 'deleted (it did not exist before)' : 'restored'
      return {
        output: JSON.stringify({ ok: true, path: entry.path, now, source: entry.before ?? undefined }),
        event: { tool: name, ok: true, path: entry.path },
      }
    }
    case 'remember': {
      const fact = typeof args?.fact === 'string' ? args.fact.trim().slice(0, 300) : ''
      if (!fact) return fail('fact is empty.')
      const saved = await store.remember(userId, fact)
      return { output: JSON.stringify({ ok: true, id: saved.id }), event: { tool: name, ok: true, fact: saved } }
    }
    case 'forget': {
      const removed = await store.forget(userId, args?.fact_id)
      if (!removed) return fail(`No fact with id ${args?.fact_id}.`)
      return { output: JSON.stringify({ ok: true }), event: { tool: name, ok: true, factId: args.fact_id } }
    }
    default:
      return fail(`Unknown tool ${name}.`)
  }
}
