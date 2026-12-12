import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:jotl_flutter/remote.dart';
import 'package:jotl_flutter/remote_io.dart';
import 'package:material_ui/material_ui.dart';

// Screens served inside the app (spec/PROTOCOL.md §8): JotlLocalClient and
// its layers, screens kept on the device and a published release.

String screen(String text, {List<Object?>? navigate}) => jsonEncode(<String, Object?>{
  'jotl': '0.5',
  'children': <Object?>[
    <String, Object?>{
      'tag': 'text',
      'variant': 'body',
      'content': <Object?>[text],
    },
    if (navigate != null)
      <String, Object?>{
        'tag': 'button',
        'variant': 'secondary',
        'content': <Object?>['Open ${navigate.first}'],
        'on': <String, Object?>{
          'press': <String, Object?>{'action': 'navigate', 'args': navigate},
        },
      },
  ],
});

/// A static host with a release: `manifest.json` and screen files.
class ReleaseHost {
  final Map<String, String> files = <String, String>{};
  final List<String> requests = <String>[];
  final Set<String> down = <String>{};
  bool offline = false;

  /// Publishes [screens] (path → IR) as release [release], keeping older files.
  void publish(String release, Map<String, String> screens, {String jotl = '0.5'}) {
    final Map<String, String> paths = <String, String>{};
    screens.forEach((String path, String body) {
      final String file = 'screens/${body.hashCode.toRadixString(16)}.json';
      files[file] = body;
      paths[path] = file;
    });
    files['manifest.json'] = jsonEncode(<String, Object?>{'jotl': jotl, 'release': release, 'screens': paths});
  }

  int fetched(String file) => requests.where((String r) => r == file).length;

  MockClient get client => MockClient((http.Request r) async {
    if (offline) throw const SocketException('offline');
    final String file = r.url.path.replaceFirst('/app/', '');
    requests.add(file);
    final String? body = files[file];
    if (body == null || down.contains(file)) return http.Response('not found', 404);
    final String etag = '"${body.hashCode}"';
    if (r.headers['If-None-Match'] == etag) return http.Response('', 304, headers: <String, String>{'etag': etag});
    return http.Response.bytes(utf8.encode(body), 200, headers: <String, String>{'content-type': 'application/json', 'etag': etag});
  });

  JotlPublishedScreens screens({JotlScreenStorage? storage}) =>
      JotlPublishedScreens(manifestUrl: Uri.parse('https://cdn.test/app/manifest.json'), httpClient: client, storage: storage);
}

Future<http.Response> get(JotlLocalClient client, String path, {Map<String, String> headers = const <String, String>{}, String method = 'GET'}) async {
  final http.Request request = http.Request(method, Uri.parse('${client.baseUrl}$path'))..headers.addAll(headers);
  return http.Response.fromStream(await client.send(request));
}

void main() {
  group('JotlLocalClient', () {
    test('serves a screen from the first layer that has its path', () async {
      final JotlDeviceScreens mine = JotlDeviceScreens(screens: <String, String>{'/': screen('Mine')});
      final JotlDeviceScreens bundled = JotlDeviceScreens(screens: <String, String>{'/': screen('Bundled'), '/help': screen('Help')});
      final JotlLocalClient client = JotlLocalClient(layers: <JotlScreenLayer>[mine, bundled]);
      addTearDown(client.close);

      final http.Response home = await get(client, '/');
      expect(home.statusCode, 200);
      expect(home.body, screen('Mine'));
      expect(home.headers['jotl-version'], '0.5');
      expect(home.headers['etag'], isNotEmpty);
      expect(home.headers['jotl-live'], startsWith('/_jotl/changes?since='));
      expect((await get(client, '/help')).body, screen('Help'));
      expect((await get(client, '/nope')).statusCode, 404);
    });

    test('answers 304 for the same ETag, 406 for other IR versions, and HEAD without a body', () async {
      final JotlLocalClient client = JotlLocalClient(layers: <JotlScreenLayer>[JotlDeviceScreens(screens: <String, String>{'/': screen('Hi')})]);
      addTearDown(client.close);
      final String etag = (await get(client, '/')).headers['etag']!;
      expect((await get(client, '/', headers: <String, String>{'If-None-Match': etag})).statusCode, 304);
      expect((await get(client, '/', headers: <String, String>{'If-None-Match': '"other"'})).statusCode, 200);
      final http.Response old = await get(client, '/', headers: <String, String>{'JOTL-Accept': '0.4'});
      expect(old.statusCode, 406);
      expect(jsonDecode(old.body), <String, Object?>{
        'error': 'unsupported-version',
        'supported': <String>['0.5'],
      });
      expect((await get(client, '/', headers: <String, String>{'JOTL-Accept': '0.4, 0.5'})).statusCode, 200);
      final http.Response head = await get(client, '/', method: 'HEAD');
      expect(head.statusCode, 200);
      expect(head.body, isEmpty);
    });

    test('has no actions yet, and answers nothing outside its base URL', () async {
      final JotlLocalClient client = JotlLocalClient(
        baseUrl: Uri.parse('http://jotl.invalid/app'),
        layers: <JotlScreenLayer>[JotlDeviceScreens(screens: <String, String>{'/': screen('Hi')})],
      );
      addTearDown(client.close);
      expect((await get(client, '/', method: 'POST')).statusCode, 404);
      expect((await get(client, '/', method: 'DELETE')).statusCode, 405);
      expect((await get(client, '')).statusCode, 200, reason: 'the base URL itself is /');
      expect((await get(client, '/')).headers['jotl-live'], startsWith('/app/_jotl/changes?since='));
      final http.Response outside = await http.Response.fromStream(await client.send(http.Request('GET', Uri.parse('http://jotl.invalid/other'))));
      expect(outside.statusCode, 404);
      final http.Response elsewhere = await http.Response.fromStream(await client.send(http.Request('GET', Uri.parse('https://evil.test/app/'))));
      expect(elsewhere.statusCode, 404);
    });

    test('a live poll answers when a layer changes, at once when behind, or after the timeout', () async {
      final JotlDeviceScreens mine = JotlDeviceScreens();
      final JotlLocalClient client = JotlLocalClient(layers: <JotlScreenLayer>[mine], liveTimeout: const Duration(milliseconds: 50));
      addTearDown(client.close);
      final JotlRemoteClient remote = JotlRemoteClient(baseUrl: client.baseUrl, httpClient: client);
      expect((await get(client, '/missing')).headers['jotl-live'], startsWith('/_jotl/changes'), reason: 'errors carry JOTL-Live too');

      await mine.put('/', screen('One'));
      final String first = (await get(client, '/')).headers['jotl-live']!;
      final Future<String> next = remote.waitForChange(first);
      await Future<void>.delayed(const Duration(milliseconds: 10));
      await mine.put('/', screen('Two'));
      final String second = await next;
      expect(second, isNot(first));

      expect(await remote.waitForChange(first), second, reason: 'behind: answers at once');
      expect(await remote.waitForChange(second), second, reason: 'no change: answers after the timeout');
    });

    test('close answers a waiting poll', () async {
      final JotlLocalClient client = JotlLocalClient(layers: <JotlScreenLayer>[JotlDeviceScreens(screens: <String, String>{'/': screen('Hi')})]);
      final String live = (await get(client, '/')).headers['jotl-live']!;
      final Future<http.Response> waiting = get(client, live);
      await Future<void>.delayed(Duration.zero);
      client.close();
      expect((await waiting).statusCode, 200);
      expect(() => get(client, '/'), throwsA(isA<http.ClientException>()));
    });
  });

  group('JotlDeviceScreens', () {
    test('accepts only screen paths and IR this app can render', () async {
      final JotlDeviceScreens mine = JotlDeviceScreens();
      expect(() => mine.put('walks', screen('x')), throwsArgumentError);
      expect(() => mine.put('/_jotl/changes', screen('x')), throwsArgumentError);
      expect(() => mine.put('/a?b', screen('x')), throwsArgumentError);
      expect(() => mine.put('/', 'not json'), throwsFormatException);
      expect(() => mine.put('/', jsonEncode(<String, Object?>{'jotl': '0.9', 'children': <Object?>[]})), throwsFormatException);
      expect(mine.paths, isEmpty);
    });

    test('keeps screens in storage and notifies on changes', () async {
      final JotlMemoryStorage storage = JotlMemoryStorage();
      final JotlDeviceScreens mine = JotlDeviceScreens(storage: storage);
      int changes = 0;
      mine.addListener(() => changes++);
      await mine.put('/walks', screen('Walks'));
      await mine.put('/walks', screen('Walks'));
      expect(changes, 1, reason: 'the same screen again is not a change');

      final JotlDeviceScreens again = JotlDeviceScreens(storage: storage);
      await again.load();
      expect(again.read('/walks'), screen('Walks'));

      expect(await mine.remove('/walks'), isTrue);
      expect(await mine.remove('/walks'), isFalse);
      expect(storage.values, isEmpty);
      expect(changes, 2);
    });

    test('load skips stored screens it cannot render', () async {
      final JotlMemoryStorage storage = JotlMemoryStorage()
        ..values['/'] = screen('Fine')
        ..values['/newer'] = jsonEncode(<String, Object?>{'jotl': '0.9', 'children': <Object?>[]});
      final JotlDeviceScreens mine = JotlDeviceScreens(storage: storage);
      await mine.load();
      expect(mine.paths, <String>['/']);
    });
  });

  group('JotlPublishedScreens', () {
    test('downloads a release and switches to it', () async {
      final ReleaseHost host = ReleaseHost()..publish('r1', <String, String>{'/': screen('Home'), '/about': screen('About')});
      final JotlPublishedScreens main = host.screens();
      addTearDown(main.dispose);
      int changes = 0;
      main.addListener(() => changes++);

      expect(main.read('/'), isNull);
      expect(await main.sync(), isTrue);
      expect(main.release, 'r1');
      expect(main.read('/'), screen('Home'));
      expect(main.read('/about'), screen('About'));
      expect(changes, 1);

      expect(await main.sync(), isFalse, reason: 'the manifest is unchanged (304)');
      expect(changes, 1);
    });

    test('a new release downloads only the screens that changed', () async {
      final ReleaseHost host = ReleaseHost()..publish('r1', <String, String>{'/': screen('Home'), '/about': screen('About')});
      final JotlPublishedScreens main = host.screens();
      addTearDown(main.dispose);
      await main.sync();
      host.publish('r2', <String, String>{'/': screen('Home, new'), '/about': screen('About')});
      expect(await main.sync(), isTrue);
      expect(main.read('/'), screen('Home, new'));
      expect(host.fetched('screens/${screen('About').hashCode.toRadixString(16)}.json'), 1);
    });

    test('keeps the release on display when the new one is incomplete or broken', () async {
      final ReleaseHost host = ReleaseHost()..publish('r1', <String, String>{'/': screen('Home')});
      final JotlPublishedScreens main = host.screens();
      addTearDown(main.dispose);
      await main.sync();

      host.publish('r2', <String, String>{'/': screen('Home, new'), '/sale': screen('Sale')});
      host.down.add('screens/${screen('Sale').hashCode.toRadixString(16)}.json');
      await expectLater(main.sync(), throwsA(isA<JotlRemoteException>()));
      expect(main.release, 'r1');
      expect(main.read('/'), screen('Home'));
      expect(main.read('/sale'), isNull, reason: 'never a mix of two releases');

      host.down.clear();
      host.files['screens/${screen('Sale').hashCode.toRadixString(16)}.json'] = '{"jotl": "0.5", "children": "oops"';
      await expectLater(main.sync(), throwsA(isA<JotlRemoteException>()));
      expect(main.release, 'r1');

      host.offline = true;
      await expectLater(main.sync(), throwsA(isA<JotlRemoteException>()));
      expect(main.read('/'), screen('Home'));
    });

    test('skips a release made for another IR version', () async {
      final ReleaseHost host = ReleaseHost()..publish('r1', <String, String>{'/': screen('Home')});
      final JotlPublishedScreens main = host.screens();
      addTearDown(main.dispose);
      await main.sync();
      host.publish('r2', <String, String>{'/': screen('Newer')}, jotl: '0.6');
      expect(await main.sync(), isFalse);
      expect(main.release, 'r1');
    });

    test('rejects a manifest that points outside the release', () async {
      final ReleaseHost host = ReleaseHost();
      host.files['manifest.json'] = jsonEncode(<String, Object?>{
        'jotl': '0.5',
        'release': 'r1',
        'screens': <String, Object?>{'/': 'https://evil.test/x.json'},
      });
      final JotlPublishedScreens main = host.screens();
      addTearDown(main.dispose);
      await expectLater(main.sync(), throwsA(isA<JotlRemoteException>()));
      for (final String file in <String>['../x.json', '/x.json', '//evil.test/x.json', 'a/../../x.json']) {
        expect(() => JotlReleaseManifest.parse(jsonEncode(<String, Object?>{'jotl': '0.5', 'release': 'r', 'screens': <String, Object?>{'/': file}})), throwsFormatException, reason: file);
      }
    });

    test('opens offline with the last release it kept, and forgets old files', () async {
      final JotlMemoryStorage storage = JotlMemoryStorage();
      final ReleaseHost host = ReleaseHost()..publish('r1', <String, String>{'/': screen('Home'), '/old': screen('Old')});
      final JotlPublishedScreens first = host.screens(storage: storage);
      await first.sync();
      host.publish('r2', <String, String>{'/': screen('Home')});
      await first.sync();
      await Future<void>.delayed(Duration.zero);
      first.dispose();
      expect(storage.values.keys.where((String k) => k.startsWith('file:')), hasLength(1), reason: 'the file only r1 used is deleted');

      host.offline = true;
      final JotlPublishedScreens later = host.screens(storage: storage);
      addTearDown(later.dispose);
      await later.load();
      expect(later.release, 'r2');
      expect(later.read('/'), screen('Home'));
      expect(later.read('/old'), isNull);
    });

    test('JotlDirectoryStorage keeps values across instances', () async {
      final Directory dir = await Directory.systemTemp.createTemp('jotl-storage-');
      addTearDown(() => dir.delete(recursive: true));
      final JotlDirectoryStorage storage = JotlDirectoryStorage(dir);
      await storage.write('/walks', screen('Walks'));
      await storage.write('manifest', '{}');
      await storage.write('/walks', screen('Walks, edited'));
      expect(await JotlDirectoryStorage(dir).readAll(), <String, String>{'/walks': screen('Walks, edited'), 'manifest': '{}'});
      await storage.delete('/walks');
      expect((await JotlDirectoryStorage(dir).readAll()).keys, <String>['manifest']);
    });
  });

  group('JotlRemote with JotlLocalClient', () {
    testWidgets('device screens over the published release over bundled ones, live', (WidgetTester tester) async {
      final ReleaseHost host = ReleaseHost()..publish('r1', <String, String>{'/': screen('Main home', navigate: <Object?>['/walks']), '/walks': screen('Main walks')});
      final JotlDeviceScreens mine = JotlDeviceScreens();
      final JotlPublishedScreens main = host.screens();
      final JotlDeviceScreens bundled = JotlDeviceScreens(screens: <String, String>{'/': screen('Bundled home')});
      final JotlLocalClient local = JotlLocalClient(layers: <JotlScreenLayer>[mine, main, bundled]);

      await tester.pumpWidget(JotlRemote(baseUrl: local.baseUrl, httpClient: local, child: const MaterialApp(home: JotlRemoteScreen(path: '/'))));
      await tester.pumpAndSettle();
      expect(find.text('Bundled home'), findsOneWidget, reason: 'before the first release arrives');

      await tester.runAsync(main.sync);
      await tester.pumpAndSettle();
      expect(find.text('Main home'), findsOneWidget, reason: 'the release arrived: open screens reload');

      await tester.tap(find.text('Open /walks'));
      await tester.pumpAndSettle();
      expect(find.text('Main walks'), findsOneWidget);

      await mine.put('/walks', screen('My walks'));
      await tester.pumpAndSettle();
      expect(find.text('My walks'), findsOneWidget, reason: 'a device screen replaces the published one at once');

      await mine.remove('/walks');
      await tester.pumpAndSettle();
      expect(find.text('Main walks'), findsOneWidget);

      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(find.text('Main home'), findsOneWidget);

      await tester.pumpWidget(const SizedBox());
      local.close();
      main.dispose();
      await tester.pump();
    });

    testWidgets('a screen nobody has yet appears by itself when the release arrives', (WidgetTester tester) async {
      final ReleaseHost host = ReleaseHost()..publish('r1', <String, String>{'/': screen('Main home')});
      final JotlPublishedScreens main = host.screens();
      final JotlLocalClient local = JotlLocalClient(layers: <JotlScreenLayer>[JotlDeviceScreens(), main]);

      await tester.pumpWidget(JotlRemote(baseUrl: local.baseUrl, httpClient: local, child: const MaterialApp(home: JotlRemoteScreen(path: '/'))));
      await tester.pumpAndSettle();
      expect(find.text('This screen could not be loaded.'), findsOneWidget);

      await tester.runAsync(main.sync);
      await tester.pumpAndSettle();
      expect(find.text('Main home'), findsOneWidget);

      await tester.pumpWidget(const SizedBox());
      local.close();
      main.dispose();
      await tester.pump();
    });
  });
}
