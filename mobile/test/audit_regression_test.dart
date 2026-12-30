import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/business.dart';
import 'package:point/main.dart';
import 'package:point/quotes.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

RecordMap _product(int id) => {
  'id': id,
  'name': 'Pan $id',
  'category': 'Básicos',
  'price': 100,
  'stock': 5,
  'cost': 40,
  'image': '',
  'min': 1,
  'code': 'p$id',
  'version': 1,
};

RecordMap _grants(List<String> permissions) {
  final me = profile('cashier');
  me['scope'] = <String, dynamic>{...me['scope'], 'permissions': permissions};
  return me;
}

class _Ledger extends Server {
  String shift = 'turno-inicial';
  bool deny = false, active = true, lost = false, rejectGift = false;
  bool invalid = false, wrongShift = false;
  int allowed = 0;
  final gifts = <RecordMap>[];
  final amounts = {for (final m in methods) m: m == 'Efectivo' ? 50100 : 0};
  _Ledger() {
    availableProducts = [_product(1), _product(2)];
  }

  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'tills' && wrongShift) {
      return {
        'name': data!['box'],
        'open': true,
        'shiftId': 'otro-turno',
        'float': data['amount'],
      };
    }
    if (path.startsWith('snapshot')) {
      if (deny) throw const PosFailure(403);
      final snapshot = await super.request(path, data);
      snapshot['truncated'] = ['sales', 'expenses'];
      snapshot['branch']['boxes'][0] = {
        'name': 'Caja A',
        'open': active,
        'shiftId': shift,
      };
      snapshot['branch']['rewardRule'] = {
        'active': true,
        'step': 100,
        'threshold': 2,
        'gift': 1,
        'version': 'regla-1',
      };
      return snapshot;
    }
    if (path == 'order-status') {
      allowed++;
      return {'ok': true};
    }
    if (path.startsWith('reconcile')) {
      final uri = Uri.parse(path);
      return {
        'date': uri.queryParameters['date'] ?? '2026-12-30',
        'box': uri.queryParameters['box'] ?? '',
        'expected': invalid ? {'Efectivo': 50100} : amounts,
      };
    }
    if (path.startsWith('insights?kind=dashboard')) {
      return {
        'date': '2026-12-30',
        'count': 501,
        'total': 50100,
        'stats': {
          'week': {'value': 50200},
          'month': {'value': 51000},
        },
        'points': [
          for (int i = 0; i < 7; i++) {'now': i == 6 ? 50100 : 0},
        ],
        'leaders': [
          {'id': 1, 'name': 'Pan 1', 'qty': 501},
        ],
      };
    }
    if (path.startsWith('insights?kind=finance')) {
      return {
        'from': '2026-12-01',
        'to': '2026-12-30',
        'revenue': 50100,
        'cost': 20040,
        'waste': 40,
        'rewards': 20,
        'spending': 10100,
      };
    }
    if (path == 'subscription') return {'plan': 'Esencial'};
    if (path == 'resolve') return {'token': 'wallet'};
    if (path == 'balance') return {'points': 10};
    if (path == 'gifts') {
      gifts.add({...data!});
      if (rejectGift) throw const PosFailure(409);
      if (lost) {
        lost = false;
        throw const PosFailure(503);
      }
      return {
        'productId': 1,
        'product': 'Nombre confirmado',
        'points': 2,
        'ruleVersion': 'regla-1',
        'balance': 8,
        'cost': 40,
        'at': 500,
        'redemption': 'recibo-1',
      };
    }
    return super.request(path, data);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late SharedPreferences prefs;
  late _Ledger api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    api = _Ledger();
  });
  Future<Store> open([RecordMap? me]) =>
      PosSync.open(prefs, api, me ?? profile());
  test('Una reapertura genera otro identificador y conserva el turno de cada operación', () async {
    api.active = false;
    final db = await open();
    db.toggleTill(500);
    final first = db.requireShift();
    db.add(db.products.first);
    final sale = db.sell('Efectivo', 100);
    db.refund(sale);
    db.add(db.products.first);
    final order = db.reserve(10, today());
    db.addAdvance(order, 20);
    db.completeLayaway(order);
    db.toggleTill(500);
    db.toggleTill(2000);
    final queue = db.pos!.queue;
    expect(queue.take(7).map((e) => e['body']['shiftId']), everyElement(first));
    expect(queue.last['body']['shiftId'], db.requireShift());
    expect(db.requireShift(), isNot(first));
    expect(
      queue.map((e) => e['body']['requestId']).toSet(),
      hasLength(queue.length),
    );
  });
  test(
    'Una apertura sin confirmación del turno no libera la venta siguiente',
    () async {
      api.active = false;
      api.wrongShift = true;
      final db = await open();
      db.toggleTill(500);
      db.add(db.products.first);
      db.sell('Efectivo', 100);
      await db.save();
      await db.pos!.sync();
      expect(db.pos!.failure, 502);
      expect(db.pos!.pending, 2);
      expect(api.writes, isEmpty);
      api.wrongShift = false;
      await db.pos!.sync();
      expect(db.pos!.pending, 0);
      expect(api.writes.last['path'], 'sales');
    },
  );
  test('Una venta rechazada por cambio de turno y su cierre sobreviven sin afectar a la reapertura', () async {
    final db = await open();
    db.add(db.products.first);
    db.sell('Efectivo', 100);
    db.toggleTill(100);
    await db.pos!.persist();
    api.shift = 'turno-nuevo';
    api.fail = 409;
    await db.pos!.refresh();
    expect(db.requireShift(), 'turno-nuevo');
    expect(db.pos!.held, hasLength(2));
    expect(db.pos!.held.first['review'], 'shift');
    expect(api.writes.single['path'], 'sales');
    await db.pos!.stop();
    final renewed = await open();
    expect(renewed.pos!.held, hasLength(2));
    expect(renewed.pos!.held.last['body']['shiftId'], 'turno-inicial');
    expect(api.writes, hasLength(1));
  });
  test('Un 409 con el mismo turno exige resolver la venta y no se oculta como reapertura', () async {
    final db = await open();
    db.add(db.products.first);
    db.sell('Efectivo', 100);
    api.fail = 409;
    await db.save();
    await db.pos!.sync();
    expect(db.pos!.held, isEmpty);
    expect(db.pos!.failure, 409);
    expect(db.pos!.queue.single['path'], 'sales');
  });
  test('Un 409 de conciliación conserva el conteo para revisar y permite volver a consultar', () async {
    final db = await open();
    final reviewed = await db.reviewPayments(null, 0);
    db.reconcile(reviewed.date, 0, reviewed.expected, reviewed: reviewed);
    api.fail = 409;
    await db.save();
    await db.pos!.sync();
    expect(db.pos!.held, isEmpty);
    expect(db.pos!.staleReview?['actual'], reviewed.expected);
    expect(db.reviews, isEmpty);
    expect(db.pos!.reviewMessage, contains('Conciliación'));
    api.amounts['Efectivo'] = 50200;
    api.fail = null;
    final updated = await db.reviewPayments(reviewed.date, 0);
    expect(updated.expected['Efectivo'], 50200);
    db.reconcile(updated.date, 0, updated.expected, reviewed: updated);
    await db.save();
    await db.pos!.sync();
    expect(db.pos!.staleReview, isNull);
    expect(db.reviews.single['expected']['Efectivo'], 50200);
  });
  test('403 en una venta conserva el ID, admite pedidos y reenvía una vez con permiso', () async {
    final db = await open(_grants(['sell', 'orders']));
    db.add(db.products.first);
    final sale = db.sell('Efectivo', 100);
    final id = db.pos!.queue.single['body']['requestId'];
    await db.pos!.persist();
    await db.pos!.stop();
    api.fail = 403;
    for (var i = 0; i < 2; i++) {
      final limited = await open(_grants(['orders']));
      expect(limited.pos!.locked, isFalse);
      expect(limited.can('orders'), isTrue);
      expect(limited.can('sell'), isFalse);
      expect(limited.pos!.held.single['body']['requestId'], id);
      expect(() => limited.sell('Efectivo', 100), throwsStateError);
      limited.send('order-status', {'id': 'o$i', 'status': 'Listo'});
      await limited.save();
      await limited.pos!.sync();
      expect(limited.pos!.pending, 1);
      await limited.pos!.stop();
    }
    expect(api.allowed, 2);
    expect(api.writes, hasLength(1));
    api.fail = null;
    final restored = await open(_grants(['sell', 'orders']));
    expect(restored.pos!.pending, 0);
    expect(api.posted[id]?['ref'], sale['ref']);
    expect(api.posted, hasLength(1));
    api.deny = true;
    await expectLater(
      open(_grants(['orders'])),
      throwsA(isA<PosFailure>().having((e) => e.status, 'status', 403)),
    );
  });
  test(
    'El corte de historial no afecta a Resumen, Finanzas ni Conciliación',
    () async {
      final db = await open();
      expect(db.history, isEmpty);
      final dashboard = await db.salesDashboard();
      expect(dashboard.count, 501);
      expect(dashboard.total, 50100);
      expect(dashboard.week, 50200);
      final profit = await db.fullProfit(month: true);
      expect(profit.sales, 50100);
      expect(profit.spent, 10100);
      expect(profit.net, 19900);
      final review = await db.reviewPayments(null, 0);
      expect(review.expected['Efectivo'], 50100);
      expect(() => db.expectedPayments(review.date, 0), throwsStateError);
      expect(
        () => db.reconcile(review.date, 0, review.expected),
        throwsStateError,
      );
      expect(
        () =>
            db.reconcile(review.date, null, review.expected, reviewed: review),
        throwsStateError,
      );
      api.invalid = true;
      await expectLater(
        db.reviewPayments(review.date, 0),
        throwsA(isA<PosFailure>()),
      );
      db.reconcile(review.date, 0, review.expected, reviewed: review);
      final request = db.pos!.queue.single['body'];
      expect(request['expected'], api.amounts);
      expect(request['actual'], api.amounts);
      expect(request['box'], 'Caja A');
      await expectLater(db.reviewPayments(review.date, 0), throwsStateError);
    },
  );
  testWidgets(
    'Resumen muestra 501 tickets y Conciliación bloquea una respuesta incompleta',
    (t) async {
      final db = await open();
      t.view.physicalSize = const Size(360, 740);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      expect(find.textContaining('501 ventas'), findsOneWidget);
      expect(find.text(money(50100)), findsOneWidget);
      await t.tap(find.text('Más'));
      await t.pumpAndSettle();
      api.invalid = true;
      final link = find.text('Conciliación de pagos');
      await t.ensureVisible(link);
      await t.pumpAndSettle();
      await t.tap(link);
      await t.pumpAndSettle();
      expect(find.text('Usar importes esperados'), findsNothing);
      expect(find.text('Guardar revisión'), findsNothing);
      api.invalid = false;
      await t.tap(find.text('Volver a consultar'));
      await t.pumpAndSettle();
      expect(find.text('Esperado ${money(50100)}'), findsOneWidget);
      expect(find.text('Usar importes esperados'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );
  test(
    'Se aceptan 500 líneas y se detiene la 501 antes de mutar la venta',
    () async {
      api.availableProducts = [for (var n = 1; n <= 501; n++) _product(n)];
      final db = await open();
      for (final p in db.products.take(500)) {
        db.add(p);
      }
      expect(() => db.add(db.products.last), throwsStateError);
      expect(db.add(db.products.first), isTrue);
      db.cart[501] = 1;
      expect(() => db.sell('Efectivo', 50200), throwsStateError);
      expect(() => db.issueQuote(), throwsStateError);
      expect(db.pos!.queue, isEmpty);
      expect(db.history, isEmpty);
      expect(db.products.first['stock'], 5);
      db.cart.remove(501);
      db.sell('Efectivo', 50100);
      expect(db.pos!.queue.single['body']['lines'], hasLength(500));
      expect(
        () => checkPosBody({'text': 'é' * (maxPosBodyBytes ~/ 2)}),
        throwsStateError,
      );
    },
  );
  test('Un ticket antiguo de 501 líneas se conserva para revisión y permite nuevos envíos', () async {
    final db = await open();
    db.add(db.products.first);
    db.sell('Efectivo', 100);
    await db.pos!.persist();
    final key = db.pos!.key;
    final raw = jsonDecode(prefs.getString(key)!);
    final request = raw['queue'][0]['body'];
    request['lines'] = [
      for (var n = 1; n <= 501; n++) {'id': n, 'qty': 1, 'price': 100},
    ];
    await prefs.setString(key, jsonEncode(raw));
    final next = await open();
    expect(next.pos!.held.single['review'], 'size');
    expect(next.pos!.held.single['body'], request);
    expect(api.writes, isEmpty);
    next.add(next.products.first);
    next.sell('Efectivo', 100);
    await next.save();
    await next.pos!.sync();
    expect(api.writes.single['path'], 'sales');
    expect(next.pos!.held.single['body'], request);
  });
  test('Una reserva de terminal ya forma parte del total retenido', () async {
    api.availableProducts = [
      {..._product(1), 'stock': 1, 'pickupHeld': 1, 'terminalHeld': 1},
    ];
    final db = await open();
    expect(db.available(db.products.single), 0);
    expect(db.add(db.products.single), isFalse);
    db.cart[1] = 1;
    expect(() => db.issueQuote(), throwsStateError);
    expect(db.quotes, isEmpty);
  });
  test('Un canje rechazado por cambio de regla obliga a confirmar sin descontar stock', () async {
    final db = await open();
    final access = await db.rewardBalance('55 1234 5678');
    api.rejectGift = true;
    await expectLater(db.redeemReward(access), throwsStateError);
    expect(api.gifts.single['productId'], 1);
    expect(api.gifts.single['points'], 2);
    expect(api.gifts.single['ruleVersion'], 'regla-1');
    expect(db.pendingRedemption, isNull);
    expect(db.redemptions, isEmpty);
    expect(db.products.first['stock'], 5);
    await expectLater(db.redeemReward(access), throwsStateError);
    expect(api.gifts, hasLength(1));
  });
  test(
    'Un canje recupera el recibo confirmado por API con el mismo folio',
    () async {
      final db = await open();
      final access = await db.rewardBalance('55 1234 5678');
      api.lost = true;
      await expectLater(db.redeemReward(access), throwsA(isA<PosFailure>()));
      expect(db.pendingRedemption, isNotNull);
      expect(await db.redeemReward(), 8);
      expect(api.gifts.first, api.gifts.last);
      expect(db.redemptions.single['product'], 'Nombre confirmado');
      expect(db.redemptions.single['id'], 'recibo-1');
      expect(db.redemptions.single['points'], 2);
      expect(db.products.first['stock'], 4);
    },
  );
}
