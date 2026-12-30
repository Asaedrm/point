import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/benefits_views.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:point/ticket.dart';
import 'package:point/wallet.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show TestCamera;

class BenefitsApi extends WalletApi {
  static const code = 'PW10123456789ABCDEF1234';
  final tickets = <String, RecordMap>{};
  final redeemed = <String>{};
  int points = 14;
  bool duplicate = false, lostResponse = false, deliveryBlocked = false;
  Completer<void>? gate;

  @override
  Future<RecordMap?> post(String path, RecordMap data) async {
    switch (path) {
      case 'resolve':
        if (data['value'] != code &&
            phoneKey(data['value']) != '525512345678') {
          return null;
        }
        return {'token': 'anonymous', 'label': 'private'};
      case 'deliver':
        if (deliveryBlocked) throw const HttpException('Sin conexión');
        final ticket = data['ticket'];
        tickets[ticket['ref']] = ticket;
        return {'ok': true};
      case 'balance':
        return {'points': points};
      case 'redeem':
        await gate?.future;
        expect(data.keys.toSet(), {'id', 'token', 'product', 'points', 'shop'});
        expect(data['id'], matches(r'^[a-f0-9]{32}$'));
        if (redeemed.contains(data['id'])) {
          duplicate = true;
        } else {
          if (points < data['points']) return {'ok': false, 'points': points};
          redeemed.add(data['id']);
          points -= data['points'] as int;
        }
        if (lostResponse) throw const HttpException('Sin respuesta');
        return {'ok': true, 'points': points};
    }
    return null;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Store db;
  late BenefitsApi api;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    api = BenefitsApi();
    db = Store(
      await SharedPreferences.getInstance(),
      rows(jsonDecode(await rootBundle.loadString('assets/catalog.json'))),
      walletApi: api,
    );
  });

  test('Saldo por sucursal y solicitud de canje idempotente tras pérdida de respuesta y reinicio', () async {
    final id = await db.merchantId();
    final access = await db.rewardBalance('55 1234 5678');
    expect(access.points, 14);
    db.state['branch'] = 1;
    expect(await db.merchantId(), isNot(id));
    await expectLater(db.redeemReward(access), throwsStateError);
    db.state['branch'] = 0;
    db.assignLot(db.find(1), 'A', 1, afterDays(2));
    db.assignLot(db.find(1), 'B', 1, today());
    db.add(db.find(2));
    db.chooseWallet({'token': 'otro'});
    api.lostResponse = true;
    await expectLater(db.redeemReward(access), throwsA(isA<HttpException>()));
    expect(db.pendingRedemption, isNotNull);
    expect(db.find(1)['stock'], 62);
    expect(db.cart, {2: 1});
    expect(db.wallet, {'token': 'otro'});
    expect(api.points, 4);
    expect(
      () => db.configureRewards(false, 1000, 10, db.find(2)),
      throwsStateError,
    );
    final restored = Store(db.prefs, db.catalog, walletApi: api);
    api.lostResponse = false;
    expect(await restored.redeemReward(), 4);
    expect(api.duplicate, isTrue);
    expect(api.redeemed, hasLength(1));
    expect(restored.lots.last['qty'], 0);
    expect(restored.find(1)['stock'], 61);
    expect(restored.redemptions.single['cost'], 1400);
    expect(restored.audit.first['action'], 'Canje de puntos');
    expect(restored.shop['sales'], isEmpty);
    expect(restored.pendingRedemption, isNull);
    expect(
      jsonEncode(restored.state),
      isNot(matches('5512345678|private|anonymous|55 1234')),
    );
    await expectLater(restored.redeemReward(), throwsStateError);
  });

  test('Interrumpe canjes simultáneos, con saldo insuficiente o sin unidades vigentes', () async {
    final access = await db.rewardBalance(BenefitsApi.code);
    api.gate = Completer<void>();
    final a = db.redeemReward(access);
    await expectLater(db.redeemReward(access), throwsStateError);
    api.points = 9;
    api.gate!.complete();
    await expectLater(a, throwsStateError);
    expect(db.redemptions, isEmpty);
    expect(db.pendingRedemption, isNull);
    expect(db.find(1)['stock'], 62);
    db.assignLot(db.find(1), 'caducado', 62, afterDays(-1));
    await expectLater(db.redeemReward(access), throwsStateError);
    expect(api.redeemed, isEmpty);
  });

  test(
    'Wallet conserva la regla de puntos y la garantía al devolver parcialmente',
    () async {
      final p = db.find(2);
      db.configureWarranty(p, 30, 'Defectos de fabricación');
      db.add(p);
      db.add(p);
      db.chooseWallet({'token': 'anonymous'});
      final sale = db.sell('Efectivo', 5700);
      final item = rows(sale['lines']).single;
      expect(awardedPoints(sale, 0), 5);
      db.configureRewards(false, 500, 20, db.find(4));
      db.configureWarranty(p, 0, '');
      expect(item['warrantyDays'], 30);
      expect(item['warrantyTerms'], 'Defectos de fabricación');
      await db.syncWallet();
      final ticket = api.tickets.values.single;
      expect(ticket['rewardStep'], 1000);
      expect(ticket['lines'].single['activeQty'], 2);
      expect(ticket['lines'].single['cost'], isNull);
      db.refund(sale, {2: 1});
      db.state['branch'] = 1;
      await db.syncWallet();
      expect(api.tickets, hasLength(1));
      final revised = api.tickets.values.single;
      expect(revised['lines'].single['activeQty'], 1);
      expect(revised['lines'].single['warrantyDays'], 30);
      expect(awardedPoints(sale, revised['credited']), 2);
      db.state['branch'] = 0;
      db.refund(sale);
      await db.syncWallet();
      expect(api.tickets.values.single['lines'].single['activeQty'], 0);
      db.add(p);
      db.chooseWallet({'token': 'anonymous'});
      final newer = db.sell('Efectivo', 2850);
      expect(newer['rewardStep'], isNull);
      expect(rows(newer['lines']).single['warrantyDays'], isNull);
    },
  );

  test('La garantía cubre apartados y cambios y respeta la última fecha local, permisos y saldo', () async {
    final p = db.find(1);
    db.configureWarranty(p, 30, 'Cobertura inicial.');
    db.add(p);
    final order = db.reserve(700, today());
    db.configureWarranty(p, 15, 'Otras condiciones.');
    final sale = db.completeLayaway(order);
    expect(rows(sale['lines']).single['warrantyDays'], 30);
    db.exchange(sale, {1: 1}, {1: 1});
    final newer = db.history.first;
    expect(db.warrantyTicket(db.reference(newer)), newer);
    expect(db.warrantyTicket('#9002'), newer);
    final item = rows(newer['lines']).single;
    expect(item['warrantyDays'], 15);
    newer['at'] = afterDays(-16).millisecondsSinceEpoch;
    expect(db.warrantyStatus(newer, item), 'Vencida');
    expect(
      () => db.openClaim(newer, item, warrantyReasons.first),
      throwsStateError,
    );
    newer['at'] = afterDays(-15).millisecondsSinceEpoch;
    expect(db.warrantyStatus(newer, item), 'Vigente');
    // The last valid instant can be on the next calendar day on this phone.
    item['warrantyDate'] = '2027-01-03';
    item['warrantyUntil'] = DateTime.now().millisecondsSinceEpoch - 1;
    expect(warrantyDate(newer, item), '03/01/2027');
    expect(db.warrantyStatus(newer, item), 'Vencida');
    item['warrantyUntil'] = DateTime.now().millisecondsSinceEpoch + 60000;
    expect(db.warrantyStatus(newer, item), 'Vigente');
    item.remove('warrantyDate');
    item.remove('warrantyUntil');
    db.switchOperator(3);
    expect(() => db.configureWarranty(p, 10, 'Cubre'), throwsStateError);
    expect(() => db.configureRewards(true, 200, 20, p), throwsStateError);
    expect(db.warrantyTicket('#9002'), isNull);
    expect(
      () => db.openClaim(newer, item, warrantyReasons.first),
      throwsStateError,
    );
    db.switchOperator(1);
    db.openClaim(newer, item, warrantyReasons.first);
    expect(
      () => db.openClaim(newer, item, warrantyReasons.first),
      throwsStateError,
    );
    final claim = db.claims.single;
    db.switchOperator(3);
    expect(db.claims, isEmpty);
    expect(() => db.resolveClaim(claim, true), throwsStateError);
    db.switchOperator(2);
    db.resolveClaim(db.claims.single, true);
    expect(db.claims.single['status'], 'Resuelta');
    expect(db.credited(newer), 0);
    expect(p['stock'], 61);
    db.openClaim(newer, item, warrantyReasons.last);
    db.refund(newer);
    expect(db.claims.first['status'], 'Devuelto');
    expect(db.warrantyStatus(newer, item), 'Devuelto');
    expect(() => db.resolveClaim(db.claims.first, true), throwsStateError);
  });

  test('El pedido usa precio vigente y garantía sin tocar el ticket activo ni su Wallet', () async {
    db.add(db.find(1));
    db.chooseWallet({'token': 'otro'});
    final p = db.find(2);
    db.configureWarranty(p, 10, 'Revisión de empaque.');
    final item = db.quote(p, 1);
    db.createPromotion(p, 10, 1, today(), afterDays(1));
    expect(() => db.sellOrder([item]), throwsStateError);
    final current = db.quote(p, 1);
    expect(() => db.sellOrder([current, current]), throwsStateError);
    final ticket = db.sellOrder([current]);
    expect(ticket['total'], 2565);
    expect(ticket['method'], 'Efectivo');
    expect(ticket['wallet'], isNull);
    expect(ticket['rewardStep'], isNull);
    expect(db.wallet, {'token': 'otro'});
    expect(db.cart, {1: 1});
    expect(rows(ticket['lines']).single['warrantyDays'], 10);
    final pdf = await ticketPdf(
      ticket,
      db.shop['name'],
      false,
      reference: db.reference(ticket),
    );
    expect(ascii.decode(pdf.take(4).toList()), '%PDF');
  });

  Future<void> tap(WidgetTester t, String label) async {
    final button = find.text(label).last;
    await t.ensureVisible(button);
    await t.pumpAndSettle();
    await t.tap(button);
    await t.pumpAndSettle();
  }

  void size(WidgetTester t) {
    t.view.physicalSize = const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
  }

  testWidgets('Canje por teléfono con confirmación en pantalla compacta', (
    t,
  ) async {
    size(t);
    await t.pumpWidget(MaterialApp(home: RewardPage(db, save: () {})));
    await tap(t, 'Consultar por celular');
    await t.enterText(find.byType(TextFormField), '5512345678');
    await tap(t, 'Ver saldo');
    expect(find.text('14 puntos'), findsOneWidget);
    await tap(t, 'Canjear 10 puntos');
    await tap(t, 'Cancelar');
    expect(db.redemptions, isEmpty);
    await tap(t, 'Canjear 10 puntos');
    await tap(t, 'Confirmar canje');
    expect(db.redemptions, hasLength(1));
    expect(find.textContaining('4 puntos'), findsOneWidget);
  });

  testWidgets('Escaneo del QR personal y del ticket, solicitud y resolución', (
    t,
  ) async {
    size(t);
    final camera = TestCamera();
    final previous = MobileScannerPlatform.instance;
    MobileScannerPlatform.instance = camera;
    addTearDown(() async {
      MobileScannerPlatform.instance = previous;
      await camera.frames.close();
    });
    await t.pumpWidget(MaterialApp(home: RewardPage(db, save: () {})));
    await tap(t, 'Escanear Wallet');
    camera.scan(BenefitsApi.code, qr: true);
    await t.pumpAndSettle();
    expect(find.text('14 puntos'), findsOneWidget);
    db.configureWarranty(db.find(2), 90, 'Reparación incluida');
    db.add(db.find(2));
    final ticket = db.sell('Efectivo', 2850);
    await t.pumpWidget(MaterialApp(home: WarrantyPage(db, save: () {})));
    await t.pumpAndSettle();
    await tap(t, 'Escanear ticket');
    camera.scan(db.reference(ticket), qr: true);
    await t.pumpAndSettle();
    expect(find.text('Reparación incluida'), findsOneWidget);
    await tap(t, 'Solicitar garantía');
    await tap(t, warrantyReasons.first);
    await tap(t, 'Registrar solicitud');
    await tap(t, 'Atender solicitud');
    await tap(t, 'Marcar resuelta');
    expect(db.claims.single['status'], 'Resuelta');
  });

  testWidgets('Alta de cobertura desde el producto e historial sin registro', (
    t,
  ) async {
    t.view.physicalSize = const Size(375, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await tap(t, 'Inventario');
    await tap(t, 'Leche entera 1 L');
    await tap(t, 'Garantía digital');
    await tap(t, 'Guardar producto');
    expect(db.find(2)['warrantyDays'], 30);
    db.add(db.find(2));
    db.sell('Efectivo', 2850);
    await tap(t, 'Historial');
    await tap(t, '#9001 · Efectivo');
    await tap(t, 'Ver garantías');
    expect(find.text('Solicitar garantía'), findsOneWidget);
  });
}
