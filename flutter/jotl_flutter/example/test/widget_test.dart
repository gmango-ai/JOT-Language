import 'dart:async';
import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:jotl_flutter_example/main.dart';

void main() {
  testWidgets('the storefront renders and reports actions', (WidgetTester tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 1000);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(const StorefrontApp());
    expect(tester.takeException(), isNull);
    expect(find.text('Lumen'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey<String>('cart')));
    await tester.pump();
    expect(find.text('on.press: @openCart'), findsOneWidget);
  });

  testWidgets('remote mode falls back to the bundled storefront without a server', (WidgetTester tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 1000);
    addTearDown(tester.view.reset);

    // Requests fail in widget tests (the test binding answers every HTTP request with 400).
    await tester.pumpWidget(RemoteStorefrontApp(baseUrl: Uri.parse('http://shop.test/jotl')));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('Lumen'), findsOneWidget);
    expect(find.text('The autumn edit'), findsOneWidget);
  });

  testWidgets('release mode shows the bundled storefront, then the release once it syncs', (WidgetTester tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 1000);
    addTearDown(tester.view.reset);

    final String home = jsonEncode(<String, Object?>{
      'jotl': '0.5',
      'children': <Object?>[
        <String, Object?>{
          'tag': 'heading',
          'variant': '1',
          'content': <Object?>['Released without an app update'],
        },
      ],
    });
    final Completer<void> hostReady = Completer<void>();
    final MockClient host = MockClient((http.Request r) async {
      await hostReady.future;
      return switch (r.url.path) {
        '/release/manifest.json' => http.Response(jsonEncode(<String, Object?>{'jotl': '0.5', 'release': 'r1', 'screens': <String, Object?>{'/': 'screens/home.json'}}), 200),
        '/release/screens/home.json' => http.Response(home, 200),
        _ => http.Response('not found', 404),
      };
    });

    await tester.pumpWidget(LocalStorefrontApp(manifestUrl: Uri.parse('https://cdn.test/release/manifest.json'), httpClient: host));
    await tester.pumpAndSettle();
    expect(find.text('The autumn edit'), findsOneWidget, reason: 'the bundled storefront until the release arrives');

    hostReady.complete();
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();
    expect(find.text('Released without an app update'), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
  });
}
