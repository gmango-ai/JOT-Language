import 'package:jotl_flutter/jotl_flutter.dart';
import 'package:material_ui/material_ui.dart';

// Generated from examples/storefront/storefront.jot:
//   npx jotlang compile examples/storefront/storefront.jot --target flutter-dart \
//     -o flutter/jotl_flutter/example/lib/storefront.jot.dart
import 'storefront.jot.dart';

void main() => runApp(const StorefrontApp());

class StorefrontApp extends StatelessWidget {
  const StorefrontApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Lumen — JOTL storefront',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(colorSchemeSeed: const Color(0xFF8A5A2B)),
      home: const StorefrontPage(),
    );
  }
}

/// The storefront screen. The layout comes from the JOTL document; the app
/// supplies the theme, images and what actions and links do.
class StorefrontPage extends StatelessWidget {
  const StorefrontPage({super.key});

  void _show(BuildContext context, String message) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message), behavior: SnackBarBehavior.floating));
  }

  // A real app would dispatch on e.action.name; the demo shows what arrived.
  void _onEvent(BuildContext context, JotlEvent e) =>
      _show(context, 'on.${e.event}: ${e.action.source}${e.value == null ? '' : ' with ${e.value}'}');

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Builder(
          builder: (BuildContext context) => StorefrontView(
            theme: const JotlTheme(maxContentWidth: 1280),
            imageBuilder: jotlPlaceholderImage,
            onEvent: (JotlEvent e) => _onEvent(context, e),
            onLink: (String url, JotlNode node) => _show(context, 'link: $url'),
          ),
        ),
      ),
    );
  }
}
