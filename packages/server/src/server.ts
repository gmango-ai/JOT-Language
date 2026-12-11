/**
 * `createJotlServer`: renders `.jot` screens with per-request data into JOTL IR
 * and answers `@post` actions (spec/PROTOCOL.md, D37–D40).
 *
 * `handle(request)` takes a Web `Request` and returns a `Response`, so it runs
 * as-is in Bun, Deno, Hono and other Fetch-style servers;
 * `toNodeHandler` adapts it for `node:http` and Express.
 */
import { type Diagnostic, IR_VERSION, type JotlTemplate, compileTemplate, formatDiagnostic } from 'jotlang/v05'
import {
  BadRequestError,
  JSON_TYPE,
  SUPPORTED_VERSIONS,
  acceptedVersions,
  etagFor,
  json,
  navigate,
  notModified,
  readPost,
  reload,
} from './protocol'
import { type Route, matchRoute, parsePattern, sortRoutes } from './routes'
import { type ScreenRoute, type ScreenSet, folderScreens, recordScreens } from './screens'

export interface LoaderContext {
  request: Request
  url: URL
  /** Route parameters: `/products/:id` → `{ id: "tote" }`. */
  params: Record<string, string>
  /** The matched route pattern. */
  route: string
}

/**
 * Returns the data a screen is rendered with. It may return a `Response`
 * instead (a redirect, a 404, …), which is sent as-is.
 */
export type Loader = (context: LoaderContext) => unknown | Promise<unknown>

export interface ActionContext extends LoaderContext {
  /** The arguments after the path: `@post("/cart/add", $p.id)` → `["tote"]`. */
  args: unknown[]
  /** Field values by `name` when posted by a form's `on.submit`. */
  form: Record<string, unknown>
}

/**
 * Handles a `@post`. Return `navigate(path)`, `reload()`, `server.screen(path)`
 * or any `Response`; returning nothing reloads the current screen (D39).
 */
export type ActionHandler = (context: ActionContext) => Response | void | Promise<Response | void>

export interface JotlServerOptions {
  /** A folder of `.jot` files (file routes), or `{ "/products/:id": source }`. */
  screens: string | Record<string, string>
  /** Data loaders by route pattern. A screen without one is rendered with `{}`. */
  load?: Record<string, Loader>
  /** `@post` handlers by route pattern, e.g. `{ "/cart/add": handler }`. */
  actions?: Record<string, ActionHandler>
  /** `jotl.config.jot` contents when `screens` is a record. A folder uses the nearest file. */
  projectConfig?: string
  /** A prefix the app's base URL includes, e.g. `/app`; requests outside it are 404. */
  basePath?: string
  /**
   * Development mode: errors are answered with their diagnostics, and a
   * screens folder is re-read when files change. Off by default, so production
   * responses never reveal templates or data.
   */
  dev?: boolean
  /** Adds CORS headers: `true` allows any origin; a string allows that origin. For web clients. */
  cors?: boolean | string
  /** Called for every failed render, loader or action. Defaults to `console.error`. */
  onError?: (error: unknown, request: Request) => void
}

export interface ScreenOptions {
  /** Render with this data instead of running the route's loader. */
  data?: unknown
  /** The request to give the loader (and to compare ETags against). */
  request?: Request
  status?: number
}

export interface JotlServer {
  /** Answers a request: `GET` a screen, `POST` an action, or `OPTIONS` for CORS. */
  handle(request: Request): Promise<Response>
  /** A response holding the IR of the screen at `path`, e.g. as the answer to `@post`. */
  screen(path: string, options?: ScreenOptions): Promise<Response>
  /** `{"navigate": path}`: the app opens that screen (D39). */
  navigate(path: string): Response
  /** `204`: the app fetches the current screen again (D39). */
  reload(): Response
  /** Every screen's route, in matching order. */
  routes(): Promise<string[]>
  /** Checks every template without data (RULEBOOK §17.7). */
  check(): Promise<{ route: string; file: string; diagnostics: Diagnostic[] }[]>
}

/** A render that produced diagnostics instead of IR. */
export class JotlRenderError extends Error {
  constructor(
    readonly route: string,
    readonly file: string,
    readonly diagnostics: Diagnostic[],
  ) {
    super(`${file}: ${diagnostics.filter((d) => d.severity === 'error').length} error(s)\n${diagnostics.map((d) => formatDiagnostic(d, d.file ?? file)).join('\n')}`)
    this.name = 'JotlRenderError'
  }
}

interface ActionRoute extends Route {
  handler: ActionHandler
}

export function createJotlServer(options: JotlServerOptions): JotlServer {
  const dev = options.dev ?? false
  const screens: ScreenSet = typeof options.screens === 'string' ? folderScreens(options.screens, dev) : recordScreens(options.screens, options.projectConfig)
  const loaders = new Map(Object.entries(options.load ?? {}))
  for (const pattern of loaders.keys()) parsePattern(pattern)
  const actions: ActionRoute[] = sortRoutes(
    Object.entries(options.actions ?? {}).map(([pattern, handler]) => ({ pattern, segments: parsePattern(pattern), handler })),
  )
  const base = normalizeBase(options.basePath)
  const report = options.onError ?? ((error: unknown) => console.error(error instanceof Error ? error.message : error))
  const templates = new Map<string, { version: string; template: JotlTemplate }>()

  const corsHeaders = (): Record<string, string> => {
    if (!options.cors) return {}
    return {
      'access-control-allow-origin': options.cors === true ? '*' : options.cors,
      'access-control-expose-headers': 'ETag, JOTL-Version',
      ...(options.cors === true ? {} : { vary: 'Origin' }),
    }
  }

  const withCors = (response: Response): Response => {
    const headers = corsHeaders()
    if (Object.keys(headers).length === 0) return response
    const copy = new Response(response.body, response)
    for (const [k, v] of Object.entries(headers)) {
      if (k === 'vary') copy.headers.append('vary', v)
      else copy.headers.set(k, v)
    }
    return copy
  }

  const template = async (route: ScreenRoute): Promise<JotlTemplate> => {
    const [{ source, version }, config] = await Promise.all([screens.read(route), screens.config()])
    const key = `${version}|${config?.version ?? ''}`
    const cached = templates.get(route.file)
    if (cached && cached.version === key) return cached.template
    const t = compileTemplate(source, config ? { projectConfig: config.text, projectConfigPath: config.path } : {})
    templates.set(route.file, { version: key, template: t })
    return t
  }

  const failure = (error: unknown, request: Request): Response => {
    report(error, request)
    if (error instanceof BadRequestError) return json({ error: 'bad-request', ...(dev ? { message: error.message } : {}) }, 400)
    if (!dev) return json({ error: 'server-error' }, 500)
    if (error instanceof JotlRenderError) {
      return json({ error: 'render-failed', route: error.route, file: error.file, diagnostics: error.diagnostics }, 500)
    }
    return json({ error: 'server-error', message: error instanceof Error ? error.message : String(error) }, 500)
  }

  /** Renders a matched screen; returns the IR as a string, or a loader's own Response. */
  const render = async (route: ScreenRoute, params: Record<string, string>, request: Request, data?: { value: unknown }): Promise<string | Response> => {
    const t = await template(route)
    if (!t.ok) throw new JotlRenderError(route.pattern, route.file, withFile(t.diagnostics, route.file))
    let value: unknown = {}
    if (data) value = data.value
    else {
      const loader = loaders.get(route.pattern)
      if (loader) {
        value = await loader({ request, url: new URL(request.url), params, route: route.pattern })
        if (value instanceof Response) return value
        if (value === undefined) value = {}
      }
    }
    const result = t.render(value)
    if (!result.ir) throw new JotlRenderError(route.pattern, route.file, withFile(result.diagnostics, route.file))
    return JSON.stringify(result.ir)
  }

  const irResponse = (body: string, request: Request, status = 200): Response => {
    const etag = etagFor(body)
    const headers = { 'content-type': JSON_TYPE, 'jotl-version': IR_VERSION, etag, 'cache-control': 'no-cache', vary: 'JOTL-Accept' }
    if (status === 200 && notModified(request, etag)) return new Response(null, { status: 304, headers })
    return new Response(request.method === 'HEAD' ? null : body, { status, headers })
  }

  const unsupported = (request: Request): Response | undefined => {
    const accepted = acceptedVersions(request)
    if (accepted === undefined || accepted.some((v) => SUPPORTED_VERSIONS.includes(v))) return undefined
    return json({ error: 'unsupported-version', supported: SUPPORTED_VERSIONS }, 406, { 'jotl-version': IR_VERSION })
  }

  const getScreen = async (request: Request, pathname: string): Promise<Response> => {
    const match = matchRoute(await screens.routes(), pathname)
    if (!match) return json({ error: 'not-found', ...(dev ? { path: pathname, routes: (await screens.routes()).map((r) => r.pattern) } : {}) }, 404)
    const notAcceptable = unsupported(request)
    if (notAcceptable) return notAcceptable
    const out = await render(match.route, match.params, request)
    return typeof out === 'string' ? irResponse(out, request) : out
  }

  const postAction = async (request: Request, pathname: string): Promise<Response> => {
    const match = matchRoute(actions, pathname)
    if (!match) {
      const isScreen = matchRoute(await screens.routes(), pathname)
      return isScreen ? json({ error: 'method-not-allowed' }, 405, { allow: 'GET, HEAD' }) : json({ error: 'not-found' }, 404)
    }
    const { args, form } = await readPost(request)
    const result = await match.route.handler({ request, url: new URL(request.url), params: match.params, route: match.route.pattern, args, form })
    return result instanceof Response ? result : reload()
  }

  const server: JotlServer = {
    async handle(request) {
      const url = new URL(request.url)
      const pathname = stripBase(url.pathname, base)
      if (pathname === undefined) return withCors(json({ error: 'not-found' }, 404))
      try {
        if (request.method === 'OPTIONS' && options.cors) {
          return withCors(
            new Response(null, {
              status: 204,
              headers: {
                'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
                'access-control-allow-headers': 'Content-Type, JOTL-Accept, If-None-Match, Authorization',
                'access-control-max-age': '600',
              },
            }),
          )
        }
        if (request.method === 'GET' || request.method === 'HEAD') return withCors(await getScreen(request, pathname))
        if (request.method === 'POST') return withCors(await postAction(request, pathname))
        return withCors(json({ error: 'method-not-allowed' }, 405, { allow: 'GET, HEAD, POST' }))
      } catch (error) {
        return withCors(failure(error, request))
      }
    },

    async screen(path, screenOptions = {}) {
      const url = new URL(path, 'http://jotl.invalid')
      const request = screenOptions.request ?? new Request(url)
      const match = matchRoute(await screens.routes(), url.pathname)
      if (!match) throw new Error(`screen("${path}"): no screen has this route.`)
      const out = await render(match.route, match.params, request, 'data' in screenOptions ? { value: screenOptions.data } : undefined)
      if (typeof out !== 'string') return out
      const body = out
      return withCors(new Response(body, { status: screenOptions.status ?? 200, headers: { 'content-type': JSON_TYPE, 'jotl-version': IR_VERSION, etag: etagFor(body) } }))
    },

    navigate: (path) => withCors(navigate(path)),
    reload: () => withCors(reload()),

    async routes() {
      return (await screens.routes()).map((r) => r.pattern)
    },

    async check() {
      const out: { route: string; file: string; diagnostics: Diagnostic[] }[] = []
      for (const route of await screens.routes()) {
        const t = await template(route)
        out.push({ route: route.pattern, file: route.file, diagnostics: withFile(t.diagnostics, route.file) })
      }
      return out
    },
  }
  return server
}

function withFile(diagnostics: Diagnostic[], file: string): Diagnostic[] {
  return diagnostics.map((d) => (d.file ? d : { ...d, file }))
}

function normalizeBase(basePath: string | undefined): string {
  if (!basePath || basePath === '/') return ''
  const b = basePath.startsWith('/') ? basePath : `/${basePath}`
  return b.endsWith('/') ? b.slice(0, -1) : b
}

function stripBase(pathname: string, base: string): string | undefined {
  if (base === '') return pathname
  if (pathname === base) return '/'
  if (pathname.startsWith(`${base}/`)) return pathname.slice(base.length)
  return undefined
}
