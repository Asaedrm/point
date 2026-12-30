import 'package:material_ui/material_ui.dart';

import 'point_sheet.dart';
import 'scale_reader.dart';
import 'store.dart';
import 'theme.dart';

/// Edit the whole line. Scanning a weighted product must never add one gram
/// silently. The callback accounts for discounts and cumulative refund rounding.
Future<int?> measuredAmount(
  BuildContext context,
  RecordMap item, {
  required int maximum,
  required int initial,
  required int Function(int) amount,
  required String confirm,
  bool refund = false,
  int Function(int)? unitPrice,
  Iterable<int> breaks = const [],
  String? origin,
}) {
  var input = initial > 0 ? decimalQty(item, initial) : '';
  return showSheetForm<int>(
    context,
    title: item['name'],
    builder: (ctx, refresh) {
      final qty = parseQty(item, input);
      final valid = qty != null && qty > 0 && qty <= maximum;
      final cents = valid ? amount(qty) : 0;
      final error = input.isEmpty
          ? null
          : !valid
          ? 'Usa hasta tres decimales y revisa el máximo.'
          : cents <= 0 || refund && qty < maximum && amount(maximum) == cents
          ? 'Ajusta la cantidad o elige el saldo completo.'
          : null;
      final enabled = valid && error == null;
      void submit() {
        if (enabled) Navigator.pop(ctx, qty);
      }

      return [
        if (origin != null) Text(origin, style: ctx.alertText),
        Text(
          "${money(unitPrice?.call(valid ? qty : 1) ?? item['price'])}${perUnit(item)} · Disponible ${displayQty(item, maximum)}",
          style: ctx.note,
        ),
        const SizedBox(height: 12),
        TextFormField(
          initialValue: input,
          selectAllOnFocus: true,
          autofocus: origin == null,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: InputDecoration(
            labelText: "Cantidad en ${item['unit']}",
            errorText: error,
            errorMaxLines: 2,
            helperText: item['unit'] == 'kg'
                ? 'Ej. 0.375 kg para 375 g'
                : 'Ej. 0.250 L para 250 ml',
          ),
          onChanged: (value) => refresh(() => input = value),
          onFieldSubmitted: (_) => submit(),
        ),
        const SizedBox(height: 16),
        Text(
          enabled ? "${refund ? 'Abono' : 'Importe'} · ${money(cents)}" : '—',
          style: bold(22, ctx.accent),
        ),
        const SizedBox(height: 16),
        FilledButton(onPressed: enabled ? submit : null, child: Text(confirm)),
        if (!refund && unitPrice != null)
          Wrap(
            alignment: WrapAlignment.center,
            children: [
              TextButton.icon(
                icon: const Icon(Icons.payments_outlined),
                onPressed: () async {
                  FocusScope.of(ctx).unfocus();
                  final result = await amountForCustomer(
                    ctx,
                    item,
                    maximum,
                    unitPrice,
                    amount,
                    breaks,
                    confirm,
                  );
                  if (ctx.mounted && result != null) Navigator.pop(ctx, result);
                },
                label: const Text('Por importe'),
              ),
              if (item['unit'] == 'kg')
                TextButton.icon(
                  icon: const Icon(Icons.scale_outlined),
                  onPressed: () async {
                    FocusScope.of(ctx).unfocus();
                    final result = await showPointSheet<int>(
                      ctx,
                      builder: (_) =>
                          ScaleReader(item, maximum: maximum, amount: amount),
                    );
                    if (ctx.mounted && result != null) {
                      Navigator.pop(ctx, result);
                    }
                  },
                  label: const Text('Báscula'),
                ),
            ],
          ),
      ];
    },
  );
}
