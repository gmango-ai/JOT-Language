# jotl_flutter

Renders [JOTL](../../README.md) v0.5 documents as native Flutter widgets.

The JOTL compiler turns a `.jot` file into a versioned JSON IR (`"jotl": "0.5"`). This package reads that IR at runtime and builds widgets from it, so a server can send new screens to a released app. The host app's theme owns the look; the document carries structure and semantic variants (`button.primary`, `card.bordered`, `grid.flow`).

Requires Flutter 3.47 or later. The package depends on `material_ui` (see D30 in [`spec/DECISIONS.md`](../../spec/DECISIONS.md)).

## Usage

```bash
npx jotlang compile screen.jot --target ir -o screen.ir.json
```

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

`data.testid` on an element becomes a `ValueKey<String>` on its widget, so widget tests can find it with `find.byKey(const ValueKey('cart'))`. `aria.*` attributes become `Semantics`.

## Tests

```bash
flutter pub get
flutter analyze
flutter test
```

The tests render every case in [`conformance/cases`](../../conformance/cases) at 390, 820 and 1280 px and check grid layouts against the rules in the spec.
