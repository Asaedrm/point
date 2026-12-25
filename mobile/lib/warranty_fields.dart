import 'package:material_ui/material_ui.dart';

import 'store.dart';

class WarrantyDraft {
  bool enabled;
  String days, terms;
  WarrantyDraft(RecordMap? product)
    : enabled = product?['warrantyDays'] != null,
      days = product?['warrantyDays']?.toString() ?? '30',
      terms =
          product?['warrantyTerms'] ??
          'Cubre defectos de fabricación al presentar el ticket.';

  void apply(Store db, RecordMap product) {
    final value = enabled ? int.parse(days) : 0;
    if (value == (product['warrantyDays'] ?? 0) &&
        (!enabled || terms.trim() == product['warrantyTerms'])) {
      return;
    }
    db.configureWarranty(product, value, terms);
  }
}

class WarrantyFields extends StatefulWidget {
  final WarrantyDraft draft;
  const WarrantyFields(this.draft, {super.key});
  @override
  State<WarrantyFields> createState() => _WarrantyFieldsState();
}

class _WarrantyFieldsState extends State<WarrantyFields> {
  @override
  Widget build(BuildContext context) {
    final draft = widget.draft;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: const Text('Garantía digital'),
          value: draft.enabled,
          onChanged: (on) => setState(() => draft.enabled = on),
        ),
        if (draft.enabled) ...[
          TextFormField(
            initialValue: draft.days,
            onChanged: (v) => draft.days = v.trim(),
            decoration: const InputDecoration(labelText: 'Vigencia en días'),
            keyboardType: TextInputType.number,
            textInputAction: TextInputAction.next,
            validator: (v) {
              final days = int.tryParse(v?.trim() ?? '', radix: 10) ?? 0;
              return days < 1 || days > 1095
                  ? 'Elige entre 1 y 1095 días.'
                  : null;
            },
          ),
          const SizedBox(height: 12),
          TextFormField(
            initialValue: draft.terms,
            onChanged: (v) => draft.terms = v,
            decoration: const InputDecoration(
              labelText: 'Condiciones impresas en el ticket',
            ),
            minLines: 2,
            maxLines: 4,
            maxLength: 160,
            validator: (v) =>
                v == null || v.trim().isEmpty || v.trim().length > 160
                ? 'Escribe las condiciones en 160 caracteres o menos.'
                : null,
          ),
        ],
      ],
    );
  }
}
