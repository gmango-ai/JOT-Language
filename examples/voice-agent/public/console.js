// The voice console: a full-duplex Realtime session over WebRTC, the person's
// screens rendered from the same IR the Flutter app gets, a hand editor, and
// the language-test numbers. Text from people, the model and the IR is always
// set with textContent.
import { renderIR } from './preview.js'

const $ = (selector) => document.querySelector(selector)
const REALTIME_CALLS = 'https://api.openai.com/v1/realtime/calls'

const ui = {
  person: $('#person'),
  talk: $('#talk'),
  talkLabel: $('#talk-label'),
  status: $('#voice-status'),
  mute: $('#mute'),
  end: $('#end'),
  sayForm: $('#say'),
  sayText: $('#say-text'),
  saySend: $('#say-send'),
  log: $('#log'),
  facts: $('#facts'),
  screens: $('#screens'),
  frame: $('#frame'),
  device: $('#device'),
  back: $('#back'),
  sourcePath: $('#source-path'),
  sourceNew: $('#source-new'),
  source: $('#source'),
  diags: $('#source-diags'),
  toast: $('#toast'),
  audio: $('#remote-audio'),
}

const state = {
  config: { voice: false },
  id: null,
  data: null, // { screens, facts, chat, stats }
  path: '/',
  history: [],
  width: 390,
  rt: null, // the live Realtime connection
}

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

let toastTimer
function toast(text) {
  ui.toast.textContent = text
  ui.toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (ui.toast.hidden = true), 3200)
}

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok && response.status !== 422) throw Object.assign(new Error(data.error ?? `HTTP ${response.status}`), { status: response.status, data })
  return { status: response.status, data }
}

// ---------------------------------------------------------------- people

async function loadPeople(select) {
  const { data } = await api('/users')
  ui.person.replaceChildren(...data.users.map((id) => Object.assign(el('option', '', id), { value: id })))
  const pick = select ?? data.active ?? data.users[0]
  if (pick) await choosePerson(pick)
  else {
    ui.log.replaceChildren(el('li', 'empty', 'Add a person to start: each person gets their own screens.'))
    ui.frame.replaceChildren()
  }
}

async function choosePerson(id) {
  if (state.rt && state.id !== id) await hangUp()
  state.id = id
  ui.person.value = id
  state.path = '/'
  state.history = []
  await api('/active', { method: 'POST', body: { id } })
  $('#app-url').textContent = `${location.origin}/u/${id}/jotl`
  await refresh()
  renderChat()
}

async function refresh({ keepSource = false } = {}) {
  if (!state.id) return
  const { data } = await api(`/u/${state.id}/state`)
  state.data = data
  if (!data.screens.some((s) => s.path === state.path)) state.path = '/'
  renderFacts()
  renderScreenChips()
  renderSourcePicker(keepSource)
  renderStats()
  await renderPreview()
}

$('#add-person').addEventListener('submit', async (event) => {
  event.preventDefault()
  const id = $('#new-person').value.trim().toLowerCase()
  try {
    await api('/users', { method: 'POST', body: { id } })
    $('#new-person').value = ''
    await loadPeople(id)
  } catch (error) {
    toast(error.message)
  }
})
ui.person.addEventListener('change', () => choosePerson(ui.person.value))
$('#copy-url').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#app-url').textContent)
    toast('Copied. Run the Flutter app with --dart-define=JOTL_SERVER=<this URL>.')
  } catch {
    toast('Copy failed: select the URL and copy it.')
  }
})

// ---------------------------------------------------------------- conversation log

function addLog(kind, text, extra) {
  ui.log.querySelector('.empty')?.remove()
  const li = el('li', kind, text)
  if (extra) li.append(extra)
  ui.log.append(li)
  ui.log.scrollTop = ui.log.scrollHeight
  return li
}

function renderChat() {
  ui.log.replaceChildren()
  const chat = state.data?.chat ?? []
  if (!chat.length) addLog('empty', state.config.voice ? 'Press Start talking and tell the assistant about yourself and what you want this app to do.' : 'Voice is off on this server (no OPENAI_API_KEY). You can still edit screens in Source and see them here.')
  else {
    addLog('sys', 'Earlier')
    for (const m of chat.slice(-12)) addLog(m.role, m.text)
  }
}

function toolLine(event) {
  const label = {
    write_screen: event.ok ? `Saved ${event.path}` : `Compile errors in ${event.path ?? 'a screen'} (try ${event.attempt ?? 1}), retrying`,
    read_screen: `Read ${event.path}`,
    list_screens: 'Listed screens',
    delete_screen: `Deleted ${event.path}`,
    undo: `Undid the last change to ${event.path}`,
    remember: `Remembered: ${event.fact?.text ?? ''}`,
    forget: 'Forgot a fact',
  }[event.tool] ?? event.tool
  const text = event.ok === false && event.tool !== 'write_screen' ? `${event.tool}: ${event.error}` : label
  let detail
  if (event.tool === 'write_screen' && !event.ok && event.diagnostics?.length) {
    detail = el('code', '', event.diagnostics.filter((d) => d.severity === 'error').slice(0, 4).map((d) => `${d.line}:${d.column} ${d.code}: ${d.message}`).join('\n'))
  }
  addLog(`tool ${event.ok ? 'ok' : 'bad'}`, text, detail)
}

function renderFacts() {
  const facts = state.data?.facts ?? []
  if (!facts.length) {
    ui.facts.replaceChildren(el('li', 'muted', 'Nothing yet. It saves lasting facts as you talk.'))
    return
  }
  ui.facts.replaceChildren(
    ...facts.map((f) => {
      const li = el('li')
      const remove = el('button', '', 'Forget')
      remove.type = 'button'
      remove.setAttribute('aria-label', `Forget: ${f.text}`)
      remove.addEventListener('click', async () => {
        await api(`/u/${state.id}/facts/${encodeURIComponent(f.id)}`, { method: 'DELETE' })
        await refresh({ keepSource: true })
      })
      li.append(el('span', '', f.text), remove)
      return li
    }),
  )
}

// ---------------------------------------------------------------- preview

function renderScreenChips() {
  const screens = state.data?.screens ?? []
  ui.screens.replaceChildren(
    ...screens.map((s) => {
      const b = el('button', '', s.path)
      b.type = 'button'
      b.setAttribute('role', 'listitem')
      b.setAttribute('aria-current', String(s.path === state.path))
      b.addEventListener('click', () => go(s.path, { push: false }))
      return b
    }),
  )
  ui.back.disabled = state.history.length === 0
}

async function go(path, { push = true } = {}) {
  if (push && path !== state.path) state.history.push(state.path)
  if (!push) state.history = []
  state.path = path
  renderScreenChips()
  await renderPreview()
}

ui.back.addEventListener('click', () => {
  const previous = state.history.pop()
  if (previous) {
    state.path = previous
    renderScreenChips()
    renderPreview()
  }
})

function onPreviewAction(action) {
  const [first] = action.args ?? []
  switch (action.action) {
    case 'navigate':
      if (state.data.screens.some((s) => s.path === first)) go(first)
      else toast(`@navigate("${first}"): there is no screen at ${first}`)
      break
    case 'back':
      ui.back.click()
      break
    case 'reload':
      renderPreview()
      break
    case 'open':
      toast(`@open: the app hands ${first} to the host`)
      break
    default:
      toast(`@${action.action}: a host action; nothing handles it in this app`)
  }
}

async function renderPreview() {
  if (!state.id) return
  const response = await fetch(`/u/${state.id}/jotl${state.path === '/' ? '/' : state.path}`, { headers: { 'JOTL-Accept': '0.5' }, cache: 'no-store' })
  const body = await response.json().catch(() => ({}))
  if (response.ok && body.jotl) {
    if (body.meta?.title) ui.device.setAttribute('aria-label', `Preview: ${body.meta.title}`)
    ui.frame.replaceChildren(renderIR(body, { width: state.width, onAction: onPreviewAction }))
    return
  }
  const box = el('div', 'jp-error')
  box.append(el('h4', '', response.status === 404 ? `No screen at ${state.path}` : `This screen does not compile (${body.error ?? response.status})`))
  for (const d of body.diagnostics ?? []) {
    box.append(el('div', '', `${d.file}:${d.line}:${d.column} ${d.code}: ${d.message}${d.hint ? ` (${d.hint})` : ''}`), el('pre', '', d.sourceLine ?? ''))
  }
  ui.frame.replaceChildren(box)
}

for (const button of document.querySelectorAll('.devices button')) {
  button.addEventListener('click', () => {
    state.width = Number(button.dataset.width)
    ui.device.style.setProperty('--w', `${state.width}px`)
    for (const b of document.querySelectorAll('.devices button')) b.setAttribute('aria-pressed', String(b === button))
    renderPreview()
  })
}

$('#undo').addEventListener('click', async () => {
  try {
    const { data } = await api(`/u/${state.id}/undo`, { method: 'POST', body: {} })
    toast(`Undid the last change to ${data.path}`)
    tellModel(`The person pressed Undo; the last change to ${data.path} was reverted. Use read_screen before changing it again.`)
    await refresh()
  } catch (error) {
    toast(error.message)
  }
})

// ---------------------------------------------------------------- tabs and source editor

for (const tab of document.querySelectorAll('.tabs button')) {
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll('.tabs button')) t.setAttribute('aria-selected', String(t === tab))
    for (const panel of document.querySelectorAll('.tab')) panel.hidden = panel.id !== `tab-${tab.dataset.tab}`
  })
}

function renderSourcePicker(keepSource) {
  const screens = state.data?.screens ?? []
  const current = keepSource ? ui.sourcePath.value : state.path
  ui.sourcePath.replaceChildren(...screens.map((s) => Object.assign(el('option', '', s.path), { value: s.path })))
  ui.sourcePath.value = screens.some((s) => s.path === current) ? current : '/'
  if (!keepSource || !ui.source.value) loadSource()
}

function loadSource() {
  const screen = state.data?.screens.find((s) => s.path === ui.sourcePath.value)
  ui.source.value = screen?.source ?? ''
  ui.diags.replaceChildren()
}
ui.sourcePath.addEventListener('change', loadSource)

$('#source-save').addEventListener('click', async () => {
  const path = ui.sourceNew.value.trim() || ui.sourcePath.value
  const { status, data } = await api(`/u/${state.id}/screen`, { method: 'PUT', body: { path, source: ui.source.value } }).catch((error) => ({ status: error.status, data: { error: error.message } }))
  if (status === 422) {
    ui.diags.replaceChildren(
      ...data.diagnostics.map((d) => {
        const li = el('li', '', `${d.line}:${d.column} ${d.severity} ${d.code}: ${d.message}`)
        if (d.hint) li.append(el('small', '', d.hint))
        li.addEventListener('click', () => selectLine(d.line))
        return li
      }),
    )
    return
  }
  if (status !== 200) {
    ui.diags.replaceChildren(el('li', '', data.error ?? 'Save failed'))
    return
  }
  ui.diags.replaceChildren(el('li', 'ok', `Saved ${path}. It compiles${data.diagnostics?.length ? ` with ${data.diagnostics.length} warning(s)` : ''}.`))
  ui.sourceNew.value = ''
  tellModel(`The person edited the screen at ${path} by hand. Its source is now:\n${ui.source.value}`)
  state.path = path
  await refresh({ keepSource: true })
  ui.sourcePath.value = path
})

function selectLine(line) {
  const lines = ui.source.value.split('\n')
  const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0)
  ui.source.focus()
  ui.source.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0))
}

// ---------------------------------------------------------------- language test numbers

function renderStats() {
  const s = state.data?.stats
  if (!s) return
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–')
  const tiles = [
    ['lead', pct(s.firstTryOk, s.firstTry), `first-try valid (${s.firstTryOk} of ${s.firstTry} screens)`],
    ['', pct(s.retriesOk, s.retries), `retries that compiled (${s.retriesOk} of ${s.retries})`],
    ['', String(s.saved), `screens saved, ${s.writes} writes tried${s.gaveUp ? `, gave up ${s.gaveUp}` : ''}`],
    ['', s.avgChars ? `${s.avgChars}` : '–', 'characters per screen written'],
    ['', s.responses ? `${Math.round(s.outputTokens / s.responses)}` : '–', `output tokens per response (${s.responses} responses)`],
    ['', s.inputTokens ? pct(s.cachedTokens, s.inputTokens) : '–', 'of input tokens cached'],
  ]
  $('#kpis').replaceChildren(
    ...tiles.map(([cls, value, label]) => {
      const d = el('div', `kpi ${cls}`)
      d.append(el('b', '', value), el('span', '', label))
      return d
    }),
  )
  const max = Math.max(1, ...s.errorCodes.map(([, n]) => n))
  $('#codes').replaceChildren(
    ...(s.errorCodes.length
      ? s.errorCodes.map(([code, n]) => {
          const row = el('div', 'code-row')
          const bar = el('div')
          const fill = el('div', 'bar-fill')
          fill.style.width = `${(100 * n) / max}%`
          bar.append(fill)
          row.append(el('code', '', code), bar, el('span', '', String(n)))
          return row
        })
      : [el('p', 'muted', 'No compile errors yet.')]),
  )
  $('#writes').replaceChildren(
    ...(s.recent ?? []).map((w) => {
      const tr = el('tr')
      const result = el('td', w.ok ? 'ok-text' : 'bad-text', w.ok ? 'compiled, saved' : (w.codes ?? []).join(', ') || 'failed')
      tr.append(el('td', '', new Date(w.at).toLocaleTimeString()), el('td', '', w.path ?? ''), el('td', '', String(w.attempt ?? '')), result, el('td', '', String(w.chars ?? '')))
      return tr
    }),
  )
}

$('#copy-stats').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(JSON.stringify(state.data?.stats ?? {}, null, 2))
    toast('Copied')
  } catch {
    toast('Copy failed')
  }
})

// ---------------------------------------------------------------- Realtime voice (WebRTC)

function setVoiceUi(mode, text) {
  ui.talk.dataset.state = mode
  ui.talk.setAttribute('aria-pressed', String(mode === 'live'))
  ui.talkLabel.textContent = { off: 'Start talking', connecting: 'Connecting…', live: 'Listening' }[mode]
  ui.status.textContent = text
  ui.mute.disabled = mode !== 'live'
  ui.end.disabled = mode === 'off'
  ui.saySend.disabled = mode !== 'live'
}

function send(event) {
  if (state.rt?.dc.readyState === 'open') state.rt.dc.send(JSON.stringify(event))
}

/** Adds a system note to the live conversation without asking for a reply. */
function tellModel(text) {
  send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } })
}

async function connect() {
  if (!state.id) return toast('Add a person first.')
  setVoiceUi('connecting', 'Starting a session…')
  let mic
  try {
    const { data: session } = await api(`/u/${state.id}/session`, { method: 'POST' })
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    const pc = new RTCPeerConnection()
    pc.ontrack = (event) => (ui.audio.srcObject = event.streams[0])
    pc.addTrack(mic.getAudioTracks()[0], mic)
    const dc = pc.createDataChannel('oai-events')
    state.rt = { pc, dc, mic, sessionId: session.sessionId, model: session.model, transcripts: new Map(), muted: false }
    dc.addEventListener('message', (event) => onRealtimeEvent(JSON.parse(event.data)))
    dc.addEventListener('open', () => setVoiceUi('live', `Live with ${session.model}. Talk any time; interrupt it whenever you like.`))
    dc.addEventListener('close', () => state.rt?.dc === dc && hangUp())
    pc.addEventListener('connectionstatechange', () => {
      if (['failed', 'disconnected'].includes(pc.connectionState) && state.rt?.pc === pc) {
        toast('The voice connection dropped.')
        hangUp()
      }
    })
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    const answer = await fetch(REALTIME_CALLS, { method: 'POST', body: offer.sdp, headers: { Authorization: `Bearer ${session.value}`, 'Content-Type': 'application/sdp' } })
    if (!answer.ok) throw new Error(`OpenAI refused the call (${answer.status}): ${(await answer.text()).slice(0, 300)}`)
    await pc.setRemoteDescription({ type: 'answer', sdp: await answer.text() })
    addLog('sys', 'Voice session started')
  } catch (error) {
    mic?.getTracks().forEach((t) => t.stop())
    await hangUp(false)
    setVoiceUi('off', error.name === 'NotAllowedError' ? 'Microphone permission was denied.' : error.message)
  }
}

async function hangUp(note = true) {
  const rt = state.rt
  state.rt = null
  if (rt) {
    rt.dc.close()
    rt.pc.close()
    rt.mic.getTracks().forEach((t) => t.stop())
    if (note) addLog('sys', 'Voice session ended')
  }
  delete ui.talk.dataset.userSpeaking
  delete ui.talk.dataset.modelSpeaking
  setVoiceUi('off', state.config.voice ? 'Voice is off.' : 'Voice is off on this server: set OPENAI_API_KEY and restart it.')
}

ui.talk.addEventListener('click', () => {
  if (!state.rt) connect()
})
ui.end.addEventListener('click', () => hangUp())
ui.mute.addEventListener('click', () => {
  if (!state.rt) return
  state.rt.muted = !state.rt.muted
  for (const track of state.rt.mic.getAudioTracks()) track.enabled = !state.rt.muted
  ui.mute.textContent = state.rt.muted ? 'Unmute mic' : 'Mute mic'
})

ui.sayForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const text = ui.sayText.value.trim()
  if (!text || !state.rt) return
  ui.sayText.value = ''
  addLog('user', text)
  api(`/u/${state.id}/chat`, { method: 'POST', body: { role: 'user', text } }).catch(() => {})
  send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
  send({ type: 'response.create' })
})

function transcriptBubble(key) {
  const rt = state.rt
  let li = rt.transcripts.get(key)
  if (!li) {
    li = addLog('assistant', '')
    rt.transcripts.set(key, li)
  }
  return li
}

async function onRealtimeEvent(event) {
  const rt = state.rt
  if (!rt) return
  switch (event.type) {
    case 'input_audio_buffer.speech_started':
      ui.talk.dataset.userSpeaking = ''
      break
    case 'input_audio_buffer.speech_stopped':
      delete ui.talk.dataset.userSpeaking
      break
    case 'output_audio_buffer.started':
      ui.talk.dataset.modelSpeaking = ''
      break
    case 'output_audio_buffer.stopped':
    case 'output_audio_buffer.cleared':
      delete ui.talk.dataset.modelSpeaking
      break
    case 'conversation.item.input_audio_transcription.completed':
      if (event.transcript?.trim()) {
        addLog('user', event.transcript.trim())
        api(`/u/${state.id}/chat`, { method: 'POST', body: { role: 'user', text: event.transcript } }).catch(() => {})
      }
      break
    case 'response.output_audio_transcript.delta':
    case 'response.output_text.delta': {
      const li = transcriptBubble(event.item_id)
      li.textContent += event.delta ?? ''
      ui.log.scrollTop = ui.log.scrollHeight
      break
    }
    case 'response.output_audio_transcript.done':
    case 'response.output_text.done': {
      const text = event.transcript ?? event.text ?? ''
      transcriptBubble(event.item_id).textContent = text
      if (text.trim()) api(`/u/${state.id}/chat`, { method: 'POST', body: { role: 'assistant', text } }).catch(() => {})
      break
    }
    case 'response.done':
      await onResponseDone(event.response)
      break
    case 'error':
      addLog('tool bad', `Realtime error: ${event.error?.message ?? 'unknown'}`)
      break
  }
}

/** Runs the response's function calls on the server, returns their outputs, and asks for the next response. */
async function onResponseDone(response) {
  const rt = state.rt
  if (!rt || !response) return
  if (response.usage) {
    api(`/u/${state.id}/usage`, { method: 'POST', body: { sessionId: rt.sessionId, responseId: response.id, status: response.status, usage: response.usage } }).catch(() => {})
  }
  const calls = (response.output ?? []).filter((item) => item.type === 'function_call' && item.status === 'completed')
  if (!calls.length) {
    if (response.status === 'failed') addLog('tool bad', `The response failed: ${response.status_details?.error?.message ?? 'unknown error'}`)
    return
  }
  let changed = false
  for (const call of calls) {
    let result
    try {
      ;({ data: result } = await api(`/u/${state.id}/tool`, { method: 'POST', body: { sessionId: rt.sessionId, name: call.name, arguments: call.arguments, callId: call.call_id } }))
    } catch (error) {
      result = { output: JSON.stringify({ ok: false, error: `The server could not run the tool: ${error.message}` }), event: { tool: call.name, ok: false, error: error.message } }
    }
    toolLine(result.event)
    if (result.event.ok && ['write_screen', 'delete_screen', 'undo', 'remember', 'forget'].includes(call.name)) changed = true
    if (result.event.ok && call.name === 'write_screen') state.path = result.event.path
    if (state.rt !== rt) return
    send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.call_id, output: result.output } })
  }
  send({ type: 'response.create' })
  if (changed) await refresh()
  else {
    const { data } = await api(`/u/${state.id}/stats`)
    state.data.stats = data
    renderStats()
  }
}

// ---------------------------------------------------------------- start

const { data: config } = await api('/config')
state.config = config
setVoiceUi('off', config.voice ? `Voice is off. Model: ${config.model}.` : 'Voice is off on this server: set OPENAI_API_KEY and restart it.')
ui.talk.disabled = !config.voice
await loadPeople()
