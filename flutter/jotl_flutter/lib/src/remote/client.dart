import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../document.dart';

/// Extra headers for every request, such as `Authorization` (spec/PROTOCOL.md §6).
typedef JotlHeaders = FutureOr<Map<String, String>> Function();

/// A path on the app's server: starts with `/` and not `//` (D38).
bool jotlIsLocalPath(Object? path) =>
    path is String && path.startsWith('/') && !path.startsWith('//') && !path.startsWith(r'/\') && !path.contains(RegExp(r'[\x00-\x1f]'));

/// A URL `@open` may hand to the host: `https:`, `http:`, `mailto:` or `tel:` (D38).
bool jotlIsOpenableUrl(Object? url) {
  if (url is! String) return false;
  final Uri? uri = Uri.tryParse(url);
  if (uri == null) return false;
  return switch (uri.scheme) {
    'https' || 'http' => uri.host.isNotEmpty,
    'mailto' || 'tel' => true,
    _ => false,
  };
}

/// A request to the JOTL server failed: no connection, an error status, or a
/// body that is not a screen (spec/PROTOCOL.md §5).
class JotlRemoteException implements Exception {
  JotlRemoteException(this.message, {this.uri, this.statusCode, this.cause});

  final String message;
  final Uri? uri;
  final int? statusCode;
  final Object? cause;

  @override
  String toString() => 'JotlRemoteException: $message${uri == null ? '' : ' ($uri)'}';
}

/// The answer to fetching a screen.
sealed class JotlFetchResult {
  const JotlFetchResult();
}

/// `200`: a new copy of the screen.
class JotlFetched extends JotlFetchResult {
  const JotlFetched(this.document, this.body, this.etag);

  final JotlDocument document;

  /// The IR JSON as received, for the cache.
  final String body;
  final String? etag;
}

/// `304`: the cached copy is current.
class JotlNotModified extends JotlFetchResult {
  const JotlNotModified();
}

/// The answer to `@post` (D39).
sealed class JotlPostResult {
  const JotlPostResult();
}

/// IR: replace the current screen with [document].
class JotlPostScreen extends JotlPostResult {
  const JotlPostScreen(this.document);
  final JotlDocument document;
}

/// `{"navigate": path}`: open the screen at [path].
class JotlPostNavigate extends JotlPostResult {
  const JotlPostNavigate(this.path);
  final String path;
}

/// `204`: reload the current screen.
class JotlPostReload extends JotlPostResult {
  const JotlPostReload();
}

/// Talks to a JOTL server (spec/PROTOCOL.md): fetches screens and sends `@post`.
class JotlRemoteClient {
  JotlRemoteClient({
    required this.baseUrl,
    http.Client? httpClient,
    this.headers,
    this.timeout = const Duration(seconds: 15),
  }) : _http = httpClient ?? http.Client();

  /// Paths are appended to this URL: `https://shop.example/app` + `/cart`.
  final Uri baseUrl;
  final JotlHeaders? headers;
  final Duration timeout;
  final http.Client _http;

  /// The URL of a path on the server.
  Uri resolve(String path) {
    if (!jotlIsLocalPath(path)) throw ArgumentError.value(path, 'path', 'must start with "/"');
    String base = baseUrl.toString();
    if (base.endsWith('/')) base = base.substring(0, base.length - 1);
    return Uri.parse('$base$path');
  }

  Future<Map<String, String>> _headers(Map<String, String> extra) async => <String, String>{
        ...?(await headers?.call()),
        'JOTL-Accept': jotlIrVersion,
        'Accept': 'application/json',
        ...extra,
      };

  /// Fetches the screen at [path]; [etag] is the cached copy's, for `304`.
  Future<JotlFetchResult> fetch(String path, {String? etag}) async {
    final Uri uri = resolve(path);
    final http.Response response = await _send(uri, () async => _http.get(uri, headers: await _headers(<String, String>{'If-None-Match': ?etag})));
    if (response.statusCode == 304) return const JotlNotModified();
    if (response.statusCode != 200) throw JotlRemoteException('The server answered ${response.statusCode}.', uri: uri, statusCode: response.statusCode);
    final String? version = response.headers['jotl-version'];
    if (version != null && version != jotlIrVersion) {
      throw JotlRemoteException('The server sent IR version $version; this app reads $jotlIrVersion.', uri: uri, statusCode: 200);
    }
    final String body = utf8.decode(response.bodyBytes, allowMalformed: true);
    return JotlFetched(_parse(body, uri), body, response.headers['etag']);
  }

  /// Sends `@post(path, …args)` with the form's field values (D39).
  Future<JotlPostResult> post(String path, List<Object?> args, Map<String, Object?> form) async {
    final Uri uri = resolve(path);
    final String body = jsonEncode(<String, Object?>{'args': args, 'form': form}, toEncodable: (Object? v) => '$v');
    final http.Response response = await _send(
      uri,
      () async => _http.post(uri, headers: await _headers(const <String, String>{'Content-Type': 'application/json; charset=utf-8'}), body: body),
    );
    if (response.statusCode == 204 || (response.statusCode >= 200 && response.statusCode < 300 && response.bodyBytes.isEmpty)) {
      return const JotlPostReload();
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw JotlRemoteException('The server answered ${response.statusCode}.', uri: uri, statusCode: response.statusCode);
    }
    final String text = utf8.decode(response.bodyBytes, allowMalformed: true);
    final Object? json = _decode(text, uri);
    if (json is Map<String, Object?> && json.containsKey('navigate')) {
      final Object? to = json['navigate'];
      if (!jotlIsLocalPath(to)) throw JotlRemoteException('The server asked to navigate to "$to", which is not a path on this server.', uri: uri);
      return JotlPostNavigate(to! as String);
    }
    return JotlPostScreen(_parse(text, uri));
  }

  Future<http.Response> _send(Uri uri, Future<http.Response> Function() send) async {
    try {
      return await send().timeout(timeout);
    } on TimeoutException catch (e) {
      throw JotlRemoteException('The server did not answer in time.', uri: uri, cause: e);
    } on JotlRemoteException {
      rethrow;
    } catch (e) {
      throw JotlRemoteException('Could not reach the server.', uri: uri, cause: e);
    }
  }

  Object? _decode(String text, Uri uri) {
    try {
      return jsonDecode(text);
    } on FormatException catch (e) {
      throw JotlRemoteException('The server did not send JSON.', uri: uri, statusCode: 200, cause: e);
    }
  }

  JotlDocument _parse(String text, Uri uri) {
    final Object? json = _decode(text, uri);
    if (json is! Map<String, Object?>) throw JotlRemoteException('The server did not send a screen.', uri: uri, statusCode: 200);
    try {
      return JotlDocument.fromJson(json);
    } on JotlFormatException catch (e) {
      throw JotlRemoteException(e.message, uri: uri, statusCode: 200, cause: e);
    }
  }

  /// Closes the HTTP client if this client created it.
  @mustCallSuper
  void close() => _http.close();
}
