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

## Screens from a server

`package:jotl_flutter/remote.dart` loads screens from a JOTL server such as [`jotlang-server`](../../packages/server), so layout, copy, data and flows change on the server without an app release. The protocol is in [`spec/PROTOCOL.md`](../../spec/PROTOCOL.md).

```dart
import 'package:jotl_flutter/remote.dart';
import 'package:jotl_flutter/remote_io.dart'; // JotlFileCache (not on the web)

JotlRemote(
  baseUrl: Uri.parse('https://shop.example/app'),
  headers: () async => {'Authorization': 'Bearer ${await auth.token()}'},
  cache: JotlFileCache(cacheDir),                  // screens survive restarts; in memory by default
  fallbacks: {'/': StorefrontView.document},       // bundled screens for a first launch offline
  onEvent: (JotlEvent e) => handleHostAction(e),   // actions that are not built in
  onLink: (String url, JotlNode node) => launchUrl(Uri.parse(url)),
  child: MaterialApp(home: const JotlRemoteScreen(path: '/')),
)
```

- **Built-in actions** (D38) need no app code: `@navigate("/path")` pushes a screen (the system back button works), `@back` pops, `@reload` refetches, `@open(url)` goes to `onLink`, and `@post("/path", …)` sends `{"args": [...], "form": {...}}` and follows the server's answer: new IR, `{"navigate": "/path"}` or `204` to reload (D39). A `link` whose `url` is a path opens that screen. Every other action goes to `onEvent`.
- **Caching.** A screen shows its saved copy at once, then checks the server with `If-None-Match`. It checks again on pull-to-refresh, when the app resumes, and when a screen it opened closes.
- **Live reload** (D42). Against a development server (`createJotlServer({ dev: true })`), every open screen reloads as soon as a `.jot` or data file is saved, with the navigation stack kept. It works in release builds too, since only development servers ask for it; `live: false` turns it off.
- **Errors on the device** (D43). A screen that does not compile shows its problems in place of the screen: `file:line:column`, the message, the hint and the source line. Save the fix and the screen comes back. Production servers send no details, so users never see this view.
- **Offline and failures** (D41). Without the server, a screen shows its cached copy, then the bundled fallback for its path, then `errorBuilder` with a retry button. A failed `@post` keeps the screen and shows a snack bar, or calls `onError`.
- **Newer servers.** In release builds a tag this version does not know renders its children or text, so a screen from a newer server degrades instead of showing an error (`JotlTheme.markUnsupported`, on in debug builds).
- `screenBuilder`, `loadingBuilder`, `errorBuilder` and `routeBuilder` replace the default `Scaffold`, spinner, error view and `MaterialPageRoute`.

## Screens on the device

`JotlLocalClient` is a JOTL server inside the app: give it to `JotlRemote` as its `httpClient` and everything above (caching, navigation, live updates) works unchanged, with no server at request time (`spec/PROTOCOL.md` §8). It serves each path from the first layer that has it:

```dart
import 'package:jotl_flutter/remote.dart';
import 'package:jotl_flutter/remote_io.dart'; // JotlDirectoryStorage (not on the web)

final mine = JotlDeviceScreens(storage: JotlDirectoryStorage(myScreensDir));      // made for this person
final main = JotlPublishedScreens(
  manifestUrl: Uri.parse('https://cdn.example/app/manifest.json'),               // a static release
  storage: JotlDirectoryStorage(releaseDir),
);
final local = JotlLocalClient(layers: [mine, main, JotlDeviceScreens(screens: bundledIr)]);

await Future.wait([mine.load(), main.load()]);   // what was kept, so the app opens offline
unawaited(main.sync());                           // and again when the app resumes

JotlRemote(baseUrl: local.baseUrl, httpClient: local, child: MaterialApp(home: const JotlRemoteScreen(path: '/')))
```

- **Layers.** `JotlDeviceScreens` holds screens kept on the device; `put` accepts only IR this app can render, so a broken screen never replaces a working one, and `remove` brings back whatever the layers below have. `JotlPublishedScreens` syncs a release made with `jotlang-server` (`exportRelease`, or `jotlang-server export`). Implement `JotlScreenLayer` for any other source.
- **Releases switch whole.** `sync()` downloads only the screens that changed and switches once all of them have arrived and parse. A failed download keeps the release on display, and a release made for a newer IR version is skipped.
- **Live.** When a layer changes, open screens reload at once, including a screen that was not there before.
- **Not yet.** `@post` has no handlers on the device, and screens in a release carry the data they were exported with.

## Tests

```bash
flutter pub get
flutter analyze
flutter test
```

`test/remote_test.dart` runs remote mode against a fake server (`MockClient`): loading, `304`, offline cache, fallbacks, version mismatch, navigation, every `@post` answer and form values. The tests render every case in [`conformance/cases`](../../conformance/cases) at 390, 820 and 1280 px and check grid layouts against the rules in the spec. `test/storefront_test.dart` renders [`examples/storefront`](../../examples/storefront) with the SDK's Roboto and Material Icons fonts and compares it with the goldens in `test/goldens` (0.2 % pixel tolerance; Linux only, as in CI); update them with `flutter test --update-goldens test/storefront_test.dart`.

## Example

[`example/`](./example) is a Flutter app that shows the storefront, with actions and links reported in a snack bar. `flutter run -d chrome` in that directory starts it. With `--dart-define=JOTL_SERVER=<url>` it loads its screens from [`examples/server`](../../examples/server) in remote mode instead.
