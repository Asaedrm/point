import 'package:material_ui/material_ui.dart';

import 'product_limits.dart';

// Only a standalone, unambiguous final measure can be moved out of a name.
// The inputs are an editing aid. Only the composed name is ever stored.
final _measure = RegExp(
  r'(?:^|\s|\d[x×*])(\d+(?:[.,]\d+)?)\s*'
  r'(mililitros?|ml|centilitros?|cl|litros?|lts?|l|miligramos?|mg|'
  r'kilogramos?|kilos?|kg|gramos?|grs?|g|piezas?|pzas?)\b',
  caseSensitive: false,
);
final _ambiguous = RegExp(
  r'\d\s*[x×*]\s*\d|\d\s*(?:pzas?|piezas?|botellas?|latas?|packs?)\s+(?:de\s+)?\d|'
  r'\b(?:multipack|packs?)\b|\b(?:modelos?|model|serie)\s+\d',
  caseSensitive: false,
);
final _controls = RegExp(r'[\x00-\x1f\x7f-\x9f]');

class _Size {
  final int start, end;
  final String label, key;
  const _Size(this.start, this.end, this.label, this.key);
}

Iterable<_Size> _sizes(String text) sync* {
  for (final m in _measure.allMatches(text)) {
    // Common network/model labels (e.g. "Teléfono 5G") are not weights.
    if (RegExp(r'^\dG$').hasMatch(m[0]!.trim())) continue;
    final amount = m[1]!;
    final parts = amount.split(RegExp('[.,]'));
    final digits = parts.join().replaceFirst(RegExp('^0+'), '');
    if (digits.isEmpty) continue;
    final unit = m[2]!.toLowerCase();
    final (short, dimension, power) = switch (unit) {
      'ml' || 'mililitro' || 'mililitros' => ('ml', 'volume', 0),
      'cl' || 'centilitro' || 'centilitros' => ('cl', 'volume', 1),
      'mg' || 'miligramo' || 'miligramos' => ('mg', 'weight', 0),
      'kg' ||
      'kilogramo' ||
      'kilogramos' ||
      'kilo' ||
      'kilos' => ('kg', 'weight', 6),
      'g' || 'gramo' || 'gramos' || 'gr' || 'grs' => ('g', 'weight', 3),
      'pza' || 'pzas' || 'pieza' || 'piezas' => (
        RegExp(r'^0*1([.,]0+)?$').hasMatch(amount) ? 'pza' : 'pzas',
        'piece',
        0,
      ),
      _ => ('L', 'volume', 3),
    };
    // Compare equivalent amounts without rounding or changing the decimal separator.
    final significant = digits.replaceFirst(RegExp(r'0+$'), '');
    final exponent =
        power +
        digits.length -
        significant.length -
        (parts.length == 2 ? parts.last.length : 0);
    yield _Size(
      m.start,
      m.end,
      '$amount $short',
      // 1,000 ml may use a thousands separator. Only collapse identical labels.
      parts.length == 2 &&
              parts.last.length == 3 &&
              RegExp('[1-9]').hasMatch(parts.first)
          ? '$amount $short'
          : '$dimension:$significant:$exponent',
    );
  }
}

class ProductName {
  static const tooLong =
      'Nombre y presentación admiten hasta $productNameLimit caracteres en total.';
  final String name, presentation, value;
  final String? error;
  bool get valid => name.isNotEmpty && error == null;
  const ProductName._(this.name, this.presentation, this.value, this.error);

  factory ProductName.edit(String saved) {
    if (saved.length > productNameLimit) {
      return ProductName._(saved, '', saved, tooLong);
    }
    final split = ProductName(saved);
    // Editing only a price or stock must never rename the product (or withdraw
    // an existing contribution), even if its original spelling is unusual.
    return split.valid
        ? ProductName._(split.name, split.presentation, saved, null)
        : ProductName._(saved, '', saved, null);
  }

  factory ProductName(String input, [String extra = '']) {
    var name = input.trim(), presentation = extra.trim();
    ProductName invalid(String error) => ProductName._(
      input,
      extra,
      presentation.isEmpty ? name : '$name $presentation',
      error,
    );
    if (_controls.hasMatch(input) || _controls.hasMatch(extra)) {
      return invalid('Usa solo caracteres imprimibles.');
    }
    if (presentation.length > productPresentationLimit) {
      return invalid(
        'La presentación admite hasta $productPresentationLimit caracteres.',
      );
    }
    if (name.length > productNameLimit) return invalid(tooLong);
    final inName = _sizes(name).toList();
    final inExtra = _sizes(presentation).toList();
    final exactExtra =
        !_ambiguous.hasMatch(presentation) &&
        inExtra.length == 1 &&
        inExtra.single.start == 0 &&
        inExtra.single.end == presentation.length;
    if (exactExtra) presentation = inExtra.single.label;
    final canSplit =
        inName.length == 1 &&
        inName.single.start > 0 &&
        inName.single.end == name.length &&
        !_ambiguous.hasMatch(name);
    if (inName.isNotEmpty && inExtra.isNotEmpty) {
      if (inName.length != 1 ||
          inExtra.length != 1 ||
          inName.single.key != inExtra.single.key) {
        return invalid(
          'Las medidas no coinciden. Revisa el nombre y la presentación.',
        );
      }
      if (canSplit) {
        name = name.substring(0, inName.single.start).trimRight();
      } else if (exactExtra) {
        presentation = '';
      } else {
        return invalid('Escribe la medida en un solo campo.');
      }
    } else if (canSplit) {
      final size = inName.single;
      final combined = [
        size.label,
        if (presentation.isNotEmpty) presentation,
      ].join(' ');
      if (combined.length <= productPresentationLimit) {
        name = name.substring(0, size.start).trimRight();
        presentation = combined;
      }
    }
    if (presentation.length > productPresentationLimit) {
      return invalid(
        'La presentación admite hasta $productPresentationLimit caracteres.',
      );
    }
    final value = presentation.isEmpty ? name : '$name $presentation';
    if (value.length > productNameLimit) return invalid(tooLong);
    return ProductName._(name, presentation, value, null);
  }
}

class ProductNameFields extends StatefulWidget {
  final ProductName product;
  final ValueChanged<ProductName> onChanged;
  final bool quick;
  const ProductNameFields({
    super.key,
    required this.product,
    required this.onChanged,
    this.quick = false,
  });

  @override
  State<ProductNameFields> createState() => _ProductNameFieldsState();
}

class _ProductNameFieldsState extends State<ProductNameFields> {
  late final initial = widget.product;
  late final name = TextEditingController(text: initial.name);
  late final presentation = TextEditingController(text: initial.presentation);

  @override
  void dispose() {
    name.dispose();
    presentation.dispose();
    super.dispose();
  }

  ProductName get composed =>
      name.text == initial.name && presentation.text == initial.presentation
      ? initial
      : ProductName(name.text, presentation.text);

  void onFocus(bool focused) {
    if (focused || !mounted) return;
    final result = composed;
    if (!result.valid) return;
    if (name.text != result.name) name.text = result.name;
    if (presentation.text != result.presentation) {
      presentation.text = result.presentation;
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      Focus(
        canRequestFocus: false,
        onFocusChange: onFocus,
        child: TextFormField(
          controller: name,
          autofocus: widget.quick,
          minLines: 1,
          maxLines: 6,
          textInputAction: TextInputAction.next,
          decoration: InputDecoration(
            labelText: widget.quick ? 'Nombre del producto' : 'Nombre',
          ),
          validator: (v) =>
              (v ?? '').trim().isEmpty ? 'Campo obligatorio' : null,
          onChanged: (_) => widget.onChanged(composed),
        ),
      ),
      const SizedBox(height: 12),
      Focus(
        canRequestFocus: false,
        onFocusChange: onFocus,
        child: TextFormField(
          controller: presentation,
          minLines: 1,
          maxLines: 2,
          textInputAction: TextInputAction.next,
          decoration: InputDecoration(
            labelText: 'Presentación',
            hintText: 'Opcional · 500 ml, 1 kg o 12 pzas',
            errorText: widget.product.error,
            errorMaxLines: 3,
          ),
          onChanged: (_) => widget.onChanged(composed),
        ),
      ),
      if (widget.product.value.length >= productNameLimit - 30)
        Align(
          alignment: AlignmentDirectional.centerEnd,
          child: Text(
            'Nombre y presentación · ${widget.product.value.length}/$productNameLimit',
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ),
    ],
  );
}
