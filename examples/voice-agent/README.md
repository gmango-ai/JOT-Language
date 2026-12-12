# JOT voice agent: an app designed for each person, by voice

Talk to a full-duplex voice model (OpenAI Realtime) about who you are and what you need. It designs your app's screens in JOTL v0.5 while you talk and keeps changing them when you ask. Each person gets their own screens, served by their own `jotlang-server`, so the Flutter example app shows each person a different UI, live.

It is also a test bench for the language: every screen the model writes goes through the v0.5 compiler first, and the console counts how often the model's JOTL compiles on the first try, how often the diagnostics let it fix the screen, and which diagnostics it hits. This is a working prototype of RULEBOOK §20 (AI generation): the model's JOTL reference is generated from the compiler's own vocabulary, and the numbers are a validity and token-cost evaluation.

```
 you ──voice──▶ OpenAI Realtime (WebRTC, in the browser)
                    │  write_screen / read_screen / remember … (function calls)
                    ▼
 console ──▶ this server ──compile──▶ errors?  ──▶ diagnostics back to the model, nothing saved
                    │                   ok
                    ▼
        data/users/<id>/screens/*.jot ──▶ jotlang-server (/u/<id>/jotl) ──IR + live reload──▶ Flutter app
```

## Run it

From the repository root:

```bash
npm ci && npm run build                   # the compiler and jotlang-server
cd examples/voice-agent && npm install
OPENAI_API_KEY=sk-... npm start           # http://localhost:8787
```

Open http://localhost:8787, add a person (an id such as `ana`) and press **Start talking**. The browser asks for the microphone; that needs a secure context, which `localhost` is. Without `OPENAI_API_KEY` the console still runs: voice is off, but you can edit screens by hand in **Source** and see them in **Preview**.

The OpenAI key stays on the server. For each conversation the server mints a client secret that expires after 10 minutes and holds the model, voice, tools and instructions (`POST /api/u/<id>/session`). The browser uses that secret to open a WebRTC call to `api.openai.com/v1/realtime/calls`. Function calls arrive on the call's data channel; the console sends each one to this server (`POST /api/u/<id>/tool`), which runs it and returns the output for the model.

### See it in the Flutter app

Each person has an app server at `http://localhost:8787/u/<id>/jotl` (**Copy** in the console's header). From `flutter/jotl_flutter/example`:

```bash
flutter run -d chrome --dart-define=JOTL_SERVER=http://localhost:8787/u/ana/jotl
```

The app shows Ana's screens and reloads whenever the model or you change one. `http://localhost:8787/jotl` serves whoever is picked in the console, so one running app follows the person you switch to; a request with an `X-Jotl-User: <id>` header gets that person instead. The Android emulator reaches your computer at `http://10.0.2.2:8787/u/<id>/jotl`. For a phone on your network, start the server with `HOST=0.0.0.0`; it prints the addresses. Keep using `localhost` for the console, where the microphone works.

Host actions such as `@log_walk` show a snackbar in the example app and a toast in the console's preview: nothing handles them yet.

## The console

- **Conversation**: the transcript of both sides, each tool call (a red line with the diagnostics when a write failed to compile), and the facts the model saved about the person. Type to the model as well as talk. **Mute mic** keeps the session open; **End** closes it.
- **Preview**: the person's screens rendered from the same IR the app gets, at phone, tablet or desktop width, so responsive overrides apply. Buttons navigate between screens. **Undo** reverts the last change (the model's or yours). The preview is an approximation; the Flutter app is the reference renderer.
- **Source**: the JOTL of each screen. **Check and save** compiles first; on errors it lists the diagnostics (click one to select its line) and saves nothing. With a session open, the model is told about your edit.
- **Language test**: first-try validity, retries that compiled, characters per screen, output tokens per response, cached input, the diagnostic codes the model hit, and every write with its try number.

`npm run report` prints the same numbers across everyone, with an example message for each diagnostic code; `npm run report -- --json` gives JSON.

## How the model works with JOTL

The instructions ([`reference.mjs`](./reference.mjs)) give the model:

- its role, short spoken turns, and how to design for this one person (phone first, larger text and a single column for low vision, only what they use);
- the facts saved about the person, every screen's current source, and the end of the last conversation;
- a compact JOTL v0.5 reference: the syntax rules, a vocabulary of tags, variants and attributes generated from the compiler's `TAGS` table, the icon names the Flutter renderer knows (read from its source), and one complete example screen. The tests check that the example compiles with no diagnostics.

The tools ([`tools.mjs`](./tools.mjs)) are `write_screen`, `read_screen`, `list_screens`, `delete_screen`, `undo`, `remember` and `forget`. `write_screen` takes a whole screen. When it does not compile, the model gets each diagnostic with its code, message, hint and source line, and tries again. After three failed tries on one path it is told to stop and say so.

Screens are static: no data bindings, loops or conditions, and no `@post`, because there is no backend for them yet. The host owns the look (RULEBOOK: no colours or fonts in JOTL), so the model adapts layout, density, size, order and wording to the person, not the theme. Per-person theming would need a host or meta extension.

## Files

| File | What it does |
|---|---|
| [`server.mjs`](./server.mjs) | Starts the server. Environment: `OPENAI_API_KEY`, `PORT` (8787), `HOST` (127.0.0.1), `DATA_DIR` (`./data`), `OPENAI_REALTIME_MODEL` (`gpt-realtime-2.1`), `OPENAI_REALTIME_VOICE` (`marin`), `OPENAI_REALTIME_REASONING` (`low`; `none` to leave it out), `OPENAI_TRANSCRIBE_MODEL` (`gpt-4o-mini-transcribe`) |
| [`app.mjs`](./app.mjs) | The routes as one Fetch handler: console API, session minting, tool calls, per-person `jotlang-server` instances |
| [`tools.mjs`](./tools.mjs) | Tool definitions and what each does; compiles before saving |
| [`reference.mjs`](./reference.mjs) | The model's instructions and JOTL reference |
| [`store.mjs`](./store.mjs) | Per-person files: `data/users/<id>/screens/*.jot`, facts, chat, undo history, tool and usage logs |
| [`stats.mjs`](./stats.mjs), [`report.mjs`](./report.mjs) | The language-test numbers, per person and across everyone |
| [`public/`](./public) | The console and its IR preview renderer |
| [`e2e.mjs`](./e2e.mjs), [`test/`](./test) | The browser test and the unit and API tests |

`npm test` runs the tests: the example screens compile, tools refuse uncompilable screens and count tries, people's screens stay apart, sessions are minted with the right settings (with a stand-in OpenAI client), tool calls need a session of the same person, and a write wakes the app waiting for changes.

`npm run e2e` (needs the `playwright` package) drives the console in Chromium through a simulated voice session: a stand-in OpenAI client and a fake WebRTC peer play the model's side, including a write that fails to compile and its fix, so the whole tool-call loop runs without a key or a microphone.

## Limits

- This is a local development tool with no sign-in. Anyone who can reach the server can read and change every person's screens and open voice sessions billed to your key. Keep `HOST` on `127.0.0.1`, or use `0.0.0.0` only on a network you trust. In a real deployment the person would come from your auth, not from the URL.
- Realtime voice is billed per audio and text token; the console's numbers show what a session used.
- Images are placeholders: the model has no image source to point at.
