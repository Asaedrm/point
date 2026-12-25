import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/main.dart';
import 'package:point/payments.dart';
import 'package:point/store.dart';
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

  test('El cambio sale solo del efectivo, nunca de una tarjeta o SPEI', () {
    final draft = PaymentDraft(2850, 'Mixto', {
      'Efectivo': '25',
      'Tarjeta': '10,10',
    });
    expect(draft.issue, isNull);
    expect(draft.change, 660);
    expect(draft.applied, {'Efectivo': 1840, 'Tarjeta': 1010});
    for (final invalid in [
      {'Tarjeta': '20', 'Transferencia': '10'},
      {'Efectivo': '1', 'Tarjeta': '28.50'},
      {'Efectivo': '10', 'Tarjeta': '1.009'},
      {'Efectivo': '10', 'NFC': 'Infinity'},
      {'Efectivo': '10', 'NFC': '-5'},
      {'Tarjeta': '28.50'},
      {'Tarjeta': '1', 'NFC': '2'},
    ]) {
      expect(PaymentDraft(2850, 'Mixto', invalid).issue, isNotNull);
    }
    db.add(db.find(2));
    for (final wrong in [
      {'Efectivo': 2849, 'Tarjeta': 2},
      {'Efectivo': 2849, 'NFC': 0},
      {'Efectivo': 2900, 'Tarjeta': -50},
      {'Efectivo': 1000, 'Otro': 1850},
    ]) {
      expect(() => db.sell('Mixto', 2850, payments: wrong), throwsStateError);
    }
    expect(db.cart, {2: 1});
    expect(db.find(2)['stock'], 4);
    expect(db.shop['sales'], isEmpty);
  });

  test(
    'Los reembolsos y cambios reutilizan los saldos exactos por método',
    () async {
      for (final id in [1, 1, 2]) {
        db.add(db.find(id));
      }
      db.chooseWallet({'token': 'delivery'});
      final sale = db.sell(
        'Mixto',
        7050,
        payments: {
          'Efectivo': 1000,
          'Tarjeta': 1500,
          'Transferencia': 350,
          'NFC': 4000,
        },
      );
      final pdf = await ticketPdf(
        sale,
        db.shop['name'],
        false,
        reference: db.reference(sale),
      );
      expect(ascii.decode(pdf.take(5).toList()), '%PDF-');
      db.find(1)['cost'] = 7777;
      final cheaper = db.exchange(sale, {1: 1}, {3: 1});
      expect(cheaper['settlement'], {'Efectivo': 200});
      expect(paymentsOf(cheaper), {'Efectivo': 1000, 'Tarjeta': 1000});
      expect(paymentsOf(db.history.first), {'Efectivo': 800, 'Tarjeta': 1000});
      expect(rows(db.netSale(sale)['lines']).first['cost'], 1400);
      final dearer = db.exchange(sale, {1: 1}, {2: 1});
      expect(dearer['settlement'], {'Efectivo': 850});
      expect(paymentsOf(db.history.first), {
        'Efectivo': 850,
        'Tarjeta': 500,
        'Transferencia': 350,
        'NFC': 1150,
      });
      await db.save();
      final copy = Store(db.prefs, db.catalog);
      final original = copy.lookupReceipt(db.reference(sale))!;
      expect(copy.netPayments(original), {'NFC': 2850});
      expect(paymentsOf(copy.refund(original)), {'NFC': 2850});
      expect(copy.netPayments(original), isEmpty);
      expect(() => copy.refund(original), throwsStateError);
      expect(
        paymentsOf(copy.history.last).values.single,
        copy.history.last['total'],
      );
    },
  );

  test('El costo de tickets antiguos se congela al actualizar', () async {
    db.add(db.find(1));
    final sale = db.sell('Efectivo', 2000);
    rows(sale['lines']).first.remove('cost');
    sale.remove('payments');
    db.find(1)['cost'] = 1425;
    await db.save();
    final copy = Store(db.prefs, db.catalog);
    copy.find(1)['cost'] = 1600;
    expect(rows(copy.history.first['lines']).first['cost'], 1425);
    expect(copy.netPayments(copy.history.first), {'Efectivo': 2000});
  });

  test(
    'Las pausas son locales a la sucursal y comprueban stock y precio',
    () async {
      db.add(db.find(1));
      db.add(db.find(2));
      db.chooseWallet({'token': 'solo-esta-venta', 'phone': 'privado'});
      db.pauseSale();
      expect(db.find(1)['stock'], 62);
      expect(db.wallet, isNull);
      expect(db.cart, isEmpty);
      await db.save();
      final copy = Store(db.prefs, db.catalog);
      final draft = copy.paused.single;
      expect(jsonEncode(draft), isNot(contains('privado')));
      copy.state['branch'] = 1;
      expect(copy.paused, isEmpty);
      expect(() => copy.resumeSale(draft), throwsStateError);
      copy.state['branch'] = 0;
      copy.state['box'] = 1;
      copy.add(copy.find(3));
      expect(() => copy.resumeSale(draft), throwsStateError);
      expect(copy.cart, {3: 1});
      copy.cart.clear();
      copy.find(1)['price'] = 2125;
      copy.find(2)['stock'] = 0;
      expect(() => copy.resumeSale(draft), throwsStateError);
      expect(copy.paused.single, draft);
      expect(copy.cart, isEmpty);
      copy.resumeSale(draft, acceptChanges: true);
      expect(copy.wallet, {'token': 'solo-esta-venta'});
      expect(copy.cart, {1: 1});
      expect(total(copy.lines), 2125);
      expect(copy.paused, isEmpty);
    },
  );

  Future<void> open(WidgetTester t, {double width = 375}) async {
    final camera = TestCamera();
    final previous = MobileScannerPlatform.instance;
    MobileScannerPlatform.instance = camera;
    t.view.physicalSize = Size(width, width < 360 ? 568 : 812);
    t.view.devicePixelRatio = 1;
    addTearDown(() async {
      t.view.resetPhysicalSize();
      t.view.resetDevicePixelRatio();
      MobileScannerPlatform.instance = previous;
      await camera.frames.close();
    });
    db.add(db.find(2));
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await t.tap(find.text('Vender'));
    await t.pumpAndSettle();
  }

  Future<void> tap(WidgetTester t, String label) async {
    final button = find.text(label).last;
    await t.ensureVisible(button);
    await t.pumpAndSettle();
    await t.tap(button);
    await t.pumpAndSettle();
  }

  testWidgets('Venta pausada desde el mostrador y recuperación con revisión', (
    t,
  ) async {
    await open(t);
    await tap(t, 'Pausar');
    expect(db.cart, isEmpty);
    db.find(2)['price'] = 3150;
    await tap(t, 'Retomar · 1');
    await tap(t, 'Revisar');
    expect(find.textContaining('31.50'), findsWidgets);
    await tap(t, 'Cancelar');
    expect(db.paused, hasLength(1));
    await tap(t, 'Revisar');
    await tap(t, 'Aplicar y retomar');
    await tap(t, 'Cobrar');
    await tap(t, 'Confirmar cobro');
    expect(db.history.first['method'], 'Efectivo');
    expect(db.history.first['total'], 3150);
    expect(db.paused, isEmpty);
  });

  testWidgets('Terminal, NFC y SPEI conservan el carrito hasta la aprobación', (
    t,
  ) async {
    await open(t, width: 320);
    await tap(t, 'Cobrar');
    await tap(t, 'Tarjeta');
    await tap(t, 'Enviar a terminal');
    await tap(t, 'Simular rechazo');
    expect(find.text('Pago rechazado'), findsOneWidget);
    await tap(t, 'Reintentar');
    await tap(t, 'Cancelar cobro');
    await tap(t, 'NFC');
    await tap(t, 'Cobrar con NFC');
    expect(find.text('Esperando la tarjeta'), findsOneWidget);
    await tap(t, 'Cancelar cobro');
    await tap(t, 'SPEI');
    await tap(t, 'Verificar transferencia');
    await tap(t, 'Sin depósito');
    expect(db.cart, {2: 1});
    expect(db.shop['sales'], isEmpty);
    await tap(t, 'Reintentar');
    await tap(t, 'Simular depósito');
    expect(db.cart, isEmpty);
    expect(db.history.first['method'], 'Transferencia');
    expect(db.find(2)['stock'], 3);
  });

  testWidgets('Combinar conserva el efectivo ingresado y ofrece el resto', (
    t,
  ) async {
    await open(t, width: 320);
    await tap(t, 'Cobrar');
    t.view.viewInsets = const FakeViewPadding(bottom: 248);
    addTearDown(t.view.resetViewInsets);
    await t.enterText(find.byKey(const ValueKey('Efectivo-Efectivo')), '10');
    await t.pumpAndSettle();
    await tap(t, 'Combinar');
    t.view.resetViewInsets();
    await t.pumpAndSettle();
    expect(find.text(r'Faltan $18.50'), findsOneWidget);
    await tap(t, 'Resto');
    await tap(t, 'Confirmar cobro');
    await tap(t, 'Simular aprobación');
    expect(db.history.first['payments'], {'Efectivo': 1000, 'NFC': 1850});
  });

  testWidgets(
    'Mixto retiene el stock hasta confirmar el último pago y permite reintentar',
    (t) async {
      await open(t);
      await tap(t, 'Cobrar');
      await tap(t, 'Mixto');
      Future<void> input(String method, String value) async {
        final field = find.byKey(ValueKey('Mixto-$method'));
        await t.ensureVisible(field);
        await t.enterText(field, value);
        await t.pumpAndSettle();
      }

      await input('Efectivo', '10');
      await input('Tarjeta', '5');
      await input('NFC', '10');
      await tap(t, 'Resto');
      await tap(t, 'Confirmar cobro');
      await tap(t, 'Simular aprobación');
      await tap(t, 'Sin depósito');
      expect(db.shop['sales'], isEmpty);
      await tap(t, 'Reintentar');
      await tap(t, 'Simular depósito');
      expect(db.find(2)['stock'], 4);
      await tap(t, 'Simular aprobación');
      expect(db.find(2)['stock'], 3);
      expect(db.shop['sales'], hasLength(1));
      expect(db.history.first['payments'], {
        'Efectivo': 1000,
        'Tarjeta': 500,
        'Transferencia': 350,
        'NFC': 1000,
      });
    },
  );
}
