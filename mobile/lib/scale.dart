import 'store.dart';

/// Local EAN-13 labels: prefix (20/21), PLU, grams/ml or cents, check digit.
/// A literal catalog barcode takes precedence and is checked by the caller.
typedef ScaleLabel = ({RecordMap product, int value, bool byAmount});
ScaleLabel? scaleLabel(Iterable<RecordMap> products, String raw) {
  if (!RegExp(r'^2[01][0-9]{11}$').hasMatch(raw)) return null;
  final plu = raw.substring(2, 7);
  final candidates = products.where(
    (p) => measured(p) && p['retail']?['plu'] == plu,
  );
  if (candidates.isEmpty) return null;
  if (candidates.length != 1) {
    throw StateError('Dos productos usan el mismo PLU. Revisa el catálogo.');
  }
  int sum = 0;
  for (var i = 0; i < 13; i++) {
    sum += (raw.codeUnitAt(i) - 48) * (i.isEven ? 1 : 3);
  }
  if (sum % 10 != 0) {
    throw StateError('Etiqueta de báscula inválida. Escanéala de nuevo.');
  }
  final value = int.parse(raw.substring(7, 12));
  if (value == 0) throw StateError('Etiqueta sin peso o importe válido.');
  return (
    product: candidates.single,
    value: value,
    byAmount: raw.startsWith('21'),
  );
}

/// Evaluate the nearest gram in each constant-price interval. A promotion
/// can make the next gram cheaper than the preceding one, so a single search
/// across the entire quantity range would silently miss a better match.
int? measuredForAmount(
  int cents,
  int maximum,
  int Function(int) unitPrice, {
  Iterable<int> breaks = const [],
}) {
  if (cents <= 0 || maximum <= 0 || cents > 99999999999) return null;
  final end = maximum.clamp(0, 999999);
  final bounds = <int>{
    1,
    ...breaks.where((n) => n > 1 && n <= end),
    end + 1,
  }.toList()..sort();
  int? best, distance;
  for (var i = 0; i < bounds.length - 1; i++) {
    final start = bounds[i], last = bounds[i + 1] - 1;
    final price = unitPrice(start);
    if (price <= 0) continue;
    final raw = (cents * 1000 + price ~/ 2) ~/ price;
    if (raw > last && last == end) continue;
    if (raw < 1) continue;
    final n = raw.clamp(start, last);
    final gap = (n * price - cents * 1000).abs();
    if ((distance == null || gap < distance) && n * price >= 500) {
      best = n;
      distance = gap;
    }
  }
  if (best == null ||
      unitPrice(best) != unitPrice(bounds.lastWhere((n) => n <= best!))) {
    return null;
  }
  // Do not silently fill a much smaller order at a tier boundary.
  return distance! * 2 <= unitPrice(best) ? best : null;
}

typedef ScaleFrame = ({int grams, bool net});
ScaleFrame parseScaleFrame(String raw) {
  final frame = RegExp(
    r'^ST,(GS|NT),[ ]*\+?(\d{1,6}(?:[.,]\d{1,3})?)[ ]*(KG|G)$',
    caseSensitive: false,
  ).firstMatch(raw.trim());
  if (frame == null) {
    throw const FormatException(
      'Lectura inestable o formato incorrecto. Espera ST,GS o ST,NT y pulsa Imprimir.',
    );
  }
  final int? qty = frame[3]!.toLowerCase() == 'kg'
      ? parseQty({'unit': 'kg'}, frame[2]!)
      : int.tryParse(frame[2]!);
  if (qty == null || qty <= 0 || qty > 999999) {
    throw const FormatException(
      'Peso fuera de rango. Se admiten de 1 g a 999.999 kg.',
    );
  }
  return (grams: qty, net: frame[1]!.toUpperCase() == 'NT');
}

int netGrams(ScaleFrame frame, int tare) {
  if (tare < 0 || tare >= frame.grams) {
    throw StateError('La tara debe ser menor al peso bruto.');
  }
  if (tare > 0 && frame.net) {
    throw StateError('La báscula ya descontó la tara. Quita la tara manual.');
  }
  return frame.grams - tare;
}
