# JOTL — contributor briefing (v0.5)

## What JOTL is now

JOTL is a markup language for user interfaces whose primary target is **Flutter**. A `.jot` file is parsed and validated by the compiler into a versioned JSON IR, and the `jotl_flutter` package renders that IR as native widgets at runtime. The main use case is generated UI: a model writes JOTL, the compiler returns structured diagnostics or IR, and a Flutter app renders it.

The v0.4 HTML compiler and the Solid integration still work and their tests still run, but they implement the old dialect and are frozen. Do not change them.

## Read first

1. [`spec/RULEBOOK.md`](./spec/RULEBOOK.md) — the v0.5 language. Authoritative.
2. [`spec/DECISIONS.md`](./spec/DECISIONS.md) — every choice made where the draft was silent or ambiguous. Cite these (Dn) in code comments and tests where they matter.
3. [`spec/drafts/v0.5-post-session.md`](./spec/drafts/v0.5-post-session.md) — the design session's draft, kept verbatim for reference.
4. `spec/IR.md` and `spec/ELEMENT_MAPPING_FLUTTER.md` once they exist (G1 phases 2 and 3).

`spec/RULEBOOK-v0.4.md` and `spec/ELEMENT_MAPPING_HTML.md` describe the legacy pipeline only. Code comments in the legacy packages that cite `spec/RULEBOOK.md` mean the v0.4 file.

## Current goal: G1 — Storefront in Flutter

Done when:

1. `spec/RULEBOOK.md` is the merged v0.5 spec and open questions are recorded in `spec/DECISIONS.md`.
2. `jotl compile examples/storefront/storefront.jot --target ir` emits IR with no diagnostics, and `jotl check --json` reports structured diagnostics for invalid input.
3. Every code sample in draft §2–§8 is a conformance case with a committed IR snapshot or a committed diagnostic. Nothing is silently ignored.
4. `flutter test` passes in `flutter/jotl_flutter`: every conformance IR renders at 390, 820 and 1280 px, with layout assertions for flex, grid, stack and carousel and goldens of the storefront.
5. A demo app shows the storefront.
6. CI runs the Node and Flutter suites on every push; the legacy suites stay green with their sources untouched.

## Architecture

```
.jot (v0.5) ─► parse (spans, recovery) ─► validate (vocabulary) ─► IR (JSON, "jotl": "0.5")
                                                │                     ├─► jotl_flutter (runtime renderer)
                                           diagnostics (JSON)         └─► --target flutter-dart (wrapper embedding the IR)
legacy: .jot (v0.4) ─► packages/compiler/src/parser ─► HTML / Solid   (frozen)
```

- **One front-end.** All v0.5 parsing, validation and normalisation happens once, in `packages/compiler/src/v05/`. Backends walk the IR; they never re-parse JOTL text.
- **The IR is fully resolved.** Inline content is spans, grid tracks and placements are structured, lengths are pixels, durations are milliseconds, defaults are applied. Invalid input never reaches the IR.
- **Vocabulary is data.** Tags, variants, attributes, value kinds and content models live in `src/v05/vocab.ts`. The validator, the future LSP and the generated AI reference read the same table.
- **Widget semantics live in Dart.** The renderer's `Jotl*` widgets are the only place a tag's look and layout is defined. `--target flutter-dart` emits a thin `StatelessWidget` that embeds the IR.
- **The host owns the look** (D1). `JotlTheme` derives spacing, text styles and variant appearance from the app's `ThemeData`. `class` and `>> style` are web-only data.

## Layout

```
spec/                      RULEBOOK.md, DECISIONS.md, IR.md, ELEMENT_MAPPING_*.md, drafts/
conformance/cases/         NNN-name.jot + NNN-name.ir.json | NNN-name.diagnostics.json
packages/compiler/
  src/v05/                 v0.5 front-end (new)
  src/parser, src/compiler, src/runtime   v0.4 pipeline (frozen)
  tests/v05/               conformance and unit tests for the v0.5 front-end
  tests/examples, tests/expected          v0.4 HTML fixtures (frozen)
flutter/jotl_flutter/      Flutter renderer package, tests, goldens, example app
examples/storefront/       the G1 acceptance document
```

## Working rules

- **Strict, with a fix.** Anything the front-end does not understand is a diagnostic with a code, a range and, where possible, a hint. Never drop input silently.
- **Conformance first.** A new rule starts as a case in `conformance/cases/`: the `.jot`, then the expected IR or diagnostics. Both the Node suite and the Flutter suite read the same files.
- **Do not touch the legacy pipeline.** `packages/compiler/src/parser/**`, `src/compiler/html-codegen.ts`, `src/runtime/**`, `packages/solid-jotlang/**`, `packages/lsp/**`, `packages/vscode-extension/**` and the v0.4 fixtures stay as they are in G1.
- **Spec changes go through DECISIONS.** If the rulebook is silent or wrong, add or amend a decision and update the rulebook in the same change.

## Self-check after each change

```bash
npm run build && npm test && npm run typecheck
cd flutter/jotl_flutter && flutter analyze && flutter test
```

## When to stop and ask

Stop and ask instead of guessing when a draft sample contradicts the rulebook, when a new sigil or syntax form seems necessary, or when a decision in `DECISIONS.md` looks wrong in practice. Do not stop for implementation approach, message wording, or edge cases the conformance corpus already covers.

## After G1

- **G2 — Data and actions:** data context, `&path`, `~ for` / `~ if`, host actions, `bind`, an expression grammar.
- **G3 — AI loop:** AI-safe profile, generated vocabulary reference, retry-friendly diagnostics, evaluation against JSON widget trees and existing Flutter server-driven UI packages.
- **G4 — Tooling and targets:** v0.5 LSP and grammar, idiomatic Dart codegen, v0.4 → v0.5 codemod, components, web target decision.
