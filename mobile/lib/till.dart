import 'lan_register.dart';
import 'store.dart';

/// The screen uses one ticket at a time. Only the PC can price and commit
/// local sales. Its cart, stock and receipts never enter the POS sync queue.
class Till {
  final Store db;
  final LanRegister? pc;
  Till(this.db, this.pc);
  late final RecordMap? pending = pc != null
      ? pc!.pending
      : db.pos == null
      ? null
      : LanRegister.outstanding(db.pos!);

  bool get local =>
      pc != null || db.shop['lanActive'] == true || pending != null;
  bool get waiting => local && pc == null;
  bool get open => local ? pc != null : db.open;
  String get name => pc?.channel.box ?? db.till;
  Map<int, int> get cart => pc?.cart ?? db.cart;
  bool get hasMeasured => cart.keys.any((id) => measured(find(id)));
  int get count =>
      hasMeasured ? cart.length : cart.values.fold<int>(0, (a, b) => a + b);
  String get countLabel => hasMeasured
      ? '$count ${count == 1 ? "producto" : "productos"}'
      : '$count ${count == 1 ? "ud." : "uds."}';
  List<RecordMap> get products => pc?.products.values.toList() ?? db.products;
  RecordMap find(int id) => pc == null ? db.find(id) : pc!.products[id]!;
  int available(RecordMap p) => pc == null ? db.available(p) : p['stock'];
  List<RecordMap> get low => pc == null
      ? db.low
      : (products.where((p) => available(p) <= p['min']).toList()
          ..sort((a, b) => available(a).compareTo(available(b))));

  RecordMap? lookup(String code) =>
      lookupProduct(pc?.products.values ?? db.products, code);

  RecordMap quote(RecordMap p, int qty) {
    if (pc == null) return db.cartLine(p, qty);
    final price = LanRegister.unitPrice(p, qty);
    final int regular = p['price'];
    return {
      ...line(p, qty),
      'price': price,
      'total': price * qty,
      if (price < regular) ...{
        'regularPrice': regular,
        'promotion': 'Precio por cantidad',
        'percent': ((regular - price) * 100 / regular).round(),
      },
    };
  }

  List<RecordMap> get lines => [
    for (final entry in cart.entries) quote(find(entry.key), entry.value),
  ];

  void add(RecordMap p) {
    if (waiting) throw StateError('Vincula la PC para vender.');
    if (pc case final host?) {
      host.change(p['id'], (cart[p['id']] ?? 0) + 1);
    } else if (!db.add(p)) {
      throw StateError(
        db.available(p) < p['stock']
            ? "Sin más unidades vigentes · ${p['name']}"
            : "Stock insuficiente · ${p['name']}",
      );
    }
  }
}
