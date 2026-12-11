import 'package:flutter/gestures.dart';
import 'package:material_ui/material_ui.dart';

import 'document.dart';
import 'scope.dart';
import 'widgets/small.dart';

/// Renders inline content (text, Markdown, inline elements, references) as one [Text.rich].
class JotlRichText extends StatefulWidget {
  const JotlRichText({super.key, required this.spans, this.style, this.textAlign});

  final List<JotlSpan> spans;
  final TextStyle? style;
  final TextAlign? textAlign;

  @override
  State<JotlRichText> createState() => _JotlRichTextState();
}

class _JotlRichTextState extends State<JotlRichText> {
  final List<GestureRecognizer> _recognizers = <GestureRecognizer>[];

  void _disposeRecognizers() {
    for (final GestureRecognizer r in _recognizers) {
      r.dispose();
    }
    _recognizers.clear();
  }

  @override
  void dispose() {
    _disposeRecognizers();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    _disposeRecognizers();
    final JotlScope scope = JotlScope.of(context);
    final List<InlineSpan> children = <InlineSpan>[
      for (final JotlSpan s in widget.spans) _span(context, scope, s),
    ];
    return Text.rich(
      TextSpan(children: children),
      style: widget.style,
      textAlign: widget.textAlign,
    );
  }

  InlineSpan _span(BuildContext context, JotlScope scope, JotlSpan span) {
    switch (span) {
      case JotlTextSpan(:final String text):
        return TextSpan(text: text);
      case JotlRefSpan() || JotlActionSpan() || JotlExprSpan():
        // References are shown as written until data binding exists (D22).
        return TextSpan(text: span.plainText);
      case JotlNodeSpan(:final JotlNode node):
        return _element(context, scope, node);
    }
  }

  List<InlineSpan> _children(BuildContext context, JotlScope scope, JotlNode node) =>
      <InlineSpan>[for (final JotlSpan s in node.content ?? const <JotlSpan>[]) _span(context, scope, s)];

  InlineSpan _element(BuildContext context, JotlScope scope, JotlNode node) {
    final ThemeData theme = Theme.of(context);
    switch (node.tag) {
      case 'strong':
        return TextSpan(style: const TextStyle(fontWeight: FontWeight.w700), children: _children(context, scope, node));
      case 'em':
        return TextSpan(style: const TextStyle(fontStyle: FontStyle.italic), children: _children(context, scope, node));
      case 'code':
        return TextSpan(style: scope.theme.code(context), children: _children(context, scope, node));
      case 'span':
        return TextSpan(children: _children(context, scope, node));
      case 'time':
        final List<InlineSpan> kids = _children(context, scope, node);
        return TextSpan(
          text: kids.isEmpty ? '${node.attrs['value'] ?? ''}' : null,
          children: kids.isEmpty ? null : kids,
        );
      case 'break':
        return const TextSpan(text: '\n');
      case 'link':
        final String url = '${node.attrs['url'] ?? ''}';
        final TapGestureRecognizer recognizer = TapGestureRecognizer()
          ..onTap = () {
            scope.emit('press', node);
            scope.onLink?.call(url, node);
          };
        _recognizers.add(recognizer);
        return TextSpan(
          style: TextStyle(color: theme.colorScheme.primary, decoration: TextDecoration.underline),
          recognizer: recognizer,
          semanticsLabel: node.plainText,
          children: _children(context, scope, node),
        );
      case 'badge':
        return WidgetSpan(
          alignment: PlaceholderAlignment.middle,
          child: JotlBadge(node: node),
        );
      case 'icon':
        return WidgetSpan(
          alignment: PlaceholderAlignment.middle,
          child: JotlIcon(node: node, inline: true),
        );
      case 'avatar':
        return WidgetSpan(
          alignment: PlaceholderAlignment.middle,
          child: JotlAvatar(node: node, inline: true),
        );
      default:
        return TextSpan(text: node.plainText);
    }
  }
}
