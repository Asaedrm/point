// Explicit opt-in. Creates a fresh isolated business on a local development bridge.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/business.dart';
import 'package:point/growth.dart';
import 'package:point/invoice.dart';
import 'package:point/inventory.dart';
import 'package:point/quotes.dart';
import 'package:point/stocktake.dart';
import 'package:point/store.dart';
import 'package:point/support.dart';
import 'package:point/team.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'credit_live_test.dart' as credit;
import 'counter_live_test.dart' as counter;
import 'continuity_live_test.dart' as continuity;
import 'retail_live_test.dart' as retail;
import 'checkout_live_test.dart' as checkout;

Future<void> _support(PosSync owner, PosSync employee) async {
  final business = SupportDesk(owner), personal = SupportDesk(employee);
  Future<String> create(SupportDesk desk) => desk.create(
    branchId: desk.branch,
    category: 'devices',
    subject: 'Prueba de lector',
    message: 'El lector de prueba se desconecta.',
    blocked: false,
  );
  final restricted = await create(business);
  final own = await create(personal);
  expect((await business.inbox()).cases, hasLength(2));
  expect((await personal.inbox()).cases.single.id, own);
  await expectLater(
    personal.thread(restricted),
    throwsA(isA<PosFailure>().having((e) => e.status, 'status', 404)),
  );
  final current = await personal.thread(own);
  await business.reply(current.ticket, 'Reiniciamos el equipo de prueba.');
  await expectLater(
    personal.reply(current.ticket, 'Sigue fallando.'),
    throwsA(isA<PosFailure>().having((e) => e.status, 'status', 409)),
  );
  await personal.reply((await personal.thread(own)).ticket, 'Ya funciona.');
  final reviewed = await business.thread(own);
  expect(reviewed.messages, hasLength(3));
  expect(reviewed.messages.last.text, 'Ya funciona.');
  expect(employee.pending, 0);
}

void main() {
  if (!const bool.fromEnvironment('POINT_POS_E2E')) return;
  credit.main();
  counter.main();
  continuity.main();
  retail.main();
  checkout.main();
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
    const port = int.fromEnvironment('POINT_POS_TEST_PORT', defaultValue: 4303);
    final api = PosApi('http://127.0.0.1:$port');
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
    // The current plan is Esencial. WhatsApp orders work with a closed shop.
    db.configureStore('Mercado', 'Entrada', false, {});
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
    final totals = await InventoryReport.load(db, 30);
    expect(totals.partial, isFalse);
    expect(totals.advanced, isFalse);
    final id = db.products.single['id'];
    expect(totals.units(id), 3);
    final membership = await selected.request('subscription');
    if (membership['sandbox'] == true) {
      final preview = await selected.request('subscription/quote', {
        'plan': 'Pro',
        'code': '',
      });
      final activation = {
        'plan': 'Pro',
        'code': '',
        'due': preview['due'],
        'months': preview['months'],
        'requestId': subscriptionRequestId(),
      };
      final activated = await selected.request(
        'subscription/activate',
        activation,
      );
      expect(activated['plan'], 'Pro');
      expect(
        await selected.request('subscription/activate', activation),
        activated,
      );
      final report = await InventoryReport.load(db, 90);
      expect(report.days, 90);
      expect(report.advanced, isTrue);
      expect(report.breakdown({id}).products[id], 3);
      // Act as a separate desktop for the duration of this isolated test.
      // Flutter observes reservations through its ordinary snapshot cursor.
      final plus = await selected.request('subscription/quote', {
        'plan': 'Plus',
        'code': '',
      });
      await selected.request('subscription/activate', {
        'plan': 'Plus',
        'code': '',
        'due': plus['due'],
        'months': plus['months'],
        'requestId': subscriptionRequestId(),
      });
      db.configureStore('Mercado', 'Entrada', true, {});
      await flush();
      expect((await selected.request('settings'))['open'], isTrue);
      final shift = {
        'session': newOrderId(),
        'secret': newOrderId(),
        'box': db.till,
        'shiftId': db.requireShift(),
      };
      final opened = await selected.request('lan/open', shift);
      expect(opened['session'], shift['session']);
      expect(opened['shiftId'], shift['shiftId']);
      await pos.refresh();
      expect(db.shop['lanActive'], isTrue);
      expect(() => db.sell('Efectivo', 10000), throwsStateError);
      await selected.request('lan/close', {...shift, 'count': 0});
      await pos.refresh();
      expect(db.shop['lanActive'], isFalse);
      final cancelled = await selected.request('subscription/cancel', {});
      // Cancellation only takes effect after the paid period.
      expect(cancelled['plan'], 'Plus');
      expect(cancelled['nextPlan'], 'Esencial');
      expect((await InventoryReport.load(db, 90)).days, 90);
    }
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
    final account = await selected.request('staff', {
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
    expect(cashier.history, isEmpty);
    expect(cashier.lookupReceipt(ref), isNull);
    await _support(pos, cashier.pos!);
    cashier.add(cashier.products.single);
    final ownSale = cashier.sell('Efectivo', 1200);
    final ownRef = cashier.reference(ownSale);
    await cashier.save();
    await cashier.pos!.refresh();
    expect(cashier.history, hasLength(1));
    final prior = cashier.lookupReceipt(ownRef)!;
    cashier.requestRefund(prior);
    await cashier.save();
    await cashier.pos!.sync();
    await pos.refresh();
    db.decideRefund(db.approvals.single, true);
    await flush();
    await cashier.pos!.refresh();
    expect(cashier.canRefund(cashier.lookupReceipt(ownRef)!), isTrue);
    cashier.refund(cashier.lookupReceipt(ownRef)!);
    await cashier.save();
    await cashier.pos!.sync();
    expect(cashier.pos!.queue, isEmpty);
    await cashier.pos!.stop();
    await selected.request('staff', {
      'id': account['id'],
      'version': account['version'],
      'login': 'caja',
      'name': 'Cajera',
      'role': 'cashier',
      'permissions': ['sell', 'discounts'],
      'active': true,
      'branch': selected.branch,
    });
    await expectLater(
      clerk.request('me'),
      throwsA(isA<PosFailure>().having((e) => e.status, 'status', 401)),
    );
    final renewed = await api.login({...data, 'login': 'caja'});
    final custom = await PosSync.open(
      prefs,
      renewed.select(selected.branch!),
      await renewed.request('me'),
    );
    expect(custom.history, hasLength(1));
    expect(custom.lookupReceipt(ref), isNull);
    expect(custom.can('orders'), isFalse);
    expect(custom.can('discounts'), isTrue);
    custom.add(custom.products.single);
    custom.setDiscount(custom.products.single['id'], 25);
    final discounted = custom.sell('Efectivo', 1200);
    expect(discounted['total'], 900);
    await custom.save();
    await custom.pos!.refresh();
    expect(custom.pos!.queue, isEmpty);
    expect(custom.history, hasLength(2));
    expect(custom.history.every((s) => s['sellerId'] == account['id']), isTrue);
    await custom.pos!.stop();
    await renewed.request('logout', {});
    await pos.refresh();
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
    expect(reopened.history, hasLength(5));
    await again.request('logout', {});
  }, timeout: const Timeout(Duration(minutes: 1)));
  const port = int.fromEnvironment('POINT_POS_TEST_PORT', defaultValue: 4303);
  test('Retirar un permiso preserva el ticket sin bloquear la sucursal y los totales cubren todo el historial', () async {
    expect(port, greaterThan(0));
    final previous = HttpOverrides.current;
    HttpOverrides.global = null;
    addTearDown(() => HttpOverrides.global = previous);
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final api = PosApi('http://127.0.0.1:$port');
    final data = <String, dynamic>{
      'tenant': 'audit-${DateTime.now().microsecondsSinceEpoch}',
      'password': List.generate(36, (_) => Random.secure().nextInt(10)).join(),
    };
    final session = await api.login({
      ...data,
      'login': 'owner',
      'name': 'Ana',
      'branchName': 'Centro',
    }, register: true);
    final profile = await session.request('me');
    final branch = profile['scope']['branch'];
    final owner = session.select(branch);
    final store = await PosSync.open(prefs, owner, profile);
    store.toggleTill(5000);
    store.editProduct(null, {
      'code': '750001',
      'name': 'Pan',
      'price': 1000,
      'cost': 500,
      'category': 'Básicos',
      'stock': 700,
      'min': 2,
    });
    expect(await store.save(), isTrue);
    await store.pos!.sync();
    expect(store.pos!.queue, isEmpty);
    final employee = <String, dynamic>{
      'login': 'caja',
      'name': 'Cajera',
      'role': 'cashier',
      'active': true,
      'branch': branch,
    };
    var account = await owner.request('staff', {
      ...employee,
      'password': data['password'],
    });
    Future<PosApi> login() => api.login({...data, 'login': 'caja'});
    final clerk = await login();
    final db = await PosSync.open(
      prefs,
      clerk.select(branch),
      await clerk.request('me'),
    );
    db.add(db.products.single);
    final ticket = db.sell('Efectivo', 1000);
    final ref = db.reference(ticket);
    final pos = db.pos!;
    // Equivalente a persistir sin red antes de que salga la petición.
    expect(await pos.persist(), isTrue);
    final key = pos.key;
    final requestId = pos.queue.single['body']['requestId'];
    await pos.stop();

    Future<void> setGrants(List<String> grants) async {
      account = await owner.request('staff', {
        ...employee,
        'id': account['id'],
        'version': account['version'],
        'permissions': grants,
      });
    }

    await setGrants(['orders']);
    for (var i = 1; i <= 2; i++) {
      final next = await login();
      final me = await next.request('me');
      expect(me['scope']['permissions'], ['orders']);
      final limited = await PosSync.open(prefs, next.select(branch), me);
      expect(limited.pos!.locked, isFalse);
      expect(limited.can('sell'), isFalse);
      expect(limited.can('orders'), isTrue);
      expect(limited.pos!.held.single['review'], 'permission');
      await limited.pos!.stop();
      final saved = jsonDecode(prefs.getString(key)!);
      expect(saved['queue'].single['body']['requestId'], requestId);

      await next.request('logout', {});
    }
    // Control que demuestra que la venta se conservó en este caso de prueba.
    await setGrants(['sell', 'orders']);
    final restored = await login();
    final fresh = await PosSync.open(
      prefs,
      restored.select(branch),
      await restored.request('me'),
    );
    expect(fresh.pos!.pending, 0);
    expect(fresh.history, hasLength(1));
    expect(fresh.reference(fresh.history.single), ref);
    await store.pos!.refresh();
    final shift = store.requireShift();
    final product = store.products.single;
    final actual = await store.reviewPayments(null, 0);
    expect(actual.expected['Efectivo'], 1000);

    for (var i = 2; i <= 501; i++) {
      await owner.request('sales', {
        'requestId': newOrderId(),
        'box': store.till,
        'shiftId': shift,
        'ref': 'PT1${newOrderId().toUpperCase()}',
        'lines': [
          {'id': product['id'], 'qty': 1, 'price': 1000},
        ],
        'received': 1000,
        'payments': {'Efectivo': 1000},
      });
      if (i >= 499) {
        final day = await store.salesDashboard();
        expect(day.count, i);
        expect(day.total, 1000 * i);
        expect(
          (await store.reviewPayments(day.date, 0)).expected['Efectivo'],
          1000 * i,
        );
      }
    }
    for (var i = 0; i < 101; i++) {
      await owner.request('expenses', {
        'requestId': newOrderId(),
        'category': 'Insumos',
        'concept': 'Papel',
        'amount': 100,
      });
    }
    await store.pos!.refresh();
    expect(store.history, hasLength(500));
    expect(store.expenses, hasLength(100));
    final finance = await store.fullProfit();
    expect(finance.sales, 501000);
    expect(finance.spent, 10100);
    final confirmed = await store.reviewPayments(null, 0);
    expect(confirmed.expected['Efectivo'], 501000);
    store.reconcile(confirmed.date, 0, confirmed.expected, reviewed: confirmed);
    await store.save();
    await store.pos!.refresh();
    expect(store.pos!.pending, 0);
    expect(store.reviews.single['difference']['Efectivo'], 0);
    // A stale client cannot submit an old expectation as a new count.
    await expectLater(
      owner.request('reviews', {
        'requestId': newOrderId(),
        'date': posDate(actual.date),
        'box': store.till,
        'actual': actual.expected,
        'expected': actual.expected,
      }),
      throwsA(isA<PosFailure>().having((e) => e.status, 'status', 409)),
    );
    // The second record still has a local ID when the batch is queued.
    final bread = store.lookup('750001')!;
    final available = bread['stock'];
    store.editProduct(bread, {...bread, 'category': 'Panadería'});
    store.editProduct(null, {
      'code': '750002',
      'name': 'Bolillo',
      'price': 500,
      'cost': 200,
      'stock': 8,
      'min': 1,
      'category': '  panaderia ',
    });
    final roll = store.lookup('750002')!;
    expect(roll['category'], 'Panadería');
    expect(
      store.assignCategory([
        CategorySelection(bread),
        CategorySelection(roll),
      ], 'Pan de la casa'),
      2,
    );
    expect(await store.save(), isTrue);
    await store.pos!.refresh();
    expect(store.pos!.pending, 0);
    final remote = rows(
      (await owner.request('snapshot'))['branch']['products'],
    );
    expect(remote.map((p) => p['category']), everyElement('Pan de la casa'));
    expect(
      remote.singleWhere((p) => p['code'] == '750001')['stock'],
      available,
    );
    expect(remote.singleWhere((p) => p['code'] == '750002')['stock'], 8);
    await fresh.pos!.stop();
    await store.pos!.stop();
    await restored.request('logout', {});
    await session.request('logout', {});
  }, timeout: const Timeout(Duration(minutes: 2)));
}
