import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/main.dart';
import 'package:point/returns.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:point/ticket.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show MockWallet, TestCamera;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Store db;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    db = Store(
      await SharedPreferences.getInstance(),
      rows(jsonDecode(await rootBundle.loadString('assets/catalog.json'))),
      walletApi: MockWallet(),
    );
  });

  test(
    'Promociones por unidad, fechas, desactivación y precios de devolución',
    () async {
      final p = db.find(2);
      db.createPromotion(p, 40, 2, afterDays(1), afterDays(8));
      db.createPromotion(p, 10, 1, today(), today());
      db.createPromotion(p, 25, 2, today(), afterDays(2), label: 'Pareja');
      expect(db.activePromotions.length, 2);
      expect(db.quote(p, 1)['price'], 2565);
      expect(db.quote(p, 2)['price'], 2138);
      db.togglePromotion(db.promotions.first);
      expect(db.quote(p, 2)['price'], 2565);
      db.togglePromotion(db.promotions.first);
      db.add(p);
      db.add(p);
      expect(savings(db.lines), 1424);
      final ticket = db.sell('Efectivo', 4276);
      p['price'] = 8888;
      final event = db.refund(ticket, {2: 1});
      expect(event['total'], 2138);
      db.createPromotion(db.find(1), 20, 1, today(), today());
      final exchange = db.exchange(ticket, {2: 1}, {1: 1});
      expect(exchange['difference'], -538);
      expect(db.history.first['total'], 1600);
      expect(db.returned(ticket), isTrue);
      expect(
        () => db.createPromotion(p, 100, 1, today(), today()),
        throwsStateError,
      );
      expect(
        () => db.createPromotion(p, 20, 1, afterDays(5), today()),
        throwsStateError,
      );
      db.state['branch'] = 1;
      expect(db.promotions, isEmpty);
    },
  );

  test('FEFO omite vencidos y reintegra cada lote original en devoluciones parciales', () async {
    final p = db.find(1);
    db.assignLot(p, 'Largo', 3, afterDays(8));
    db.assignLot(p, 'Corto', 2, today());
    db.assignLot(p, 'Vencido', 57, afterDays(-1));
    expect(db.available(p), 5);
    expect(db.expiringLots.length, 2);
    expect(p['stock'], 62);
    expect(() => db.assignLot(p, 'Otro', 1, today()), throwsStateError);
    for (var i = 0; i < 5; i++) {
      expect(db.add(p), isTrue);
    }
    expect(db.add(p), isFalse);
    final sale = db.sell('Efectivo', 10000);
    final parts = rows(rows(sale['lines']).single['allocations']);
    expect(parts.first['lot'], db.lots[1]['id']);
    expect(db.available(p), 0);
    expect(db.lots.last['qty'], 57);
    db.refund(sale, {1: 1});
    expect(db.lots[1]['qty'], 1);
    db.refund(sale, {1: 2});
    expect(db.lots.first['qty'], 1);
    db.refund(sale);
    expect(db.lots.first['qty'], 3);
    expect(db.lots[1]['qty'], 2);
    expect(() => db.recordLoss(p, 1, 'No asignado'), throwsStateError);
    expect(() => db.recordLoss(p, 1, '', lot: db.lots.last), throwsStateError);
    db.recordLoss(p, 57, 'Caducidad', lot: db.lots.last);
    expect(db.losses.single['total'], 57 * 1400);
    expect(p['stock'], 5);
    expect(db.available(p), 5);
    expect(db.audit.first['action'], 'Merma registrada');
    await db.save();
    final saved = Store(db.prefs, db.catalog);
    expect(saved.available(saved.find(1)), 5);
    expect(saved.losses.single['reason'], 'Caducidad');
  });

  test('Apartado respeta caducidad, abonos, Wallet y precio congelado, una sola venta', () async {
    final p = db.find(2);
    db.assignLot(p, 'leche', 3, afterDays(1));
    db.add(p);
    db.add(p);
    db.createPromotion(p, 10, 2, today(), afterDays(7));
    expect(() => db.reserve(500, afterDays(2)), throwsStateError);
    expect(p['stock'], 4);
    expect(db.cart, {2: 2});
    db.chooseWallet({'token': 'delivery'});
    final order = db.reserve(500, today());
    db.addAdvance(order, 1000);
    expect(db.openLayaways, [order]);
    expect(db.wallet, isNull);
    expect(db.cart, isEmpty);
    expect(db.shop['sales'], isEmpty);
    expect(p['stock'], 2);
    p['price'] = 10000;
    db.togglePromotion(db.promotions.first);
    db.add(db.find(1));
    final ticket = db.completeLayaway(order);
    expect(db.cart, {1: 1});
    expect(p['stock'], 2);
    expect(ticket['total'], 5130);
    expect(ticket['deposit'], 1500);
    expect(ticket['wallet']['token'], 'delivery');
    expect(db.lookupReceipt(db.reference(ticket)), ticket);
    expect(db.openLayaways, isEmpty);
    expect(() => db.completeLayaway(order), throwsStateError);
    expect(() => db.cancelLayaway(order), throwsStateError);
    expect(() => db.addAdvance(order, 10), throwsStateError);
    await db.syncWallet();
    final delivered = (db.walletApi as MockWallet).deliveries.single['ticket'];
    expect(delivered['deposit'], 1500);
    expect(delivered['lines'].single['regularPrice'], 2850);
    expect(delivered['lines'].single['cost'], isNull);
    expect(delivered['lines'].single['allocations'], isNull);
    expect(
      (await ticketPdf(
        ticket,
        db.shop['name'],
        false,
        reference: db.reference(ticket),
      )).length,
      greaterThan(1000),
    );
    db.refund(ticket);
    expect(db.lots.single['qty'], 3);
    expect(p['stock'], 4);
  });

  test(
    'Una reserva caducada requiere cancelación y reembolso por encargado',
    () {
      final p = db.find(1);
      db.assignLot(p, 'vence', 1, today());
      db.add(p);
      final order = db.reserve(1000, today());
      db.addAdvance(order, 500);
      db.lots.single['expires'] = afterDays(-1).millisecondsSinceEpoch;
      order['lines'].single['allocations'].single['expires'] =
          db.lots.single['expires'];
      expect(() => db.completeLayaway(order), throwsStateError);
      db.switchOperator(3);
      expect(() => db.cancelLayaway(order), throwsStateError);
      expect(() => db.assignLot(p, 'L2', 2, today()), throwsStateError);
      expect(
        () => db.createPromotion(p, 10, 1, today(), today()),
        throwsStateError,
      );
      expect(() => db.recordLoss(p, 1, 'Roto'), throwsStateError);
      db.switchOperator(2);
      db.cancelLayaway(order);
      expect(total(db.advances), 0);
      expect(p['stock'], 62);
      expect(db.available(p), 61);
      expect(db.shop['sales'], isEmpty);
      expect(() => db.cancelLayaway(order), throwsStateError);
    },
  );

  Future<void> tap(WidgetTester t, String label) async {
    final target = find.text(label).last;
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
  }

  Future<void> open(WidgetTester t) async {
    t.view.physicalSize = const Size(375, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final cam = TestCamera(), previous = MobileScannerPlatform.instance;
    MobileScannerPlatform.instance = cam;
    addTearDown(() async {
      MobileScannerPlatform.instance = previous;
      await cam.frames.close();
    });
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
  }

  testWidgets('El cajero solicita autorización desde el ticket', (t) async {
    db.switchOperator(3);
    db.add(db.find(1));
    final sale = db.sell('Efectivo', 2000);
    await t.pumpWidget(MaterialApp(home: Returns(db, sale: sale)));
    await t.pumpAndSettle();
    expect(find.text('Cambio'), findsNothing);
    await tap(t, 'Solicitar autorización');
    expect(find.text('Autorización pendiente'), findsOneWidget);
    expect(db.approvals, hasLength(1));
    expect(db.find(1)['stock'], 61);
  });

  testWidgets('Cobrar permite apartar, abonar y liquidar desde Más', (t) async {
    db.add(db.find(1));
    db.createPromotion(db.find(1), 10, 1, today(), today());
    await open(t);
    await tap(t, 'Vender');
    await tap(t, 'Cobrar');
    expect(find.textContaining('Ahorro aplicado'), findsOneWidget);
    await tap(t, 'Apartar');
    await t.enterText(find.byType(TextFormField).last, '5');
    await t.pumpAndSettle();
    await tap(t, 'Confirmar apartado');
    expect(db.advances.single['total'], 500);
    await tap(t, 'Más');
    await tap(t, 'Apartados');
    await tap(t, 'Abonar o liquidar');
    await tap(t, 'Registrar abono');
    await t.enterText(find.byType(TextFormField).last, '3');
    await t.pumpAndSettle();
    await tap(t, 'Confirmar abono');
    await tap(t, 'Abonar o liquidar');
    await tap(t, r'Liquidar · $10.00');
    await tap(t, 'Confirmar liquidación');
    expect(db.history.first['deposit'], 800);
    expect(db.history.first['total'], 1800);
    expect(db.find(1)['stock'], 61);
  });

  testWidgets('Alta de promoción, asignación de lote y merma desde Más', (
    t,
  ) async {
    await open(t);
    await tap(t, 'Más');
    await tap(t, 'Promociones');
    await tap(t, 'Nueva promoción');
    await tap(t, 'Refresco Cola 600 ml');
    await tap(t, 'Guardar promoción');
    expect(db.activePromotions, hasLength(1));
    await t.pageBack();
    await t.pumpAndSettle();
    await tap(t, 'Lotes y mermas');
    await tap(t, 'Asignar lote');
    await tap(t, 'Leche entera 1 L');
    await t.enterText(find.byType(TextFormField).first, 'V01');
    await t.enterText(find.byType(TextFormField).last, '2');
    await t.pumpAndSettle();
    await tap(t, 'Guardar lote');
    expect(db.lots.single['qty'], 2);
    await tap(t, 'Registrar merma');
    await t.enterText(find.byType(TextFormField).last, 'Empaque dañado');
    await t.pumpAndSettle();
    await tap(t, 'Confirmar merma');
    expect(db.lots.single['qty'], 1);
    expect(db.find(2)['stock'], 3);
  });
}
