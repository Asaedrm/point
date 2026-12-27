import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/main.dart';
import 'package:point/payments.dart';
import 'package:point/point_sheet.dart';
import 'package:point/sheets.dart';
import 'package:point/store.dart';
import 'package:point/ticket.dart';
import 'package:point/till.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show MockWallet, TestCamera;
import 'pos_test.dart' show Server, profile;

class _Terminal extends Server {
  static const order = 'ORD123456789ABCD';
  final requests = <RecordMap>[];
  String state = 'pending';
  String reference = order;
  RecordMap pending = {};
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'terminal/pending') return pending;
    if (path != 'terminal') return super.request(path, data);
    requests.add(data!);
    if (state == 'offline') throw const PosFailure(503);
    return {'state': state, 'order': reference};
  }
}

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

  Future<_Terminal> startTerminal(WidgetTester t, {int? recoveredQty}) async {
    final api = _Terminal();
    db = await PosSync.open(db.prefs, api, {...profile(), 'card': 'sandbox'});
    db.toggleTill(0);
    db.editProduct(null, {
      'name': 'Pan',
      'category': 'Básicos',
      'price': 1000,
      'stock': 5,
      'cost': 300,
      'min': 1,
      'code': '8000',
    });
    db.add(db.products.single);
    if (recoveredQty != null) {
      api.pending = {
        'order': _Terminal.order,
        'state': 'approved',
        'amount': 1000 * recoveredQty,
        'lines': [
          <String, dynamic>{
            'id': db.products.single['id'],
            'price': 1000,
            'qty': recoveredQty,
          },
        ],
        'attempt': 'a' * 32,
        'created': 1800000000000,
      };
    }
    t.view.physicalSize = const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => showPointSheet<RecordMap>(
                context,
                builder: (_) => Payment(Till(db, null)),
              ),
              child: const Text('Cobrar'),
            ),
          ),
        ),
      ),
    );
    await tap(t, 'Cobrar');
    if (recoveredQty != null) return api;
    await tap(t, 'Tarjeta');
    await t.tap(find.text('Enviar a terminal'));
    await t.pump();
    return api;
  }

  void expectSingleOrder(_Terminal api) {
    final first = api.requests.first;
    expect(first, isNot(contains('order')));
    expect(first['attempt'], matches(RegExp(r'^[a-f0-9]{32}$')));
    for (final poll in api.requests.skip(1)) {
      expect(poll, {...first, 'order': _Terminal.order});
    }
    final sales = api.writes.where((w) => w['path'] == 'sales');
    expect(sales.single['data']['paymentRef'], 'MP-${_Terminal.order}');
    expect(db.history.single['paymentRef'], 'MP-${_Terminal.order}');
    expect(db.cart, isEmpty);
  }

  testWidgets('Retoma la orden aprobada sin iniciar otro cobro', (t) async {
    final api = await startTerminal(t, recoveredQty: 1);
    expect(find.textContaining('El cobro fue aprobado'), findsOneWidget);
    expect(api.requests, isEmpty);
    api.state = 'approved';
    await tap(t, 'Consultar estado');
    expect(api.requests.single['attempt'], 'a' * 32);
    expect(api.requests.single['order'], _Terminal.order);
    expect(db.history.single['paymentRef'], 'MP-${_Terminal.order}');
  });

  testWidgets('Un pendiente con otro carrito bloquea el cobro', (t) async {
    final api = await startTerminal(t, recoveredQty: 2);
    expect(find.textContaining('Vuelve a armar'), findsOneWidget);
    expect(find.textContaining('2 × Pan'), findsOneWidget);
    expect(find.text('Enviar a terminal'), findsNothing);
    expect(find.text('Confirmar cobro'), findsNothing);
    expect(api.requests, isEmpty);
  });

  testWidgets('Mercado Pago acredita después de 48 s sin crear otra orden', (
    t,
  ) async {
    final api = await startTerminal(t);
    expect(find.text('Orden ${_Terminal.order}'), findsOneWidget);
    expect(find.textContaining('más de un minuto'), findsOneWidget);
    expect(find.text('Efectivo'), findsNothing);
    await t.tap(find.text('Consultando estado…'));
    await t.pump(const Duration(milliseconds: 1599));
    expect(api.requests, hasLength(1));
    await t.pump(const Duration(milliseconds: 1));
    expect(api.requests, hasLength(2));
    await t.pump(const Duration(milliseconds: 46780));
    expect(api.requests, hasLength(31));
    expect(db.history, isEmpty);
    expect(db.cart, isNotEmpty);
    api.state = 'approved';
    await t.pump(const Duration(milliseconds: 1220));
    await t.pumpAndSettle();
    expect(api.requests, hasLength(32));
    await db.pos!.stop();
    expectSingleOrder(api);
  });

  testWidgets('Tras 50 consultas se conserva la orden incluso sin conexión', (
    t,
  ) async {
    final api = await startTerminal(t);
    await t.pump(const Duration(milliseconds: 78400));
    await t.pumpAndSettle();
    expect(api.requests, hasLength(50));
    expect(find.textContaining('Orden pendiente'), findsOneWidget);
    expect(find.text('Enviar a terminal'), findsNothing);
    expect(db.history, isEmpty);
    api.state = 'offline';
    await tap(t, 'Consultar estado');
    expect(find.textContaining('Revisa la conexión'), findsOneWidget);
    api.state = 'approved';
    api.reference = 'ORD123456789ABCE';
    await tap(t, 'Consultar estado');
    expect(find.textContaining('La referencia no coincide'), findsOneWidget);
    expect(db.history, isEmpty);
    api.reference = _Terminal.order;
    await tap(t, 'Consultar estado');
    await db.pos!.stop();
    expectSingleOrder(api);
  });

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
