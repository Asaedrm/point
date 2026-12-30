part of 'store.dart';

// Grams and millilitres travel as integers, with the price in cents per kg/L.
bool measured(RecordMap item) => item['unit'] != null;
String perUnit(RecordMap item) => measured(item) ? "/${item['unit']}" : '';
String baseUnit(RecordMap item) => switch (item['unit']) {
  'kg' => 'g',
  'L' => 'ml',
  _ => 'uds.',
};

String decimalQty(RecordMap item, int qty) {
  if (!measured(item)) return '$qty';
  final digits = (qty.abs() % 1000)
      .toString()
      .padLeft(3, '0')
      .replaceFirst(RegExp(r'0+$'), '');
  return "${qty < 0 ? '-' : ''}${qty.abs() ~/ 1000}${digits.isEmpty ? '' : '.$digits'}";
}

String displayQty(RecordMap item, int qty, {bool pieces = false}) =>
    measured(item)
    ? "${decimalQty(item, qty)} ${item['unit']}"
    : pieces
    ? '$qty uds.'
    : '$qty';

// Sort by the quantity the cashier sees (pieces, kg or L).
int compareQty(RecordMap a, int qtyA, RecordMap b, int qtyB) =>
    (qtyA * (measured(a) ? 1 : 1000)).compareTo(
      qtyB * (measured(b) ? 1 : 1000),
    );

int? parseQty(RecordMap item, String input) {
  final value = input.trim().replaceAll(',', '.');
  if (!measured(item)) {
    return RegExp(r'^\d{1,9}$').hasMatch(value) ? int.parse(value) : null;
  }
  if (!RegExp(r'^(?:\d{1,3}(?:\.\d{1,3})?|\.\d{1,3})$').hasMatch(value)) {
    return null;
  }
  final parts = value.split('.');
  return (int.tryParse(parts.first) ?? 0) * 1000 +
      (parts.length == 1 ? 0 : int.parse(parts.last.padRight(3, '0')));
}

int lineAmount(RecordMap item, int qty, int cents) {
  if (item['pack'] case final RecordMap pack) {
    final int size = pack['size'];
    final units = qty.clamp(0, packedUnits(pack));
    return (qty - units) * cents +
        (units * (pack['price'] as int) + size ~/ 2) ~/ size;
  }
  return switch (item['unit']) {
    null => qty * cents,
    'kg' || 'L' => (qty * cents + 500) ~/ 1000,
    _ => throw StateError('Unidad de venta desconocida. Actualiza Cobrario.'),
  };
}

int refundAmount(RecordMap item, int left, int returning) =>
    lineAmount(item, left, item['price']) -
    lineAmount(item, left - returning, item['price']);

bool canPublishProduct(RecordMap item) =>
    !measured(item) && (item['code'] as String? ?? '').isNotEmpty;

// 2 + 11 locally generated digits + EAN check digit. Works without a network.
String internalBarcode(Iterable<RecordMap> products) {
  final taken = products.map((p) => p['code']).toSet();
  final random = Random.secure();
  var seed = 0;
  for (var i = 0; i < 11; i++) {
    seed = seed * 10 + random.nextInt(10);
  }
  for (var attempt = 0; attempt <= taken.length; attempt++) {
    final body =
        "2${((seed + attempt) % 100000000000).toString().padLeft(11, '0')}";
    var sum = 0;
    for (var i = 0; i < body.length; i++) {
      sum += (body.codeUnitAt(i) - 48) * (i.isEven ? 1 : 3);
    }
    final code = '$body${(10 - sum % 10) % 10}';
    if (!taken.contains(code)) return code;
  }
  throw StateError('No hay un código disponible.');
}
