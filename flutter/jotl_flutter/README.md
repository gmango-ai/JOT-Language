# jotl_flutter

Renders [JOTL](../../README.md) v0.5 documents as native Flutter widgets.

The JOTL compiler turns a `.jot` file into a versioned JSON IR (`"jotl": "0.5"`). This package reads that IR at runtime and builds widgets from it, so a server can send new screens to a released app. The host app's theme owns the look; the document carries structure and semantic variants (`button.primary`, `card.bordered`, `grid.flow`).

Requires Flutter 3.47 or later. The package depends on `material_ui` (see D30 in [`spec/DECISIONS.md`](../../spec/DECISIONS.md)).

## Usage

The compiler offers two forms. Both render through `JotlView`.

```bash
# IR, loaded or received at run time
npx jotlang compile screen.jot --target ir -o screen.ir.json
# A Dart file with the IR embedded and a ScreenView widget wrapping JotlView
npx jotlang compile screen.jot --target flutter-dart -o lib/screen.jot.dart
```

With the IR:

```dart
import 'package:jotl_flutter/jotl_flutter.dart';

final JotlDocument doc = JotlDocument.parse(irJsonString);

JotlView(
  document: doc,
  onEvent: (JotlEvent e) {
    // e.event is 'press', 'submit', 'change', …; e.action is the @action from the document.
    print('${e.event} → ${e.action.name} ${e.action.args}');
  },
  onLink: (String url, JotlNode node) => openUrl(url), // your navigation code
  imageBuilder: (context, src, node) => Image.asset(src),
);
```

| Option | Purpose |
|---|---|
| `theme` | `JotlTheme`: spacing scale, flow-grid and carousel defaults, maximum content width |
| `onEvent` | Called for `on.press`, `on.submit`, `on.change`, `on.input`, `on.focus`, `on.blur` |
| `onLink` | Called for `link` elements and `#'text'[url=…]` |
| `imageBuilder`, `iconResolver` | Map `src` and icon names to your assets |
| `scrollable`, `padding`, `width` | Layout of the view itself; `width` overrides the viewport width used for responsive overrides |

The generated `ScreenView` (named after the file) takes the same options except `document`.

`jotlPlaceholderImage` is an `imageBuilder` for prototypes and tests: a gradient derived from `src` with an icon guessed from the file name, with no network access.

`data.testid` on an element becomes a `ValueKey<String>` on its widget, so widget tests can find it with `find.byKey(const ValueKey('cart'))`. `aria.*` attributes become `Semantics`; on a button, `aria.label` becomes the button's name.

## Tests

```bash
flutter pub get
flutter analyze
flutter test
```

The tests render every case in [`conformance/cases`](../../conformance/cases) at 390, 820 and 1280 px and check grid layouts against the rules in the spec. `test/storefront_test.dart` renders [`examples/storefront`](../../examples/storefront) with the SDK's Roboto and Material Icons fonts and compares it with the goldens in `test/goldens` (0.2 % pixel tolerance; Linux only, as in CI); update them with `flutter test --update-goldens test/storefront_test.dart`.

## Example

[`example/`](./example) is a Flutter app that shows the storefront, with actions and links reported in a snack bar. `flutter run -d chrome` in that directory starts it.
