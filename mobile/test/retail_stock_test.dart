import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart' hide fail;
import 'package:material_ui/material_ui.dart';
import 'package:point/business_views.dart';
import 'package:point/point_sheet.dart';
import 'package:point/presentation_views.dart';
import 'package:point/sales.dart';
import 'package:point/scale.dart';
import 'package:point/scale_reader.dart';
import 'package:point/sheets.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:point/till.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

const pack = <String, dynamic>{
  'code': 'SIX-001',
  'name': 'Paquete de seis',
  'size': 6,
  'price': 5003,
};
const soda = <String, dynamic>{
  'id': 1,
  'version': 2,
  'code': '101',
  'name': 'Refresco',
  'price': 1100,
  'cost': 650,
  'stock': 24,
  'category': 'Bebidas',
  'image': '',
  'min': 6,
  'retail': <String, dynamic>{
    'packs': [pack],
    'minMargin': 10,
    'wholesaleQty': 8,
    'wholesalePrice': 950,
    'deposit': 300,
    'plu': '',
  },
};
const food = <String, dynamic>{
  'id': 2,
  'version': 2,
  'code': '102',
  'name': 'Queso fresco',
  'unit': 'kg',
  'price': 7990,
  'cost': 5050,
  'stock': 10000,
  'category': 'Lácteos',
  'image': '',
  'min': 500,
  'retail': <String, dynamic>{'packs': [], 'plu': '01234'},
};
const day = '2026-12-30';
const order = <String, dynamic>{
  'id': 54,
  'supplier': 'Abarrotes El Sol',
  'supplierId': 9,
  'at': 1798652400000,
  'version': 1,
  'legacy': false,
  'status': 'Pendiente',
  'total': 6500,
  'received': 0,
  'paid': 0,
  'balance': 0,
  'lines': [
    <String, dynamic>{
      ...soda,
      'qty': 10,
      'pending': 10,
      'received': 0,
      'cancelled': 0,
    },
  ],
};
final event = <String, dynamic>{
  'id': 3,
  'action': 'receive',
  'at': 1798652400000,
  'paid': 0,
  'balance': 5680,
  'due': '2027-01-06',
  'amount': 5680,
  'invoice': 'F-123',
  'actor': 'Alba',
  'lines': [
    <String, dynamic>{...soda, 'qty': 8, 'cost': 710, 'marginDown': true},
  ],
};
final suggestion = <String, dynamic>{
  ...soda,
  'qty': 12,
  'stock': 0,
  'suggested': 18,
  'total': 7800,
  'margin': 41,
  'pending': 0,
  'daysOut': 2,
  'coverage': 0,
  'supplierId': 9,
  'supplier': 'Abarrotes El Sol',
};
const supplier = <String, dynamic>{
  'id': 9,
  'name': 'Abarrotes El Sol',
  'phone': '',
};
const ticket = 'PT10123456789ABCDEF0123456789ABCDEF';
const container = <String, dynamic>{
  'ref': ticket,
  'id': 1,
  'ticket': 3,
  'qty': 3,
  'returned': 1,
  'pending': 1,
  'paid': 1,
  'deposit': 300,
  'at': 1798652400000,
  'version': 1,
  'name': 'Refresco',
};

class _Shop extends Server {
  _Shop() {
    availableProducts = [soda, food];
  }
  bool lose = false;
  int attempts = 0;
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path.startsWith('snapshot')) {
      final s = await super.request(path, data);
      s['branch']['retail'] = true;
      s['branch']['shared'] = false;
      s['branch']['operations']['suppliers'] = [supplier];
      return s;
    }
    if (path.endsWith('-list') && data?['attempt'] != null) {
      attempts++;
      final result = posted[data!['attempt']];
      return {'found': result != null, 'result': ?result};
    }
    if (path == 'retail-list') {
      return {
        'liability': 300,
        'pending': 1,
        'containers': [container],
      };
    }
    if (path == 'supply-list') {
      if (data?['budget'] != null) {
        return {
          'today': day,
          'budget': 10000,
          'spent': 7800,
          'remaining': 2200,
          'groups': [
            <String, dynamic>{
              'supplierId': 9,
              'supplier': 'Abarrotes El Sol',
              'total': 7800,
              'lines': [suggestion],
            },
          ],
          'items': [suggestion],
        };
      }
      if (data?['id'] != null) {
        return {'today': day, 'order': order, 'events': [], 'debts': []};
      }
      return {
        'today': day,
        'orders': [order],
        'suppliers': [supplier],
        'payable': 5680,
        'overdue': 0,
        'actions': [
          <String, dynamic>{
            'kind': 'cut',
            'id': 1,
            'name': 'Caja A',
            'amount': -2000,
            'date': day,
          },
          <String, dynamic>{
            'kind': 'pay',
            'id': 54,
            'name': 'Abarrotes El Sol',
            'amount': 5680,
            'date': day,
          },
          <String, dynamic>{
            'kind': 'expiry',
            'id': 12,
            'name': 'Queso fresco',
            'code': 'Q-001',
            'date': day,
          },
          <String, dynamic>{
            'kind': 'stock',
            'id': 1,
            'name': 'Refresco',
            'qty': 0,
            'min': 6,
            'date': day,
          },
        ],
      };
    }
    if (!['supply', 'retail', 'sales'].contains(path)) {
      return super.request(path, data);
    }
    final v = data!;
    writes.add({'path': path, 'data': v});
    final result = posted.putIfAbsent(v['requestId'], () {
      if (path == 'sales') {
        final incoming = rows(v['containers'] ?? []);
        return {
          ...v,
          'id': 3,
          'method': 'Efectivo',
          'at': 1798652400000,
          'total': v['payments']['Efectivo'],
          'depositTotal': containerTotal(incoming),
        };
      }
      if (path == 'retail') {
        return {
          'action': v['action'],
          'id': 2,
          'name': 'Refresco',
          'ticket': 3,
          'ref': v['ref'],
          'paid': v['paid'],
          'pending': v['pending'],
          'refund': 300,
          'at': 1798652400000,
          'box': 'Caja A',
        };
      }
      return {'action': v['action'], 'id': 54, 'order': order, 'event': event};
    });
    if (lose) {
      lose = false;
      throw const PosFailure(503);
    }
    return result;
  }
}

String ean(String body) {
  var sum = 0;
  for (int i = 0; i < body.length; i++) {
    sum += int.parse(body[i]) * (i.isEven ? 1 : 3);
  }
  return '$body${(10 - sum % 10) % 10}';
}

void main() {
  late SharedPreferences prefs;
  late Store db;
  late _Shop api;
  late PosSync pos;
  Future<void> init() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    api = _Shop();
    db = await PosSync.open(prefs, api, profile());
    pos = db.pos!;
  }

  test('El PLU, prefijo y dígito de control evitan tomar etiquetas ajenas', () {
    final grams = ean('200123400375');
    expect(scaleLabel([food], grams)!.value, 375);
    final money = scaleLabel([food], ean('210123402000'))!;
    expect(money.byAmount, true);
    expect(money.value, 2000);
    expect(scaleLabel([soda], grams), isNull);
    expect(
      () => scaleLabel([
        food,
      ], '${grams.substring(0, 12)}${(int.parse(grams[12]) + 1) % 10}'),
      throwsStateError,
    );
    expect(() => scaleLabel([food], ean('200123400000')), throwsStateError);
    expect(() => scaleLabel([food, food], grams), throwsStateError);
  });
  test('Importe solicitado a precio vigente y devoluciones por diferencia al centavo', () {
    final n = measuredForAmount(2000, 10000, (_) => 7990);
    expect(n, 250);
    expect(lineAmount(food, n!, 7990), 1998);
    expect(refundAmount(food, 250, 100) + refundAmount(food, 150, 150), 1998);
    expect(
      measuredForAmount(
        6000,
        10000,
        (q) => q >= 1000 ? 6000 : 9999,
        breaks: [1000],
      ),
      1000,
    );
    expect(measuredForAmount(2000, 20, (_) => 7990), isNull);
    expect(measuredForAmount(1, 999999, (_) => 99999999), isNull);
  });
  test(
    'Peso bruto contra tara, lectura neta y rechazo de tramas inestables',
    () {
      expect(netGrams(parseScaleFrame('ST,GS, +0.375kg'), 25), 350);
      expect(netGrams(parseScaleFrame('ST,GS,375g'), 25), 350);
      expect(netGrams(parseScaleFrame('ST,NT,0,375kg'), 0), 375);
      expect(
        () => netGrams(parseScaleFrame('ST,NT,0.375kg'), 25),
        throwsStateError,
      );
      for (final raw in [
        'US,GS,0.375kg',
        'OL,GS,1003kg',
        '0.375kg',
        'ST,GS,-4g',
        'ST,GS,0kg',
        'ST,GS,1.0005kg',
      ]) {
        expect(() => parseScaleFrame(raw), throwsFormatException);
      }
    },
  );
  test(
    '24 piezas menos un paquete y dos sueltas. Prorrateo sin perder centavos',
    () async {
      await init();
      final p = db.find(1);
      expect(db.findPack('six-001'), isNull);
      db.addPack(p, db.findPack('SIX-001')!.pack);
      db.add(p);
      db.add(p);
      final line = db.lines.single;
      expect(24 - line['qty'], 16);
      expect(line['total'], 6903);
      expect(line['price'], 950);
      expect(refundAmount(line, 8, 2), 1900);
      expect(
        [for (var i = 8; i > 0; i--) refundAmount(line, i, 1)]
            .reduce((a, b) => a + b),
        6903,
      );
      expect(() => db.setDiscount(1, 5), throwsStateError);
      expect(() => db.pauseSale(), throwsStateError);
      expect(() => db.sell('Efectivo', 7000), throwsStateError);
      expect(marginOK(1000, 850, 15), true);
      expect(marginOK(1000, 851, 15), false);
      db.trimPacks(1, 5);
      expect(db.packs, isEmpty);
    },
  );
  test('El cobro con depósitos recupera el folio sin repetir dinero ni mezclar ingresos', () async {
    await init();
    db.add(db.find(1));
    api.lose = true;
    await expectLater(
      pos.retailCash(
        1500,
        containers: [
          {'id': 1, 'deposit': 300, 'paid': 1, 'returned': 0},
        ],
      ),
      throwsA(isA<PosFailure>()),
    );
    final reopened = (await PosSync.open(prefs, api, profile())).pos!;
    final result = await reopened.recoverCounter();
    expect(result['received'], 1200);
    expect(result['total'], 1100);
    expect(result['depositTotal'], 300);
    expect(api.attempts, 1);
    expect(api.writes, hasLength(1));
  });
  test('Recupera el comprobante de envases tras un corte sin devolver efectivo dos veces', () async {
    await init();
    api.lose = true;
    await expectLater(
      pos.stockChange('retail', {
        'action': 'return',
        'id': 1,
        'ref': ticket,
        'version': 1,
        'paid': 1,
        'pending': 0,
      }),
      throwsA(isA<PosFailure>()),
    );
    final reopened = (await PosSync.open(prefs, api, profile())).pos!;
    final reply = await reopened.recoverContinuity();
    expect(reply['ticket'], 3);
    expect(reply['refund'], 300);
    expect(reply['ref'], ticket);
    expect(reopened.continuityDraft, isNull);
    expect(api.writes, hasLength(1));
    expect(api.attempts, 1);
  });
  test(
    'Los permisos y la recuperación de compras son independientes del carrito',
    () async {
      await init();
      final cashier = (await PosSync.open(prefs, api, profile('cashier'))).pos!;
      await expectLater(cashier.stockList('supply'), throwsStateError);
      await expectLater(
        cashier.stockChange('retail', {'action': 'configure'}),
        throwsStateError,
      );
      api.lose = true;
      await expectLater(
        pos.stockChange('supply', {
          'action': 'create',
          'supplierId': 9,
          'lines': [
            {'id': 1, 'qty': 10, 'cost': 650},
          ],
        }),
        throwsA(isA<PosFailure>()),
      );
      final reopened = (await PosSync.open(prefs, api, profile())).pos!;
      final reply = await reopened.recoverContinuity();
      expect(reply['order']['id'], 54);
      expect(api.writes, hasLength(1));
    },
  );

  const screenshots = bool.fromEnvironment('POINT_CAPTURE_RETAIL');
  final boundary = GlobalKey();
  Future<void> capture(WidgetTester t, String name) async {
    if (!screenshots) return;
    await t.runAsync(() async {
      final layer =
          boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final image = await layer.toImage(pixelRatio: 2);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      final out = File('build/marketing/$name.png');
      out.parent.createSync(recursive: true);
      out.writeAsBytesSync(bytes!.buffer.asUint8List());
      image.dispose();
    });
  }

  Future<void> open(WidgetTester t, Widget home) async {
    if (screenshots) {
      await t.runAsync(() async {
        final sdk = Platform.environment['FLUTTER_ROOT'] ?? '../.tools/flutter';
        for (final row in {
          'Roboto': [
            'Roboto-Regular.ttf',
            'Roboto-Medium.ttf',
            'Roboto-Bold.ttf',
          ],
          'MaterialIcons': ['MaterialIcons-Regular.otf'],
        }.entries) {
          final loader = FontLoader(row.key);
          for (final font in row.value) {
            final data = File('$sdk/bin/cache/artifacts/material_fonts/$font')
                .readAsBytesSync();
            loader.addFont(Future.value(ByteData.sublistView(data)));
          }
          await loader.load();
        }
      });
    }
    t.view.physicalSize = screenshots
        ? const Size(390, 844)
        : const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(() {
      t.view.resetPhysicalSize();
      t.view.resetDevicePixelRatio();
    });
    await t.pumpWidget(
      RepaintBoundary(
        key: boundary,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: pointTheme(Brightness.light),
          home: home,
        ),
      ),
    );
    await t.pumpAndSettle();
  }

  Future<void> tap(WidgetTester t, String label) async {
    final target = find.text(label).last;
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
  }

  Future<void> checkout(WidgetTester t) async {
    await init();
    await db.setQuickDesk(true);
    await open(
      t,
      Scaffold(
        body: Builder(
          builder: (ctx) => SaleDesk(
            Till(db, null),
            link: () {},
            checkout: (till) =>
                showPointSheet<RecordMap>(ctx, builder: (_) => Payment(till)),
            save: () {},
            selectBox: () {},
            onReturn: (_) {},
          ),
        ),
      ),
    );
  }

  Future<void> scan(WidgetTester t, String code) async {
    await t.enterText(find.byType(TextField).first, code);
    await t.testTextInput.receiveAction(TextInputAction.search);
    await t.pumpAndSettle();
  }

  testWidgets('Lector de paquete y envases en caja estrecha', (t) async {
    await checkout(t);
    await scan(t, 'SIX-001');
    await scan(t, '101');
    await scan(t, '101');
    expect(db.cart[1], 8);
    await t.tap(find.byTooltip('Revisar ticket'));
    await t.pumpAndSettle();
    expect(find.textContaining('Paquete de seis'), findsWidgets);
    await capture(t, 'paquetes-mayoreo');
    await tap(t, 'Listo');
    await tap(t, 'Cobrar');
    await tap(t, 'Deja depósito');
    await capture(t, 'envases');
    await tap(t, 'Continuar al cobro');
    expect(find.text('Vender fiado'), findsNothing);
    expect(find.text(money(9303)), findsWidgets);
    await tap(t, 'Confirmar cobro');
    expect(find.text('Venta confirmada'), findsOneWidget);
    await tap(t, 'Listo');
    expect(api.writes.single['data']['received'], 6903);
    expect(api.writes.single['data']['containers'][0]['paid'], 8);
    expect(t.takeException(), isNull);
  });
  testWidgets(
    'Lector reconoce UPC emitido como EAN-13 y conserva el código del paquete',
    (t) async {
      await checkout(t);
      db.find(1)['retail'] = <String, dynamic>{
        'packs': [
          {...pack, 'code': '123456789019'},
          {...pack, 'code': 'CAJA'},
          {...pack, 'code': 'caja', 'size': 4},
        ],
      };
      await scan(t, '0123456789019');
      expect(db.packs[1]!['code'], '123456789019');
      expect(db.cart[1], 6);
      expect(db.findPack('CAJA')!.pack['size'], 6);
      expect(db.findPack('caja')!.pack['size'], 4);
      expect(db.findPack('Caja'), isNull);
    },
  );
  testWidgets('Envases con folio y comprobante independiente de la venta', (
    t,
  ) async {
    await init();
    await open(t, ReturnContainers(db, ref: ticket));
    await tap(t, 'Recibir envases');
    await tap(t, 'Confirmar recepción');
    expect(find.text('Envases recibidos'), findsOneWidget);
    await tap(t, 'Listo');
    expect(api.writes.single['data']['paid'], 1);
    expect(t.takeException(), isNull);
  });
  testWidgets(
    'Etiqueta de peso y venta por importe revisada antes de agregar',
    (t) async {
      await checkout(t);
      await scan(t, ean('210123402000'));
      expect(db.cart, isEmpty);
      expect(find.textContaining('La etiqueta no coincide'), findsWidgets);
      await scan(t, ean('200123400375'));
      expect(find.textContaining('Etiqueta ·'), findsWidgets);
      await tap(t, 'Por importe');
      await t.enterText(find.byType(TextFormField).last, '20');
      await t.pumpAndSettle();
      expect(find.textContaining('Redondeo al gramo'), findsOneWidget);
      await capture(t, 'venta-por-importe');
      await tap(t, 'Agregar al ticket');
      expect(db.cart[2], 250);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'Conectar báscula, descontar tara y caducar por pérdida de señal',
    (t) async {
      await open(
        t,
        Scaffold(
          body: ScaleReader(
            food,
            maximum: 10000,
            amount: (q) => lineAmount(food, q, 7990),
          ),
        ),
      );
      Future<void> frame(String text) async {
        for (final char in text.split('')) {
          await t.sendKeyEvent(LogicalKeyboardKey.keyA, character: char);
        }
        await t.sendKeyEvent(LogicalKeyboardKey.enter);
        await t.pumpAndSettle();
      }

      await tap(t, 'Conectar báscula');
      await frame('ST,GS,25g');
      await tap(t, 'Usar como tara');
      await frame('ST,GS,0.375kg');
      expect(find.textContaining('Neto · 350 g'), findsOneWidget);
      await capture(t, 'bascula');
      await t.pump(const Duration(seconds: 11));
      await t.pumpAndSettle();
      expect(find.textContaining('Sin señal'), findsOneWidget);
      expect(find.textContaining('Neto · 350 g'), findsNothing);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets('Recibir 8 de 10 avisa del margen y deja pago pendiente', (
    t,
  ) async {
    await init();
    await open(t, SupplyDesk(db, () {}, id: 54));
    await tap(t, 'Recibir mercancía');
    await tap(t, 'Refresco');
    await t.enterText(find.byType(TextFormField).first, '8');
    await t.enterText(find.byType(TextFormField).last, '7.10');
    await t.pumpAndSettle();
    expect(find.textContaining('Quedan 2 uds.'), findsWidgets);
    expect(find.textContaining('afecta tu margen'), findsWidgets);
    await capture(t, 'recepcion-parcial');
    await tap(t, 'Agregar a la recepción');
    await tap(t, 'Revisar recepción · ${money(5680)}');
    await t.enterText(find.byType(TextFormField).first, 'F-123');
    await tap(t, 'Confirmar recepción');
    expect(find.text('Recepción registrada'), findsWidgets);
    expect(api.writes.single['data']['lines'][0]['qty'], 8);
    expect(api.writes.single['data']['paid'], 0);
    expect(t.takeException(), isNull);
  });
  testWidgets(
    'Resurtido muestra presupuesto sin crear un pedido automáticamente',
    (t) async {
      await init();
      await open(t, SupplyDesk(db, () {}));
      await tap(t, 'Surtir con presupuesto');
      await t.enterText(find.byType(TextField).first, '100');
      await tap(t, 'Calcular resurtido');
      expect(find.text('Abarrotes El Sol'), findsWidgets);
      expect(find.text(money(2200)), findsOneWidget);
      expect(api.writes, isEmpty);
      await capture(t, 'resurtido');
      await tap(t, 'Revisar pedido');
      await tap(t, 'Guardar pedido · ${money(7800)}');
      expect(api.writes.single['data']['action'], 'create');
      expect(t.takeException(), isNull);
    },
  );
  testWidgets('El resumen prioriza tres alertas y enlaza al pedido concreto', (
    t,
  ) async {
    await init();
    await open(t, Scaffold(body: ListView(children: [SupplyActions(db)])));
    expect(find.textContaining('faltan'), findsWidgets);
    expect(find.textContaining('Queso fresco'), findsWidgets);
    expect(find.textContaining('Refresco'), findsNothing);
    await capture(t, 'prioridades');
    await tap(t, 'Abarrotes El Sol · ${money(5680)} por pagar');
    expect(find.text('Pedido #54'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
