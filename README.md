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

The language is at **v0.5 (draft)**. Work is organised around goal **G1 — Storefront in Flutter**: a hand-written v0.5 storefront screen rendering natively in Flutter, end to end, under test.

| Part | Dialect | Status |
|---|---|---|
| Spec: [`spec/RULEBOOK.md`](./spec/RULEBOOK.md), [`spec/DECISIONS.md`](./spec/DECISIONS.md) | v0.5 | draft; §1–§16 settled, references, control flow, components and AI profile TBD |
| v0.5 compiler front-end → JSON IR and Dart (`packages/compiler/src/v05`) | v0.5 | working; covers the settled sections |
| Flutter renderer (`flutter/jotl_flutter`) and example app | v0.5 | working; every settled tag, goldens of the storefront |
| HTML compiler, playground, CLI (`packages/compiler`) | v0.4 | legacy, frozen |
| Solid integration (`packages/solid-jotlang`) | v0.4 | legacy, frozen |
| Language server (`packages/lsp`), VS Code extension | v0.4 | legacy; moves to v0.5 in G4 |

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

## Repository

| Path | What it is |
|---|---|
| `spec/` | Language spec, decisions record, the v0.5 post-session draft, the frozen v0.4 rulebook and HTML element mapping |
| `packages/compiler` | `jotlang` on npm: the compiler, the `jotl` CLI and the v0.4 playground |
| `packages/solid-jotlang` | Vite plugin compiling v0.4 `.jot` files to Solid components |
| `packages/lsp`, `packages/vscode-extension` | Language server and VS Code extension (v0.4) |
| `conformance/cases` | Shared v0.5 corpus: each `.jot` has a committed `.ir.json` or `.diagnostics.json`; the compiler and the Flutter renderer both test against it |
| `flutter/jotl_flutter` | Flutter package that renders JOTL IR as native widgets |
| `examples/` | Example projects; `examples/storefront` is the G1 screen |
| `flutter/jotl_flutter/example` | Flutter app showing the storefront |

## Development

Requires Node 20 or later.

```bash
npm ci            # install and link the workspaces
npm run build     # build every package
npm test          # compiler, LSP and Solid test suites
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

After changing the renderer's look on purpose, update the goldens with `flutter test --update-goldens test/storefront_test.dart` and review the images. After changing `examples/storefront/storefront.jot`, regenerate its IR and the example app's Dart file with the commands at the top of `packages/compiler/tests/v05/storefront.test.ts`; that test fails while either is out of date.

## Roadmap

- **G1 — Storefront in Flutter.** Merged v0.5 spec; strict v0.5 front-end with structured diagnostics; JSON IR; `jotl_flutter` renderer for every settled tag; conformance corpus shared by the compiler and the renderer; storefront example with goldens at phone, tablet and desktop widths; CI for Node and Flutter.
- **G2 — Data and actions.** Host data context, `&path` interpolation, `~ for` and `~ if`, named host actions, `bind`; a small expression grammar and no client-side script.
- **G3 — AI loop.** An AI-safe profile, a vocabulary reference generated from the compiler, diagnostics shaped for model retries, and an evaluation of first-try validity and token cost against JSON widget trees.
- **G4 — Tooling and targets.** LSP and TextMate grammar on the v0.5 front-end, idiomatic Dart code generation, a v0.4 → v0.5 codemod, components, and a decision on the web target.

See [`KICKOFF.md`](./KICKOFF.md) for the contributor briefing.

## License

MIT
