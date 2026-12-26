// Explicit opt-in. Creates a fresh isolated business on a local development bridge.
import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/business.dart';
import 'package:point/growth.dart';
import 'package:point/invoice.dart';
import 'package:point/quotes.dart';
import 'package:point/stocktake.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  if (!const bool.fromEnvironment('POINT_POS_E2E')) return;
  test('Bridge Rust · alta, inventario, ventas y reintentos', () async {
    final previous = HttpOverrides.current;
    HttpOverrides.global = null;
    addTearDown(() => HttpOverrides.global = previous);
    final data = <String, dynamic>{
      'tenant': 'flutter-${DateTime.now().microsecondsSinceEpoch}',
      'login': 'propietario',
      'password': List.generate(36, (_) => Random.secure().nextInt(10)).join(),
    };
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final api = PosApi('http://127.0.0.1:4303');
    final session = await api.login({
      ...data,
      'name': 'Encargada',
      'branchName': 'Mercado',
    }, register: true);
    final other = await session.request('branches', {'name': 'Sur'});
    final profile = await session.request('me');
    final selected = session.select(profile['scope']['branch']);
    final ready = Completer<void>(),
        changed = Completer<void>(),
        revoked = Completer<void>();
    final live = selected.listenForChanges(
      () {
        if (!ready.isCompleted) {
          ready.complete();
        } else if (!changed.isCompleted) {
          changed.complete();
        }
      },
      () {
        if (!revoked.isCompleted) revoked.complete();
      },
    );
    addTearDown(() => live?.stop());
    await ready.future.timeout(const Duration(seconds: 5));
    final db = await PosSync.open(prefs, selected, profile);
    final pos = db.pos!;
    Future<void> flush() async {
      expect(await db.save(), isTrue);
      await pos.sync();
      expect(
        pos.queue.map((e) => e['path']),
        isEmpty,
        reason: '${pos.failure} ${pos.error}',
      );
    }

    expect(db.isOwner, isTrue);
    expect(db.history, isEmpty);
    expect(db.products, isEmpty);
    expect(db.open, isFalse);
    db.toggleTill(5000);
    db.editProduct(null, {
      'code': '750001',
      'name': 'Pan',
      'price': 1000,
      'cost': 500,
      'category': 'Básicos',
      'stock': 30,
      'min': 2,
    });
    final product = db.products.single;
    db.configureWarranty(product, 30, 'Producto con defecto');
    db.assignLot(product, 'A', 8, afterDays(10));
    db.toggleFavorite(product);
    db.setCount(product, 28);
    db.applyCount();
    db.createPromotion(product, 10, 2, today(), afterDays(5));
    db.add(product);
    db.add(product);
    final ticket = db.sell('Efectivo', 2000);
    final ref = db.reference(ticket);
    db.refund(ticket, {product['id']: 1});
    db.issueInvoice(ticket);
    db.addSupplier('Proveedor', '');
    db.placeOrder('Proveedor', [purchaseLine(product, 4, 510)]);
    db.closeOrder(db.orders.first, receive: true);
    db.addExpense('Insumos', 'Papel', 200);
    db.add(product);
    db.issueQuote();
    db.add(product);
    db.pauseSale();
    db.resumeSale(db.paused.single);
    final order = db.reserve(200, afterDays(2));
    db.addAdvance(order, 100);
    final paid = db.completeLayaway(order);
    final paidRef = db.reference(paid);
    db.recordLoss(product, 1, 'Merma', lot: db.lots.single);
    db.editProduct(product, {
      ...product,
      'stock': product['stock'] + 2,
      'price': 1200,
    });
    db.transfer(product, other['id'], 2);
    db.configureStore('Mercado', 'Entrada', true, {});
    final pickup = db.placePickup(messageChannel, {product['id']: 1});
    db.changePickup(pickup, 'En preparación');
    db.changePickup(pickup, 'Listo');
    db.changePickup(pickup, 'Entregado');
    final expected = product['stock'];
    final first = pos.queue.first;
    await flush();
    await changed.future.timeout(const Duration(seconds: 5));
    await selected.request(first['path'], first['body']);
    await pos.refresh();
    expect(pos.error, isNull);
    expect(db.history, hasLength(3));
    expect(db.pickups.single['status'], 'Entregado');
    final south = await PosSync.open(
      prefs,
      session.select(other['id']),
      profile,
    );
    expect(south.products.single['stock'], 2);
    await south.pos!.stop();
    expect(db.lookupReceipt(ref), isNotNull);
    expect(db.lookupReceipt(paidRef), isNotNull);
    expect(db.products.single['stock'], expected);
    expect(db.products.single['price'], 1200);
    expect(db.products.single['warrantyDays'], 30);
    expect(db.orders.single['status'], 'Recibido');
    expect(db.favorites.single, db.products.single['id']);
    expect(db.credited(db.lookupReceipt(ref)!), 900);
    expect(db.invoices.single['total'], 900);
    expect(db.openLayaways, isEmpty);
    expect(db.quotes.single['total'], 1000);
    await selected.request('staff', {
      'login': 'caja',
      'password': data['password'],
      'name': 'Cajera',
      'role': 'cashier',
      'active': true,
      'branch': selected.branch,
    });
    final clerk = await api.login({...data, 'login': 'caja'});
    final cashier = await PosSync.open(
      prefs,
      clerk.select(selected.branch!),
      await clerk.request('me'),
    );
    expect(cashier.canManage, isFalse);
    expect(cashier.products.single.containsKey('cost'), isFalse);
    final prior = cashier.lookupReceipt(ref)!;
    cashier.requestRefund(prior);
    await cashier.save();
    await cashier.pos!.sync();
    await pos.refresh();
    db.decideRefund(db.approvals.single, true);
    await flush();
    await cashier.pos!.refresh();
    expect(cashier.canRefund(cashier.lookupReceipt(ref)!), isTrue);
    cashier.refund(cashier.lookupReceipt(ref)!);
    await cashier.save();
    await cashier.pos!.sync();
    expect(cashier.pos!.queue, isEmpty);
    await clerk.request('logout', {});
    db.toggleTill(6900);
    await flush();
    await pos.stop();
    await session.request('logout', {});
    await revoked.future.timeout(const Duration(seconds: 5));
    final again = await api.login(data);
    final reopened = await PosSync.open(
      prefs,
      again.select(profile['scope']['branch']),
      await again.request('me'),
    );
    expect(reopened.open, isFalse);
    expect(reopened.history, hasLength(3));
    await again.request('logout', {});
  }, timeout: const Timeout(Duration(minutes: 1)));
}
