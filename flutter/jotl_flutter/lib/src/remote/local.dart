import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../document.dart';
import 'client.dart';

// Screens served on the device (spec/PROTOCOL.md §8): a JOTL server that runs
// inside the app. `JotlLocalClient` answers `JotlRemote`'s requests from
// layers of screens instead of the network: screens kept on the device (such
// as ones made for this person), a published release synced from a static
// host, and screens bundled with the app. Everything above `JotlRemote`
// (caching, navigation, live updates) works as it does against a server.

/// A set of screens by path, as IR JSON. It notifies its listeners when any
/// of its screens changes, and [JotlLocalClient] tells the app to reload.
abstract interface class JotlScreenLayer implements Listenable {
  /// The IR JSON of the screen at [path], or `null` when this layer has none.
  FutureOr<String?> read(String path);
}

/// Stores text by key for [JotlDeviceScreens] and [JotlPublishedScreens].
/// [JotlMemoryStorage] keeps it while the app runs; `JotlDirectoryStorage`
/// (`package:jotl_flutter/remote_io.dart`) keeps it on disk.
abstract interface class JotlScreenStorage {
  Future<Map<String, String>> readAll();
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

class JotlMemoryStorage implements JotlScreenStorage {
  final Map<String, String> values = <String, String>{};

  @override
  Future<Map<String, String>> readAll() async => Map<String, String>.of(values);

  @override
  Future<void> write(String key, String value) async => values[key] = value;

  @override
  Future<void> delete(String key) async => values.remove(key);
}

/// A path a screen can have: a path on the server (D38) outside the reserved
/// `/_jotl/` endpoints, without a query or fragment.
bool jotlIsScreenPath(Object? path) =>
    jotlIsLocalPath(path) && path is String && path != '/_jotl' && !path.startsWith('/_jotl/') && !path.contains('?') && !path.contains('#');

/// Parses [body] as a screen this app can render; throws [FormatException]
/// when it is not one.
JotlDocument _checkScreen(String body) {
  try {
    return JotlDocument.parse(body);
  } on JotlFormatException catch (e) {
    throw FormatException(e.message);
  }
}

/// Screens kept on the device, such as the ones made for this person, or the
/// screens bundled with the app ([screens]). With a [storage] they survive
/// restarts: call [load] once at startup.
class JotlDeviceScreens extends ChangeNotifier implements JotlScreenLayer {
  JotlDeviceScreens({this.storage, Map<String, String> screens = const <String, String>{}}) {
    screens.forEach((String path, String body) {
      _check(path, body);
      _screens[path] = body;
    });
  }

  final JotlScreenStorage? storage;
  final Map<String, String> _screens = <String, String>{};

  /// The paths of the screens held, in the order they were added.
  Iterable<String> get paths => _screens.keys;

  @override
  String? read(String path) => _screens[path];

  /// Restores the screens kept in [storage]. A stored screen this app cannot
  /// render (written by a newer version, or damaged) is skipped.
  Future<void> load() async {
    final JotlScreenStorage? storage = this.storage;
    if (storage == null) return;
    bool changed = false;
    for (final MapEntry<String, String> e in (await storage.readAll()).entries) {
      try {
        _check(e.key, e.value);
      } catch (error) {
        debugPrint('jotl_flutter: skipping the stored screen ${e.key}: $error');
        continue;
      }
      if (_screens[e.key] != e.value) {
        _screens[e.key] = e.value;
        changed = true;
      }
    }
    if (changed) notifyListeners();
  }

  /// Adds or replaces the screen at [path]. Throws [ArgumentError] for a path
  /// a screen cannot have and [FormatException] for IR this app cannot
  /// render, so a broken screen never replaces a working one.
  Future<void> put(String path, String body) async {
    _check(path, body);
    if (_screens[path] == body) return;
    await storage?.write(path, body);
    _screens[path] = body;
    notifyListeners();
  }

  /// Removes the screen at [path]; whatever the layers below have there shows again.
  Future<bool> remove(String path) async {
    if (!_screens.containsKey(path)) return false;
    await storage?.delete(path);
    _screens.remove(path);
    notifyListeners();
    return true;
  }

  static void _check(String path, String body) {
    if (!jotlIsScreenPath(path)) throw ArgumentError.value(path, 'path', 'is not a screen path');
    _checkScreen(body);
  }
}

/// A release's `manifest.json` (spec/PROTOCOL.md §8).
@immutable
class JotlReleaseManifest {
  const JotlReleaseManifest({required this.jotl, required this.release, required this.screens});

  /// Reads a manifest; throws [FormatException] when [json] is not one.
  factory JotlReleaseManifest.parse(String json) {
    final Object? value = jsonDecode(json);
    if (value is! Map<String, Object?>) throw const FormatException('A release manifest is a JSON object.');
    final Object? jotl = value['jotl'];
    final Object? release = value['release'];
    final Object? screens = value['screens'];
    if (jotl is! String || release is! String || release.isEmpty || screens is! Map<String, Object?>) {
      throw const FormatException('A release manifest has "jotl", "release" and "screens".');
    }
    final Map<String, String> files = <String, String>{};
    for (final MapEntry<String, Object?> e in screens.entries) {
      final Object? file = e.value;
      if (!jotlIsScreenPath(e.key)) throw FormatException('"${e.key}" is not a screen path.');
      if (file is! String || !_isReleaseFile(file)) throw FormatException('The file of ${e.key} must be a relative path in the release, not "$file".');
      files[e.key] = file;
    }
    return JotlReleaseManifest(jotl: jotl, release: release, screens: files);
  }

  /// The IR version of every screen in the release.
  final String jotl;

  /// The release's id; it changes whenever any screen does.
  final String release;

  /// Path → screen file, relative to the manifest's URL.
  final Map<String, String> screens;

  /// A file inside the release folder: relative, no scheme, no `..`.
  static bool _isReleaseFile(String file) {
    if (file.isEmpty || file.startsWith('/') || file.startsWith(r'\') || file.contains(':') || file.contains('?') || file.contains('#')) return false;
    return !file.split('/').any((String part) => part.isEmpty || part == '.' || part == '..');
  }

  String toJson() => jsonEncode(<String, Object?>{'jotl': jotl, 'release': release, 'screens': screens});
}

/// Screens published as a static release on a CDN or git host
/// (spec/PROTOCOL.md §8): `manifest.json` lists the screens, each in its own
/// file named after its contents.
///
/// [sync] downloads a new release and switches to it only once every screen
/// in it has arrived and parsed, so the app never shows a mix of two
/// releases. With a [storage] the last release survives restarts and the app
/// opens offline: call [load] once at startup, then [sync] when convenient
/// (at startup, when the app resumes).
class JotlPublishedScreens extends ChangeNotifier implements JotlScreenLayer {
  JotlPublishedScreens({required this.manifestUrl, http.Client? httpClient, this.storage, this.headers, this.timeout = const Duration(seconds: 30)})
    : _http = httpClient ?? http.Client(),
      _ownsClient = httpClient == null;

  /// The release's `manifest.json`, e.g. `https://cdn.example/app/manifest.json`.
  final Uri manifestUrl;
  final JotlScreenStorage? storage;

  /// Extra headers for every request, such as `Authorization`.
  final JotlHeaders? headers;
  final Duration timeout;
  final http.Client _http;
  final bool _ownsClient;

  static const String _manifestKey = 'manifest';
  static String _fileKey(String file) => 'file:$file';

  JotlReleaseManifest? _manifest;
  final Map<String, String> _files = <String, String>{};
  String? _etag;
  Future<bool>? _syncing;

  /// The release on display, or `null` before the first one arrives.
  String? get release => _manifest?.release;

  /// The paths of the release's screens.
  Iterable<String> get paths => _manifest?.screens.keys ?? const <String>[];

  @override
  String? read(String path) {
    final String? file = _manifest?.screens[path];
    return file == null ? null : _files[file];
  }

  /// Restores the release kept in [storage], if it is complete.
  Future<void> load() async {
    final JotlScreenStorage? storage = this.storage;
    if (storage == null || _manifest != null) return;
    final Map<String, String> stored = await storage.readAll();
    final String? text = stored[_manifestKey];
    if (text == null) return;
    try {
      final JotlReleaseManifest manifest = JotlReleaseManifest.parse(text);
      if (manifest.jotl != jotlIrVersion) return;
      final Map<String, String> files = <String, String>{};
      for (final String file in manifest.screens.values.toSet()) {
        final String? body = stored[_fileKey(file)];
        if (body == null) return; // incomplete: wait for the next sync
        files[file] = body;
      }
      if (_manifest != null) return; // a sync finished first
      _manifest = manifest;
      _files.addAll(files);
      notifyListeners();
    } on FormatException catch (e) {
      debugPrint('jotl_flutter: ignoring the stored release: $e');
    }
  }

  /// Checks the host for a new release and switches to it once all of its
  /// screens have arrived. Returns whether the screens changed. Throws
  /// [JotlRemoteException] when the host cannot be reached or a screen is
  /// missing or broken; the release on display stays.
  ///
  /// A release whose IR version this app cannot render is skipped, so an old
  /// app build keeps the last release it can show.
  Future<bool> sync() => _syncing ??= _sync().whenComplete(() => _syncing = null);

  Future<bool> _sync() async {
    final Map<String, String> extra = <String, String>{...?(await headers?.call())};
    final http.Response response = await _get(manifestUrl, <String, String>{...extra, 'Accept': 'application/json', 'If-None-Match': ?_etag});
    if (response.statusCode == 304) return false;
    if (response.statusCode != 200) throw JotlRemoteException('The release host answered ${response.statusCode}.', uri: manifestUrl, statusCode: response.statusCode);
    final JotlReleaseManifest manifest;
    try {
      manifest = JotlReleaseManifest.parse(utf8.decode(response.bodyBytes, allowMalformed: true));
    } on FormatException catch (e) {
      throw JotlRemoteException('The release manifest is not valid: ${e.message}', uri: manifestUrl, statusCode: 200, cause: e);
    }
    final String? etag = response.headers['etag'];
    if (manifest.jotl != jotlIrVersion) {
      debugPrint('jotl_flutter: release ${manifest.release} needs IR ${manifest.jotl}; this app reads $jotlIrVersion. Keeping ${release ?? 'the screens it has'}.');
      _etag = etag;
      return false;
    }
    if (manifest.release == _manifest?.release) {
      _etag = etag;
      return false;
    }

    // Download the files this release adds; files are named after their contents.
    final Map<String, String> added = <String, String>{};
    await Future.wait(<Future<void>>[
      for (final String file in manifest.screens.values.toSet())
        if (!_files.containsKey(file))
          () async {
            final Uri uri = manifestUrl.resolve(file);
            final http.Response r = await _get(uri, <String, String>{...extra, 'Accept': 'application/json'});
            if (r.statusCode != 200) throw JotlRemoteException('The release host answered ${r.statusCode} for a screen.', uri: uri, statusCode: r.statusCode);
            final String body = utf8.decode(r.bodyBytes, allowMalformed: true);
            try {
              _checkScreen(body);
            } on FormatException catch (e) {
              throw JotlRemoteException('A screen in release ${manifest.release} cannot be shown: ${e.message}', uri: uri, statusCode: 200, cause: e);
            }
            added[file] = body;
          }(),
    ]);

    // Keep the new release, then switch to it, then forget the old files.
    final Set<String> keep = manifest.screens.values.toSet();
    final Set<String> stale = _files.keys.where((String f) => !keep.contains(f)).toSet();
    final JotlScreenStorage? storage = this.storage;
    if (storage != null) {
      try {
        for (final MapEntry<String, String> e in added.entries) {
          await storage.write(_fileKey(e.key), e.value);
        }
        await storage.write(_manifestKey, manifest.toJson()); // last: a crash before this keeps the old release
      } catch (e) {
        debugPrint('jotl_flutter: could not keep release ${manifest.release}: $e');
      }
    }
    _manifest = manifest;
    _files.addAll(added);
    stale.forEach(_files.remove);
    _etag = etag;
    notifyListeners();
    if (storage != null) {
      for (final String file in stale) {
        unawaited(storage.delete(_fileKey(file)).catchError((Object e) => debugPrint('jotl_flutter: could not delete $file: $e')));
      }
    }
    return true;
  }

  Future<http.Response> _get(Uri uri, Map<String, String> headers) async {
    try {
      return await _http.get(uri, headers: headers).timeout(timeout);
    } on TimeoutException catch (e) {
      throw JotlRemoteException('The release host did not answer in time.', uri: uri, cause: e);
    } catch (e) {
      throw JotlRemoteException('Could not reach the release host.', uri: uri, cause: e);
    }
  }

  /// Closes the HTTP client if this created it.
  @override
  void dispose() {
    if (_ownsClient) _http.close();
    super.dispose();
  }
}

/// A JOTL server inside the app (spec/PROTOCOL.md §8): give it to
/// [JotlRemote] as its `httpClient`, with [baseUrl] as its `baseUrl`.
///
/// ```dart
/// final mine = JotlDeviceScreens(storage: JotlDirectoryStorage(dir));
/// final main = JotlPublishedScreens(manifestUrl: Uri.parse('https://cdn.example/app/manifest.json'));
/// final local = JotlLocalClient(layers: [mine, main, JotlDeviceScreens(screens: bundled)]);
///
/// JotlRemote(baseUrl: local.baseUrl, httpClient: local, child: …)
/// ```
///
/// A screen comes from the first layer that has its path. When any layer
/// changes, the open screens reload at once ([live], through the protocol's
/// live updates, §7.1). `@post` has no handlers yet: it answers `404`.
class JotlLocalClient extends http.BaseClient {
  JotlLocalClient({required List<JotlScreenLayer> layers, Uri? baseUrl, this.live = true, this.liveTimeout = const Duration(seconds: 25)})
    : layers = List<JotlScreenLayer>.unmodifiable(layers),
      baseUrl = baseUrl ?? Uri.parse('http://jotl.invalid') {
    for (final JotlScreenLayer layer in this.layers) {
      layer.addListener(_changed);
    }
  }

  /// Screens come from the first layer that has their path.
  final List<JotlScreenLayer> layers;

  /// The base URL to give [JotlRemote]. Requests outside it are answered `404`.
  final Uri baseUrl;

  /// Whether screen responses carry `JOTL-Live`, so open screens reload when a layer changes.
  final bool live;

  /// How long a live poll waits for a change before answering "no change".
  final Duration liveTimeout;

  final String _instance = math.Random().nextInt(0x7fffffff).toRadixString(36);
  int _counter = 0;
  final Set<Completer<void>> _waiting = <Completer<void>>{};
  bool _closed = false;

  String get _version => '$_instance.$_counter';

  String get _basePath {
    final String path = baseUrl.path;
    return path.endsWith('/') ? path.substring(0, path.length - 1) : path;
  }

  String get _livePath => '$_basePath/_jotl/changes?since=$_version';

  void _changed() {
    _counter++;
    for (final Completer<void> c in _waiting) {
      if (!c.isCompleted) c.complete();
    }
    _waiting.clear();
  }

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    if (_closed) throw http.ClientException('JotlLocalClient is closed.', request.url);
    final Uri url = request.url;
    final String? path = _pathOf(url);
    if (path == null) return _json(request, 404, <String, Object?>{'error': 'not-found'});
    if (path == '/_jotl/changes') {
      if (!live || request.method != 'GET') return _json(request, 404, <String, Object?>{'error': 'not-found'});
      return _changes(request, url.queryParameters['since']);
    }
    if (request.method == 'POST') return _json(request, 404, <String, Object?>{'error': 'not-found'}); // no actions yet
    if (request.method != 'GET' && request.method != 'HEAD') return _json(request, 405, <String, Object?>{'error': 'method-not-allowed'});
    if (!jotlIsScreenPath(path)) return _json(request, 404, <String, Object?>{'error': 'not-found'});

    final String? accept = request.headers.entries.where((MapEntry<String, String> e) => e.key.toLowerCase() == 'jotl-accept').map((MapEntry<String, String> e) => e.value).firstOrNull;
    if (accept != null && !accept.split(',').map((String v) => v.trim()).contains(jotlIrVersion)) {
      return _json(request, 406, <String, Object?>{
        'error': 'unsupported-version',
        'supported': <String>[jotlIrVersion],
      });
    }

    // Errors carry JOTL-Live too (§7.1), so a screen that is not there yet
    // appears by itself once a layer gets it, e.g. when a release arrives.
    final Map<String, String> liveHeader = <String, String>{if (live) 'jotl-live': _livePath};
    for (final JotlScreenLayer layer in layers) {
      final String? body;
      try {
        body = await layer.read(path);
      } catch (e) {
        debugPrint('jotl_flutter: a screen layer failed to read $path: $e');
        return _json(request, 500, <String, Object?>{'error': 'server-error'}, liveHeader);
      }
      if (body == null) continue;
      final String etag = '"${_hash(body)}"';
      final Map<String, String> headers = <String, String>{
        'content-type': 'application/json; charset=utf-8',
        'jotl-version': jotlIrVersion,
        'etag': etag,
        'cache-control': 'no-cache',
        ...liveHeader,
      };
      final String? ifNoneMatch = request.headers.entries.where((MapEntry<String, String> e) => e.key.toLowerCase() == 'if-none-match').map((MapEntry<String, String> e) => e.value).firstOrNull;
      if (ifNoneMatch == etag) return _response(request, 304, const <int>[], headers);
      return _response(request, 200, request.method == 'HEAD' ? const <int>[] : utf8.encode(body), headers);
    }
    return _json(request, 404, <String, Object?>{'error': 'not-found'}, liveHeader);
  }

  /// The path below [baseUrl], or `null` when [url] is outside it.
  String? _pathOf(Uri url) {
    if (url.scheme != baseUrl.scheme || url.host != baseUrl.host || url.port != baseUrl.port) return null;
    final String base = _basePath;
    final String full = url.path.isEmpty ? '/' : url.path;
    if (base.isEmpty) return full;
    if (full == base) return '/';
    if (!full.startsWith('$base/')) return null;
    return full.substring(base.length);
  }

  /// `/_jotl/changes` (§7.1): answers at once when [since] is not the current
  /// version, otherwise when a layer changes or after [liveTimeout].
  Future<http.StreamedResponse> _changes(http.BaseRequest request, String? since) async {
    if (since == _version) {
      final Completer<void> wait = Completer<void>();
      _waiting.add(wait);
      final Timer timer = Timer(liveTimeout, () {
        if (!wait.isCompleted) wait.complete();
      });
      await wait.future;
      timer.cancel();
      _waiting.remove(wait);
    }
    return _json(request, 200, <String, Object?>{'version': _version, 'next': _livePath});
  }

  http.StreamedResponse _json(http.BaseRequest request, int status, Map<String, Object?> body, [Map<String, String> headers = const <String, String>{}]) =>
      _response(request, status, utf8.encode(jsonEncode(body)), <String, String>{'content-type': 'application/json; charset=utf-8', ...headers});

  http.StreamedResponse _response(http.BaseRequest request, int status, List<int> body, Map<String, String> headers) =>
      http.StreamedResponse(Stream<List<int>>.value(body), status, contentLength: body.length, request: request, headers: headers);

  /// Stops listening to the layers and answers any waiting live poll.
  @override
  void close() {
    if (_closed) return;
    _closed = true;
    for (final JotlScreenLayer layer in layers) {
      layer.removeListener(_changed);
    }
    for (final Completer<void> c in _waiting) {
      if (!c.isCompleted) c.complete();
    }
    _waiting.clear();
  }

  /// FNV-1a over the body, as two 32-bit halves.
  static String _hash(String body) {
    int a = 0x811c9dc5;
    int b = 0x01000193 ^ body.length;
    for (final int unit in utf8.encode(body)) {
      a = ((a ^ unit) * 0x01000193) & 0xffffffff;
      b = ((b ^ unit) * 0x0100019d) & 0xffffffff;
    }
    return '${a.toRadixString(16).padLeft(8, '0')}${b.toRadixString(16).padLeft(8, '0')}';
  }
}
