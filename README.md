# JOTL

JOTL is a compact, sigil-based markup language for user interfaces. A `.jot` document describes structure and semantic kinds ("a primary button", "a four-column product grid on desktop"); the compiler validates it and produces a versioned JSON IR; a Flutter app renders the IR as native widgets.

```jotl
>> document:
  > header:
    > flex [dir=row justify=between align=center]:
      > heading.3: Lumen <
      > button.primary [on.press=@openCart]: Cart <
    <
  < header
  > grid.flow [cols=1 cols^tablet=2 cols^desktop=4 gap=md]:
    > card.bordered:
      !> image [src="tote.jpg" alt="Canvas tote" ratio=1]
      > heading.4: Canvas tote <
      > text: **$48** /> badge.success: New </ <
    <
  < grid.flow
<< document
```

The main use case: a model on a server writes JOTL, the compiler checks it and returns precise diagnostics when it is wrong, and a Flutter client renders the result. JOTL is meant to be shorter than the equivalent HTML or JSON widget tree and easier for people and models to read.

## Status

The language is at **v0.5 (draft)**. Work is organised around goals. **G1 — Storefront in Flutter** (a hand-written v0.5 screen rendered natively, under test) and **G2 — Live storefront from the server** (screens rendered with live data on a Node server and loaded by the app at run time, so the UI changes without an app release) are done.

| Part | Dialect | Status |
|---|---|---|
| Spec: [`spec/RULEBOOK.md`](./spec/RULEBOOK.md), [`spec/DECISIONS.md`](./spec/DECISIONS.md), [`spec/PROTOCOL.md`](./spec/PROTOCOL.md) | v0.5 | draft; §1–§18 settled (including data references and control flow); components and AI profile TBD |
| v0.5 compiler front-end → JSON IR and Dart (`packages/compiler/src/v05`) | v0.5 | working; covers the settled sections, and renders templates with data |
| Server (`packages/server`, `jotlang-server`) | v0.5 | working; file routes, data loaders, `@post` actions, ETag/304 |
| Flutter renderer (`flutter/jotl_flutter`) and example app | v0.5 | working; every settled tag, goldens of the storefront, remote mode with cache and offline fallback |
| HTML compiler, playground, CLI (`packages/compiler`) | v0.4 | legacy, frozen |
| Solid integration (`packages/solid-jotlang`) | v0.4 | legacy, frozen |
| Language server (`packages/lsp`), Zed extension (`packages/zed-extension`), Tree-sitter grammar (`packages/tree-sitter-jotl`) | v0.5 | working: diagnostics, completions and hover; v0.4 features under the `jotlang-v04` language id |
| VS Code extension (`packages/vscode-extension`) | v0.5 / v0.4 | v0.5 language server; highlighting is still the v0.4 grammar |

The dialect is chosen by target: `--target html` and the Solid plugin read v0.4; the IR and Flutter targets read v0.5 and answer v0.4 syntax with a diagnostic naming the replacement (for example `on_press` → `on.press`).

## Getting started (Flutter)

![The storefront example rendered by jotl_flutter at 1280 px](./flutter/jotl_flutter/test/goldens/storefront-1280.png)

The screen above is [`examples/storefront/storefront.jot`](./examples/storefront/storefront.jot), rendered by the example app in [`flutter/jotl_flutter/example`](./flutter/jotl_flutter/example). To run it (Flutter only; the compiled screen is committed):

```bash
cd flutter/jotl_flutter/example
flutter pub get
flutter run -d chrome
```

For your own app:

0. Build the compiler from this repository with `npm ci && npm run build`. The v0.5 compiler is not on npm yet: the published `jotlang` 0.6 is the v0.4 HTML compiler. Inside the repository, `npx jotlang` runs your build; elsewhere, run `node <repo>/packages/compiler/dist/jotl.mjs`.

1. Write a screen in JOTL and check it. Errors come with line, column and a hint; `--json` gives them as data.

   ```bash
   npx jotlang check screen.jot
   ```

2. Compile it. Choose the form by how the screen reaches the app:

   ```bash
   # A widget compiled into the app: lib/screen.jot.dart defines ScreenView.
   npx jotlang compile screen.jot --target flutter-dart -o lib/screen.jot.dart
   # IR to load or receive at run time, for example from a server.
   npx jotlang compile screen.jot --target ir -o assets/screen.ir.json
   ```

3. Add the renderer. It is not on pub.dev yet, so depend on it from git:

   ```yaml
   dependencies:
     jotl_flutter:
       git:
         url: https://github.com/Thaumonaut/JOTL.git
         path: flutter/jotl_flutter
   ```

4. Render it, and decide in your code what actions and links do:

   ```dart
   import 'package:jotl_flutter/jotl_flutter.dart';
   import 'screen.jot.dart';

   ScreenView(
     onEvent: (JotlEvent e) => handle(e.action.name, e.action.args, e.value),
     onLink: (String url, JotlNode node) => navigate(url),
     imageBuilder: (context, src, node) => Image.network('https://cdn.example.com/$src'),
   );

   // Or, with IR received at run time:
   JotlView(document: JotlDocument.parse(irJson), onEvent: ...);
   ```

The look comes from your app's `ThemeData`; the document only names semantic kinds such as `button.primary` or `card.bordered`. [`flutter/jotl_flutter/README.md`](./flutter/jotl_flutter/README.md) lists every option, and [`spec/ELEMENT_MAPPING_FLUTTER.md`](./spec/ELEMENT_MAPPING_FLUTTER.md) shows which widget each element becomes.

## Server-driven UI

A Flutter app can load its screens from a server instead of bundling them. The server keeps the `.jot` templates, fills them with data per request (`&product.name`, `~ for`, `~ if`) and sends plain IR; the app renders it and follows built-in actions: `@navigate`, `@back`, `@reload`, `@open` and `@post` for forms and buttons. Layout, copy, data and flows made of screens, links and forms then change on the server, and installed apps show the change on their next load. New widget kinds, device features and app-specific actions still need an app release. The IR is data with no script, so this is server-driven UI rather than downloaded code.

```jot
% screens/index.jot on the server
>> document:
  > grid.flow [cols=1 cols^tablet=2 cols^desktop=4 gap=md]:
    ~ for (&products as $p):
      > card.bordered [on.press=@navigate($p.path)]:
        > heading.4: $p.name <
        > text: **$p.priceLabel** <
        ~ if ($p.soldOut):
          > button [disabled=true]: Sold out <
        ~ else:
          > button.primary [on.press=@post("/cart/add", $p.id)]: Add to cart <
        ~<
      <
    ~<
  <
<< document
```

```ts
// server.mjs
const jotl = createJotlServer({
  screens: './screens',
  load: { '/': async () => ({ products: await db.products() }) },
  actions: { '/cart/add': async ({ args }) => { await cart.add(args[0]) } }, // the app reloads the screen
})
createServer(toNodeHandler(jotl.handle)).listen(8787)
```

```dart
// The app
JotlRemote(
  baseUrl: Uri.parse('https://shop.example/jotl'),
  fallbacks: {'/': StorefrontView.document}, // bundled, for a first launch offline
  child: MaterialApp(home: const JotlRemoteScreen(path: '/')),
)
```

- [`examples/server`](./examples/server) runs the Lumen storefront this way end to end, with a cart, product pages, checkout and a browser test. Its README covers running it with the example app on the web, in the Android emulator (`http://10.0.2.2:8787/jotl`) and in the iOS simulator. Plain HTTP is for development only.
- [`examples/voice-agent`](./examples/voice-agent) has a voice model (OpenAI Realtime) design each person's screens while they talk: it writes JOTL, the compiler checks every screen before it is saved, and each person's own `jotlang-server` serves them to the example app with live reload. Its console also measures how often the model's JOTL compiles on the first try.
- [`packages/server/README.md`](./packages/server/README.md) documents `jotlang-server`. It runs on Node, Bun, Deno and Hono.
- [`flutter/jotl_flutter/README.md`](./flutter/jotl_flutter/README.md#screens-from-a-server) documents remote mode: caching, offline fallbacks, auth headers and host actions.
- [`spec/PROTOCOL.md`](./spec/PROTOCOL.md) is the wire protocol, and RULEBOOK §17–§18 the template language. A missing data path is a compile-time diagnostic with a source span, and data values are always text, never markup.

Check a template without data, or render it with a JSON file:

```bash
npx jotlang check screens/index.jot --template
npx jotlang compile screens/index.jot --target ir --data sample.json
```

## Repository

| Path | What it is |
|---|---|
| `spec/` | Language spec, decisions record, the v0.5 post-session draft, the frozen v0.4 rulebook and HTML element mapping |
| `packages/compiler` | `jotlang` on npm: the compiler, the `jotl` CLI and the v0.4 playground |
| `packages/server` | `jotlang-server`: serves `.jot` screens rendered with data to apps |
| `packages/solid-jotlang` | Vite plugin compiling v0.4 `.jot` files to Solid components |
| `packages/lsp` | Language server: v0.5, with v0.4 under the `jotlang-v04` language id |
| `packages/tree-sitter-jotl`, `packages/zed-extension` | Tree-sitter grammar for v0.5 and the Zed extension built on it |
| `packages/vscode-extension` | VS Code extension |
| `conformance/cases` | Shared v0.5 corpus: each `.jot` has a committed `.ir.json` or `.diagnostics.json`; the compiler and the Flutter renderer both test against it |
| `flutter/jotl_flutter` | Flutter package that renders JOTL IR as native widgets |
| `examples/` | Example projects: `examples/storefront` is the G1 screen, `examples/server` the G2 server, `examples/voice-agent` a voice model that writes each person's screens |
| `flutter/jotl_flutter/example` | Flutter app showing the storefront, bundled or from `examples/server` |

## Development

Requires Node 20 or later.

```bash
npm ci            # install and link the workspaces
npm run build     # build every package
npm test          # compiler, server, LSP and Solid test suites
npm run typecheck
npm run dev       # v0.4 HTML playground
```

Compile a v0.4 file to HTML (the npm binary is `jotlang`; the standalone release binaries are named `jotl`):

```bash
npx jotlang compile page.jot -o page.html
```

Compile a v0.5 file to IR or to a Dart widget, or check it and get diagnostics as JSON:

```bash
npx jotlang compile page.jot --target ir -o page.ir.json
npx jotlang compile page.jot --target flutter-dart -o lib/page.jot.dart
npx jotlang check page.jot --json
```

The CLI uses the nearest `jotl.config.jot` above the source file for breakpoints. Regenerate the conformance snapshots after an intended change with `JOTL_UPDATE=1 npx vitest run tests/v05` in `packages/compiler`, and review the diff.

The Flutter renderer needs Flutter 3.47 or later (see D30 in `spec/DECISIONS.md`):

```bash
cd flutter/jotl_flutter
flutter pub get
flutter analyze
flutter test      # renders every conformance IR at 390, 820 and 1280 px, plus storefront goldens
```

The server-driven storefront has a browser end-to-end test: build the example app for the web and run `node examples/server/e2e.mjs` (see [`examples/server`](./examples/server#end-to-end-test)).

After changing the renderer's look on purpose, update the goldens with `flutter test --update-goldens test/storefront_test.dart` and review the images. After changing `examples/storefront/storefront.jot`, regenerate its IR and the example app's Dart file with the commands at the top of `packages/compiler/tests/v05/storefront.test.ts`; that test fails while either is out of date.

## Roadmap

- **G1 — Storefront in Flutter.** Merged v0.5 spec; strict v0.5 front-end with structured diagnostics; JSON IR; `jotl_flutter` renderer for every settled tag; conformance corpus shared by the compiler and the renderer; storefront example with goldens at phone, tablet and desktop widths; CI for Node and Flutter.
- **G2 — Live storefront from the server.** Data references, `~ for` and `~ if`, a small expression grammar with no client-side script, built-in actions (`@navigate`, `@back`, `@reload`, `@open`, `@post`), `jotlang-server`, the wire protocol, Flutter remote mode with caching and offline fallbacks, and a browser end-to-end test. Later: push updates, offline actions, client-side state beyond form fields.
- **G3 — AI loop.** An AI-safe profile, a vocabulary reference generated from the compiler, diagnostics shaped for model retries, and an evaluation of first-try validity and token cost against JSON widget trees.
- **G4 — Tooling and targets.** LSP and TextMate grammar on the v0.5 front-end, idiomatic Dart code generation, a v0.4 → v0.5 codemod, components, and a decision on the web target.

See [`KICKOFF.md`](./KICKOFF.md) for the contributor briefing.

## License

MIT
