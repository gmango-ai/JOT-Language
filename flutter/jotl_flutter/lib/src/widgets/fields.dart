import 'package:material_ui/material_ui.dart';

import '../document.dart';
import '../scope.dart';

/// A `form`: collects field values by `name` and raises `on.submit` with them.
class JotlForm extends StatefulWidget {
  const JotlForm({super.key, required this.node, required this.child});

  final JotlNode node;
  final Widget child;

  static JotlFormState? maybeOf(BuildContext context) => context.findAncestorStateOfType<JotlFormState>();

  @override
  State<JotlForm> createState() => JotlFormState();
}

class JotlFormState extends State<JotlForm> {
  final Map<String, Object?> _values = <String, Object?>{};

  Map<String, Object?> get values => Map<String, Object?>.unmodifiable(_values);

  void setValue(String name, Object? value) => _values[name] = value;

  /// Records a field's starting value, so a submit sends every named field.
  void initValue(String name, Object? value) => _values.putIfAbsent(name, () => value);

  void submit() => JotlScope.of(context).emit('submit', widget.node, value: values);

  @override
  Widget build(BuildContext context) => widget.child;
}

/// `!> field` (RULEBOOK §13.4, D24).
class JotlField extends StatefulWidget {
  const JotlField({super.key, required this.node});

  final JotlNode node;

  @override
  State<JotlField> createState() => _JotlFieldState();
}

class _JotlFieldState extends State<JotlField> {
  late final TextEditingController _text;
  bool _checked = false;
  String? _choice;

  JotlNode get node => widget.node;

  @override
  void initState() {
    super.initState();
    final Object? value = node.attrs['value'];
    final String initial = value == null ? '' : '$value';
    _text = TextEditingController(text: initial);
    _checked = initial == 'true' || initial == 'checked' || initial == 'on';
    _choice = initial.isEmpty ? null : initial;
    final Object? name = node.attrs['name'];
    if (name is String) {
      JotlForm.maybeOf(context)?.initValue(name, switch ('${node.attrs['type'] ?? 'text'}') {
        'checkbox' => _checked,
        'radio' || 'select' => _choice,
        _ => _text.text,
      });
    }
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _set(Object? value, {required String event}) {
    final String? name = node.attrs['name'] as String?;
    if (name != null) JotlForm.maybeOf(context)?.setValue(name, value);
    JotlScope.of(context).emit(event, node, value: value);
  }

  List<String> get _options {
    final Object? o = node.attrs['options'];
    return o is List<Object?> ? <String>[for (final Object? s in o) '$s'] : const <String>[];
  }

  @override
  Widget build(BuildContext context) {
    final JotlScope scope = JotlScope.of(context);
    final double width = scope.resolveWidth(context);
    String? str(String k) {
      final Object? v = node.attr(k, width);
      return v == null ? null : '$v';
    }

    final String type = str('type') ?? 'text';
    final bool required = node.attr('required', width) == true;
    final bool disabled = node.attr('disabled', width) == true;
    final bool readOnly = node.attr('readonly', width) == true;
    final String? label = str('label');
    final String? labelText = label == null ? null : (required ? '$label *' : label);
    final String? help = str('help');

    Widget field;
    switch (type) {
      case 'checkbox':
        field = CheckboxListTile(
          value: _checked,
          onChanged: disabled || readOnly
              ? null
              : (bool? v) {
                  setState(() => _checked = v ?? false);
                  _set(_checked, event: 'change');
                },
          title: Text(labelText ?? ''),
          subtitle: help == null ? null : Text(help),
          controlAffinity: ListTileControlAffinity.leading,
          contentPadding: EdgeInsets.zero,
          visualDensity: VisualDensity.compact,
        );
      case 'radio':
        field = Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            if (labelText != null) Text(labelText, style: Theme.of(context).textTheme.titleSmall),
            RadioGroup<String>(
              groupValue: _choice,
              onChanged: (String? v) {
                if (disabled || readOnly) return;
                setState(() => _choice = v);
                _set(v, event: 'change');
              },
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: <Widget>[
                  for (final String o in _options)
                    RadioListTile<String>(
                      value: o,
                      title: Text(o),
                      contentPadding: EdgeInsets.zero,
                      visualDensity: VisualDensity.compact,
                      enabled: !disabled,
                    ),
                ],
              ),
            ),
            if (help != null) Text(help, style: Theme.of(context).textTheme.bodySmall),
          ],
        );
      case 'select':
        field = DropdownMenu<String>(
          expandedInsets: EdgeInsets.zero,
          enabled: !disabled && !readOnly,
          label: labelText == null ? null : Text(labelText),
          hintText: str('placeholder'),
          helperText: help,
          initialSelection: _options.contains(_choice) ? _choice : null,
          dropdownMenuEntries: <DropdownMenuEntry<String>>[
            for (final String o in _options) DropdownMenuEntry<String>(value: o, label: o),
          ],
          onSelected: (String? v) {
            setState(() => _choice = v);
            _set(v, event: 'change');
          },
        );
      default:
        final bool textarea = type == 'textarea';
        final Object? rows = node.attr('rows', width);
        field = TextField(
          controller: _text,
          enabled: !disabled,
          readOnly: readOnly || type == 'date',
          obscureText: type == 'password',
          keyboardType: switch (type) {
            'email' => TextInputType.emailAddress,
            'number' => const TextInputType.numberWithOptions(decimal: true, signed: true),
            'tel' => TextInputType.phone,
            'url' => TextInputType.url,
            'date' => TextInputType.datetime,
            'textarea' => TextInputType.multiline,
            _ => TextInputType.text,
          },
          minLines: textarea ? (rows is num ? rows.toInt() : 3) : null,
          maxLines: textarea ? (rows is num ? rows.toInt() : 3) : 1,
          decoration: InputDecoration(
            labelText: labelText,
            alignLabelWithHint: textarea,
            hintText: str('placeholder'),
            helperText: help,
            border: const OutlineInputBorder(),
            prefixIcon: type == 'search' ? const Icon(Icons.search) : null,
            suffixIcon: type == 'date' ? const Icon(Icons.calendar_today_outlined) : null,
          ),
          onTap: type == 'date' && !disabled && !readOnly ? () => _pickDate(context) : null,
          onChanged: (String v) => _set(v, event: 'input'),
          onSubmitted: (String v) => _set(v, event: 'change'),
        );
    }
    return Focus(
      skipTraversal: true,
      canRequestFocus: false,
      onFocusChange: (bool focused) => JotlScope.of(context).emit(focused ? 'focus' : 'blur', node),
      child: field,
    );
  }

  Future<void> _pickDate(BuildContext context) async {
    final DateTime now = DateTime.now();
    final DateTime? picked = await showDatePicker(
      context: context,
      initialDate: DateTime.tryParse(_text.text) ?? now,
      firstDate: DateTime(now.year - 100),
      lastDate: DateTime(now.year + 100),
    );
    if (picked == null || !mounted) return;
    final String iso = '${picked.year.toString().padLeft(4, '0')}-${picked.month.toString().padLeft(2, '0')}-${picked.day.toString().padLeft(2, '0')}';
    _text.text = iso;
    _set(iso, event: 'change');
  }
}
