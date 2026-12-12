/// Storage on disk for `JotlRemote` and the local client: a screen cache, so
/// an app opens offline with the screens it saw last, and storage for screens
/// kept on the device and published releases. Uses `dart:io`, so it is not
/// available on the web.
library;

import 'dart:convert';
import 'dart:io';

import 'src/remote/cache.dart';
import 'src/remote/local.dart';

/// Keeps one JSON file per screen in [directory] (for example the app's
/// support directory from `path_provider`).
class JotlFileCache implements JotlScreenCache {
  JotlFileCache(this.directory);

  final Directory directory;

  File _file(String url) => File('${directory.path}${Platform.pathSeparator}jotl-${_hash(url)}.json');

  @override
  Future<JotlCachedScreen?> read(String url) async {
    final File file = _file(url);
    if (!file.existsSync()) return null;
    try {
      final Object? json = jsonDecode(await file.readAsString());
      if (json is! Map<String, Object?> || json['url'] != url || json['body'] is! String) return null;
      return JotlCachedScreen(
        body: json['body']! as String,
        etag: json['etag'] is String ? json['etag']! as String : null,
        savedAt: DateTime.tryParse('${json['savedAt']}') ?? DateTime.fromMillisecondsSinceEpoch(0),
      );
    } on FormatException {
      return null;
    }
  }

  @override
  Future<void> write(String url, JotlCachedScreen screen) async {
    await directory.create(recursive: true);
    final File file = _file(url);
    final File temp = File('${file.path}.tmp');
    await temp.writeAsString(jsonEncode(<String, Object?>{'url': url, 'etag': screen.etag, 'savedAt': screen.savedAt.toIso8601String(), 'body': screen.body}), flush: true);
    await temp.rename(file.path); // replace in one step, so a crash never leaves half a file
  }

  /// FNV-1a over the URL, as two 32-bit halves.
  static String _hash(String url) => _fnv(url);
}

/// Keeps [JotlDeviceScreens] and [JotlPublishedScreens] in [directory], one
/// JSON file per key (for example a folder in the app's support directory
/// from `path_provider`). Give each layer its own directory.
class JotlDirectoryStorage implements JotlScreenStorage {
  JotlDirectoryStorage(this.directory);

  final Directory directory;

  File _file(String key) => File('${directory.path}${Platform.pathSeparator}jotl-${_fnv(key)}.json');

  @override
  Future<Map<String, String>> readAll() async {
    final Map<String, String> values = <String, String>{};
    if (!directory.existsSync()) return values;
    await for (final FileSystemEntity entity in directory.list()) {
      if (entity is! File || !entity.path.endsWith('.json')) continue;
      try {
        final Object? json = jsonDecode(await entity.readAsString());
        if (json is Map<String, Object?> && json['key'] is String && json['value'] is String) values[json['key']! as String] = json['value']! as String;
      } on FormatException {
        continue; // a damaged file is skipped
      } on FileSystemException {
        continue;
      }
    }
    return values;
  }

  @override
  Future<void> write(String key, String value) async {
    await directory.create(recursive: true);
    final File file = _file(key);
    final File temp = File('${file.path}.tmp');
    await temp.writeAsString(jsonEncode(<String, Object?>{'key': key, 'value': value}), flush: true);
    await temp.rename(file.path); // replace in one step, so a crash never leaves half a file
  }

  @override
  Future<void> delete(String key) async {
    final File file = _file(key);
    if (file.existsSync()) await file.delete();
  }
}

/// FNV-1a over [text], as two 32-bit halves.
String _fnv(String text) {
  int a = 0x811c9dc5;
  int b = 0x01000193 ^ text.length;
  for (final int unit in utf8.encode(text)) {
    a = ((a ^ unit) * 0x01000193) & 0xffffffff;
    b = ((b ^ unit) * 0x0100019d) & 0xffffffff;
  }
  return '${a.toRadixString(16).padLeft(8, '0')}${b.toRadixString(16).padLeft(8, '0')}';
}
