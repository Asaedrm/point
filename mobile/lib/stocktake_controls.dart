import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'growth.dart' show normalizeSearch;
import 'store.dart';
import 'theme.dart';

bool inventoryMatch(RecordMap item, String query) {
  final text = normalizeSearch(query);
  return text.isEmpty ||
      normalizeSearch(item['name']).contains(text) ||
      normalizeSearch(item['code']).contains(text);
}

void stockMessage(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(content: Text(message), duration: const Duration(seconds: 2)),
    );
}

Future<T?> stockSheet<T>(BuildContext context, List<Widget> children) =>
    showModalBottomSheet<T>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (ctx) => SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          20,
          0,
          20,
          20 +
              MediaQuery.viewInsetsOf(ctx).bottom +
              MediaQuery.paddingOf(ctx).bottom,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: children,
        ),
      ),
    );

Future<int?> inventoryQuantity(
  BuildContext context, {
  required String title,
  required String hint,
  required String label,
  required int maximum,
  int? initial,
  String? remove,
}) {
  final key = GlobalKey<FormState>();
  var raw = initial?.toString() ?? '';
  void submit() {
    if (key.currentState!.validate()) {
      Navigator.pop(context, int.parse(raw));
    }
  }

  return stockSheet<int>(context, [
    Text(title, style: bold(20)),
    const SizedBox(height: 6),
    Text(hint, style: TextStyle(color: context.muted)),
    const SizedBox(height: 16),
    Form(
      key: key,
      child: TextFormField(
        initialValue: raw,
        onChanged: (v) => raw = v,
        selectAllOnFocus: true,
        keyboardType: TextInputType.number,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
        autofocus: true,
        decoration: InputDecoration(labelText: label),
        onFieldSubmitted: (_) => submit(),
        validator: (v) {
          final value = int.tryParse(v ?? '');
          return value == null || value < 0 || value > maximum
              ? 'Escribe entre 0 y $maximum.'
              : null;
        },
      ),
    ),
    const SizedBox(height: 16),
    FilledButton(onPressed: submit, child: const Text('Guardar cantidad')),
    if (remove != null)
      TextButton(
        onPressed: () => Navigator.pop(context, -1),
        child: Text(remove),
      ),
  ]);
}

class QuantityButtons extends StatelessWidget {
  final String name;
  final int? quantity;
  final ValueChanged<int>? set;
  final VoidCallback edit;
  const QuantityButtons(
    this.name,
    this.quantity, {
    super.key,
    required this.set,
    required this.edit,
  });

  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      IconButton(
        tooltip: 'Restar a $name',
        onPressed: set == null || (quantity ?? 0) == 0
            ? null
            : () => set!(quantity! - 1),
        icon: const Icon(Icons.remove_circle_outline, size: 24),
      ),
      SizedBox(
        width: 52,
        child: TextButton(
          onPressed: edit,
          style: TextButton.styleFrom(padding: const EdgeInsets.all(2)),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Text(
              quantity?.toString() ?? '—',
              style: bold(17, context.accent),
            ),
          ),
        ),
      ),
      IconButton(
        tooltip: 'Sumar a $name',
        onPressed: set == null ? null : () => set!((quantity ?? 0) + 1),
        icon: Icon(Icons.add_circle, size: 28, color: context.accent),
      ),
    ],
  );
}
