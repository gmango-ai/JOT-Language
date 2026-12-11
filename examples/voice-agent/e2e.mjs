// Browser test of the console with a simulated voice session: a stand-in
// OpenAI client mints the session, and a fake WebRTC peer plays the model's
// events (transcripts, a write that fails to compile, its fix, a fact), so the
// whole tool-call loop runs without a key or a microphone.
//
//   node examples/voice-agent/e2e.mjs        # needs the `playwright` package
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toNodeHandler } from 'jotlang-server'
import { createApp } from './app.mjs'
import { EXAMPLE_SCREEN } from './reference.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const minted = []
const fakeOpenAI = { realtime: { clientSecrets: { create: async (params) => (minted.push(params), { value: 'ek_test123', expires_at: 1, session: {} }) } } }
const dataDir = mkdtempSync(join(tmpdir(), 'jot-voice-e2e-'))
const app = createApp({ dataDir, openai: fakeOpenAI })
const server = createServer(toNodeHandler(app.handle))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const BASE = `http://127.0.0.1:${server.address().port}`
let passed = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  passed++
  console.log(`ok ${passed} - ${msg}`)
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  let callAuth = null
  await page.route('https://api.openai.com/v1/realtime/calls', async (route) => {
    callAuth = route.request().headers()['authorization']
    await route.fulfill({ status: 201, contentType: 'application/sdp', body: 'v=0\r\nfake-answer\r\n' })
  })
  await page.route('https://fonts.googleapis.com/**', (r) => r.abort())
  await page.addInitScript(() => {
    window.__sent = []
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext()
      return ctx.createMediaStreamDestination().stream
    }
    class FakeChannel extends EventTarget {
      readyState = 'connecting'
      send(data) { window.__sent.push(JSON.parse(data)) }
      close() { this.readyState = 'closed' }
    }
    class FakePC extends EventTarget {
      connectionState = 'new'
      addTrack() {}
      createDataChannel() { this.dc = new FakeChannel(); window.__dc = this.dc; return this.dc }
      async createOffer() { return { type: 'offer', sdp: 'v=0\r\nfake-offer\r\n' } }
      async setLocalDescription() {}
      async setRemoteDescription(d) { window.__answer = d.sdp; setTimeout(() => { this.dc.readyState = 'open'; this.dc.dispatchEvent(new Event('open')) }, 10) }
      close() { this.connectionState = 'closed' }
    }
    window.RTCPeerConnection = FakePC
    window.__emit = (event) => window.__dc.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }))
  })

  await page.goto(BASE)
  await page.fill('#new-person', 'ana')
  await page.click('#add-person button')
  await page.waitForFunction(() => document.querySelector('#app-url').textContent.endsWith('/u/ana/jotl'))
  ok(await page.isEnabled('#talk'), 'talk button enabled when the server has a key')

  await page.click('#talk')
  await page.waitForFunction(() => document.querySelector('#talk').dataset.state === 'live')
  ok(callAuth === 'Bearer ek_test123', `browser sent the ephemeral secret to /v1/realtime/calls (${callAuth})`)
  const session = minted.at(-1).session
  ok(session.model === 'gpt-realtime-2.1' && session.tools.length === 7 && session.reasoning?.effort === 'low', 'session minted with model, 7 tools, reasoning low')
  ok(session.instructions.includes('<screen path="/">') && session.instructions.includes('JOTL v0.5'), `instructions carry the screens and reference (${session.instructions.length} chars)`)

  const emit = (e) => page.evaluate((e) => window.__emit(e), e)
  await emit({ type: 'input_audio_buffer.speech_started' })
  ok(await page.evaluate(() => 'userSpeaking' in document.querySelector('#talk').dataset), 'talk button shows the person speaking')
  await emit({ type: 'input_audio_buffer.speech_stopped' })
  await emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'I walk my dog twice a day. Make me a page to track walks.' })
  await emit({ type: 'response.output_audio_transcript.delta', item_id: 'a1', delta: 'On ' })
  await emit({ type: 'response.output_audio_transcript.delta', item_id: 'a1', delta: 'it.' })
  await emit({ type: 'response.output_audio_transcript.done', item_id: 'a1', transcript: 'On it.' })

  const broken = EXAMPLE_SCREEN.replace('> section [gap=sm pad=md]:', '> section [gap=sm pad=md]:\n    > blink: hi <')
  const call = (id, name, args) => ({ type: 'function_call', status: 'completed', name, call_id: id, arguments: JSON.stringify(args) })
  await emit({ type: 'response.done', response: { id: 'r1', status: 'completed', output: [call('c1', 'write_screen', { path: '/walks', source: broken })], usage: { input_tokens: 5000, output_tokens: 900, input_token_details: { cached_tokens: 0 }, output_token_details: { audio_tokens: 20 } } } })
  await page.waitForFunction(() => window.__sent.some((e) => e.item?.call_id === 'c1'))
  let sent = await page.evaluate(() => window.__sent)
  const out1 = JSON.parse(sent.find((e) => e.item?.call_id === 'c1').item.output)
  ok(out1.ok === false && out1.saved === false && /blink/.test(out1.diagnostics), `model got diagnostics back: ${out1.diagnostics.split('\n')[0]}`)
  ok(sent.at(-1).type === 'response.create', 'a response.create followed the tool output')
  ok(await page.locator('#log li.tool.bad').count() === 1, 'console log shows the failed write')

  await emit({ type: 'response.done', response: { id: 'r2', status: 'completed', output: [
    call('c2', 'write_screen', { path: '/walks', source: EXAMPLE_SCREEN }),
    call('c3', 'remember', { fact: 'Walks the dog twice a day.' }),
  ], usage: { input_tokens: 7000, output_tokens: 1200, input_token_details: { cached_tokens: 4800 }, output_token_details: { audio_tokens: 0 } } } })
  await page.waitForFunction(() => window.__sent.some((e) => e.item?.call_id === 'c3'))
  sent = await page.evaluate(() => window.__sent)
  ok(JSON.parse(sent.find((e) => e.item?.call_id === 'c2').item.output).saved === '/walks', 'retry compiled and saved /walks')
  ok(sent.filter((e) => e.type === 'response.create').length === 2, 'one response.create per response with calls')
  await page.waitForFunction(() => document.querySelector('#frame h2')?.textContent.includes('Good morning'))
  ok(true, 'the preview switched to /walks and rendered it')
  ok((await page.textContent('#facts')).includes('Walks the dog twice a day.'), 'fact shows in the console')
  ok((await page.locator('#screens button').allTextContents()).join(',') === '/,/walks', 'screen chips list / and /walks')
  const ir = await (await fetch(`${BASE}/u/ana/jotl/walks`, { headers: { 'JOTL-Accept': '0.5' } })).json()
  ok(ir.meta?.title === 'Today', 'the app endpoint serves the new screen as IR')

  await page.click('[data-tab=stats]')
  await page.waitForTimeout(400)
  const kpi = await page.textContent('#kpis')
  ok(kpi.includes('0%') && kpi.includes('100%'), `stats: first try 0%, retries 100% (${kpi.replace(/\s+/g, ' ').slice(0, 120)})`)
  ok((await page.textContent('#codes')).length > 5, `error codes listed: ${(await page.textContent('#codes')).slice(0, 60)}`)
  ok(await page.locator('#writes tr').count() === 2, 'every write table has 2 rows')

  // Hand edit with an error, then a fix; a fixed edit tells the live model.
  await page.click('[data-tab=source]')
  await page.selectOption('#source-path', '/walks')
  await page.fill('#source', broken)
  await page.click('#source-save')
  await page.waitForSelector('#source-diags li')
  ok((await page.textContent('#source-diags')).includes('blink'), 'hand edit with an error shows diagnostics and is not saved')
  await page.fill('#source', EXAMPLE_SCREEN.replace('Good morning, Maya', 'Good morning, Ana'))
  await page.click('#source-save')
  await page.waitForFunction(() => document.querySelector('#source-diags').textContent.startsWith('Saved'))
  sent = await page.evaluate(() => window.__sent)
  ok(sent.some((e) => e.item?.role === 'system' && e.item.content[0].text.includes('Good morning, Ana')), 'the live model is told about the hand edit')

  // Typed message goes into the conversation.
  await page.fill('#say-text', 'Bigger text please')
  await page.click('#say-send')
  sent = await page.evaluate(() => window.__sent)
  ok(sent.at(-2).item?.content?.[0]?.text === 'Bigger text please' && sent.at(-1).type === 'response.create', 'typed message sent as a user item plus response.create')

  await page.click('[data-tab=preview]')
  await page.click('#undo')
  await page.waitForTimeout(400)
  ok((await page.textContent('#frame')).includes('Good morning, Maya'), 'undo restores the previous version')

  await page.click('#end')
  ok(await page.evaluate(() => document.querySelector('#talk').dataset.state) === 'off', 'End stops the session')
  const chat = await (await fetch(`${BASE}/api/u/ana/state`)).json()
  ok(chat.chat.length === 3, `chat saved (${chat.chat.map((m) => m.role).join(',')})`)
  ok(chat.stats.responses === 2 && chat.stats.cachedTokens === 4800, 'usage logged')
  const unexpected = errors.filter((e) => !/net::ERR_FAILED|status of 422/.test(e))
  ok(unexpected.length === 0, `no page errors ${JSON.stringify(unexpected)}`)
} finally {
  await browser.close()
  server.close()
  await app.close()
  rmSync(dataDir, { recursive: true, force: true })
}
console.log(`\n${passed} checks passed`)
