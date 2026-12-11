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
| v0.5 compiler front-end → JSON IR (`packages/compiler/src/v05`) | v0.5 | in progress (G1) |
| Flutter renderer (`flutter/jotl_flutter`) | v0.5 | in progress (G1) |
| HTML compiler, playground, CLI (`packages/compiler`) | v0.4 | legacy, frozen |
| Solid integration (`packages/solid-jotlang`) | v0.4 | legacy, frozen |
| Language server (`packages/lsp`), VS Code extension | v0.4 | legacy; moves to v0.5 in G4 |

The dialect is chosen by target: `--target html` and the Solid plugin read v0.4; the IR and Flutter targets read v0.5 and answer v0.4 syntax with a diagnostic naming the replacement (for example `on_press` → `on.press`).

## Repository

| Path | What it is |
|---|---|
| `spec/` | Language spec, decisions record, the v0.5 post-session draft, the frozen v0.4 rulebook and HTML element mapping |
| `packages/compiler` | `jotlang` on npm: the compiler, the `jotl` CLI and the v0.4 playground |
| `packages/solid-jotlang` | Vite plugin compiling v0.4 `.jot` files to Solid components |
| `packages/lsp`, `packages/vscode-extension` | Language server and VS Code extension (v0.4) |
| `conformance/cases` | Shared v0.5 corpus: each `.jot` has a committed `.ir.json` or `.diagnostics.json`; the compiler and the Flutter renderer both test against it |
| `flutter/jotl_flutter` | Flutter package that renders JOTL IR as native widgets |
| `examples/` | Example projects |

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

Compile a v0.5 file to IR, or check it and get diagnostics as JSON:

```bash
npx jotlang compile page.jot --target ir -o page.ir.json
npx jotlang check page.jot --json
```

The CLI uses the nearest `jotl.config.jot` above the source file for breakpoints. Regenerate the conformance snapshots after an intended change with `JOTL_UPDATE=1 npx vitest run tests/v05` in `packages/compiler`, and review the diff.

The Flutter renderer needs Flutter 3.47 or later (see D30 in `spec/DECISIONS.md`):

```bash
cd flutter/jotl_flutter
flutter pub get
flutter analyze
flutter test      # renders every conformance IR at 390, 820 and 1280 px
```

## Roadmap

- **G1 — Storefront in Flutter.** Merged v0.5 spec; strict v0.5 front-end with structured diagnostics; JSON IR; `jotl_flutter` renderer for every settled tag; conformance corpus shared by the compiler and the renderer; storefront example with goldens at phone, tablet and desktop widths; CI for Node and Flutter.
- **G2 — Data and actions.** Host data context, `&path` interpolation, `~ for` and `~ if`, named host actions, `bind`; a small expression grammar and no client-side script.
- **G3 — AI loop.** An AI-safe profile, a vocabulary reference generated from the compiler, diagnostics shaped for model retries, and an evaluation of first-try validity and token cost against JSON widget trees.
- **G4 — Tooling and targets.** LSP and TextMate grammar on the v0.5 front-end, idiomatic Dart code generation, a v0.4 → v0.5 codemod, components, and a decision on the web target.

See [`KICKOFF.md`](./KICKOFF.md) for the contributor briefing.

## License

MIT
