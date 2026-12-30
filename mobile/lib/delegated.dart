part of 'store.dart';

extension DelegatedCheckout on PosSync {
  // Never send a delegated purchase to the offline outbox. Authorization,
  // payment, inventory, points and the Wallet ticket commit together.
  Future<RecordMap> delegatedCash(int received) {
    _counterCheck(allowCart: true);
    store.requirePermission('sell');
    final amount = total(store.lines);
    if (!store.delegatedBuyer ||
        store.usesRetail ||
        store.cart.isEmpty ||
        amount < 1 ||
        received < amount) {
      throw StateError('Revisa el QR de compra y el efectivo recibido.');
    }
    if (store.discounts.isNotEmpty) store.requirePermission('discounts');
    store.verifyRetail();
    store.checkCheckout({'Efectivo': amount}, received);
    return _commitCounter('sales', {
      'ref': 'PT1${newOrderId().toUpperCase()}',
      'lines': terminalLines,
      'payments': {'Efectivo': amount},
      'received': received,
      'walletToken': store.wallet!['token'],
    });
  }
}
