import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/catalog_csv.dart';
import 'package:point/counter_cash.dart';
import 'package:point/counter_catalog.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

class _Api extends Server {
  _Api() {
    availableProducts = [
      {
        'id': 1,
        'name': 'Pan',
        'stock': 12,
        'price': 1000,
        'cost': 250,
        'category': 'Básicos',
        'code': '00071',
        'version': 1,
        'min': 1,
        'image': '',
      },
    ];
  }
  bool shared = false, loseCash = false, offline = false;
  int checks = 0, unlock = 0;
  final reports = <RecordMap>[];
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path.startsWith('snapshot')) {
      final state = await super.request(path, data);
      state['branch']['shared'] = shared;
      return state;
    }
    if (path == 'revalidate') {
      if (data?['password'] != 'prueba') throw const PosFailure(403);
      if (data?['unlock'] == true) unlock++;
      return {'ok': true, 'until': 1};
    }
    if (path == 'counter-list') {
      return {
        'requests': [],
        'batches': [],
        if (data?['rows'] != null) ...{
          'errors': [],
          'valid': true,
          'count': data!['rows'].length,
        },
      };
    }
    if (path == 'cash-list') {
      if (data?['attempt'] != null) {
        checks++;
        final result = posted[data!['attempt']];
        return {'found': result != null, 'result': ?result};
      }
      reports.add(data!);
      return {
        'today': '2026-11-01',
        'partialAttribution': data['actor'] != null,
        'actors': [
          <String, dynamic>{'id': 'user1', 'name': 'Mónica'},
        ],
        'movements': [],
        'cuts': [],
        'summary': <String, dynamic>{
          for (final key in [
            'sold',
            'collected',
            'cash',
            'charged',
            'paid',
            'incoming',
            'outgoing',
            'expenses',
            'balance',
            'overdue',
            'difference',
          ])
            key: 0,
        },
      };
    }
    if (path == 'cash') {
      writes.add({'path': path, 'data': data});
      if (offline) throw const PosFailure(503);
      final result = posted.putIfAbsent(
        data!['requestId'],
        () => {
          'id': posted.length + 1,
          'at': 1723050400000,
          'kind': data['action'],
          ...data,
        },
      );
      if (loseCash) throw const PosFailure(503);
      return result;
    }
    return super.request(path, data);
  }
}

void main() {
  late SharedPreferences prefs;
  late _Api api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    api = _Api();
  });
  test('CSV conserva ceros y comillas, admite decimales con coma y rechaza duplicados y fórmulas en importes', () {
    final data = CatalogPreview.parse(
      '\ufeffcódigo;nombre;categoría;precio;costo;stock;mínimo;unidad\r\n00031;"Leche ""La Granja""";Bebidas;28,00;12,30;1,500;1;L',
      finance: true,
    );
    expect(data.valid, true);
    final product = data.items.single;
    expect(product['code'], '00031');
    expect(product['name'], 'Leche "La Granja"');
    expect(product['stock'], 1500);
    expect(product['price'], 2800);
    expect(product['cost'], 1230);
    final invalid = CatalogPreview.parse(
      'codigo,nombre,precio,stock\n01,Pan,20,2\n01,Otro,25,1\n02,Arroz,=1+1,1',
      finance: false,
    );
    expect(invalid.errors.map((e) => e['row']), [2, 3]);
    expect(
      CatalogPreview.parse(catalogTemplate, finance: false).valid,
      isFalse,
    );
    expect(
      CatalogPreview.parse(
        catalogTemplate,
        finance: true,
        existing: [
          {'code': '00123'},
        ],
      ).valid,
      isFalse,
    );
    expect(
      () => CatalogPreview.parse(
        '$catalogHeader\n${'X,Pan,A,1,1,1,1,pza\n' * 501}',
        finance: true,
      ),
      throwsFormatException,
    );
  });
  test('No mezcla la caja con la cola y conserva referencia al recuperar un retiro tras reiniciar', () async {
    final db = await PosSync.open(prefs, api, profile());
    api.loseCash = true;
    await expectLater(
      db.pos!.cashAction('out', amount: 8000, concept: 'Retiro del dueño'),
      throwsA(isA<PosFailure>()),
    );
    expect(db.pos!.pending, 1);
    expect(db.pos!.queue, isEmpty);
    final restored = await PosSync.open(prefs, api, profile());
    expect(await restored.pos!.recoverCounter(), containsPair('amount', 8000));
    expect(api.writes, hasLength(1));
    expect(api.checks, 1);
    expect(restored.pos!.pending, 0);
  });
  test(
    'Cien reintentos en dos cajas conservan turno e ID, sin doble registro',
    () async {
      final db = await PosSync.open(prefs, api, profile());
      db.shop['tills'].add('Caja B');
      db.shop['open'].add(true);
      db.shop['shifts']['Caja B'] = 'shift-0002';
      final pos = db.pos!;
      for (var i = 0; i < 100; i++) {
        db.state['box'] = i % 2;
        api.offline = i.isEven;
        api.loseCash = i.isOdd;
        await expectLater(
          pos.cashAction('in', amount: 100 + i, concept: 'Vuelto'),
          throwsA(isA<PosFailure>()),
        );
        final body = pos.counterDraft!['body'];
        api.offline = false;
        final confirmed = await pos.recoverCounter();
        expect(confirmed['requestId'], body['requestId']);
        expect(confirmed['box'], i.isEven ? 'Caja A' : 'Caja B');
        expect(confirmed['shiftId'], db.requireShift());
      }
      expect(api.checks, 100);
      expect(api.posted, hasLength(100));
      expect(api.writes, hasLength(150));
      expect(pos.pending, 0);
    },
  );
  test(
    'El cambio de operador aísla carrito, permisos y descuentos del anterior',
    () async {
      api.shared = true;
      final original = await PosSync.open(prefs, api, profile());
      original.add(original.products.single);
      original.setDiscount(1, 10);
      await original.pos!.saveCart();
      await original.pos!.stop();
      final granted = profile('cashier');
      granted['scope']['user'] = 'user2';
      final next = await PosSync.open(prefs, api, granted);
      expect(next.cart, isEmpty);
      expect(next.discounts, isEmpty);
      expect(next.pos!.permissions, isNot(contains('discounts')));
      expect(next.pos!.permissions, isNot(contains('credit')));
      expect(next.pos!.key, isNot(original.pos!.key));
      final reopened = await PosSync.open(prefs, api, profile());
      expect(reopened.cart, {1: 1});
      expect(reopened.discounts, {1: 10});
    },
  );
  test('Solo denominaciones válidas y permisos de caja', () async {
    expect(countedCash({'10000': 3, '2000': 1, '10': 1}), 32010);
    expect(() => countedCash({'30': 2}), throwsStateError);
    expect(() => countedCash({'500': -1}), throwsStateError);
    final db = await PosSync.open(prefs, api, profile('cashier'));
    expect(db.quickDesk, false);
    db.shop['shared'] = true;
    expect(db.quickDesk, true);
    await db.setQuickDesk(false);
    expect(db.quickDesk, false);
    api.shared = true;
    final manager = await PosSync.open(prefs, api, profile('manager'));
    expect(manager.quickDesk, false);
    expect(
      () => db.pos!.cashAction('out', amount: 100, concept: 'Caja'),
      throwsStateError,
    );
    await expectLater(
      db.pos!.counterChange({'action': 'import', 'rows': []}),
      throwsStateError,
    );
    await expectLater(
      db.pos!.cashList(actor: 'user1'),
      throwsA(isA<PosFailure>()),
    );
    expect(api.writes, isEmpty);
  });
  void narrow(WidgetTester t) {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(320, 568);
    addTearDown(() {
      t.view.resetPhysicalSize();
      t.view.resetDevicePixelRatio();
    });
  }

  Future<void> tap(WidgetTester t, String label) async {
    final target = find.text(label).last;
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
  }

  testWidgets('Corte a 320 px sin esperado, cuenta piezas y pide confirmar', (
    t,
  ) async {
    narrow(t);
    Map<String, int>? result;
    await t.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (ctx) => Scaffold(
            body: TextButton(
              onPressed: () async {
                result = await Navigator.push(
                  ctx,
                  MaterialPageRoute(
                    builder: (_) => const BlindCount(box: 'Caja 1'),
                  ),
                );
              },
              child: const Text('Contar'),
            ),
          ),
        ),
      ),
    );
    await tap(t, 'Contar');
    expect(find.textContaining('Esperado'), findsNothing);
    await t.enterText(find.byType(TextFormField).first, '2');
    await t.pumpAndSettle();
    expect(find.text(money(200000)), findsOneWidget);
    await tap(t, 'Revisar conteo');
    await tap(t, 'Confirmar conteo');
    expect(countedCash(result!), 200000);
    expect(t.takeException(), isNull);
  });
  testWidgets(
    'Caja permite filtrar al dueño sin mezclar movimientos de otra sucursal',
    (t) async {
      narrow(t);
      final db = await PosSync.open(prefs, api, profile());
      await t.pumpWidget(PointAppearance(prefs: prefs, home: CashDesk(db)));
      await t.pumpAndSettle();
      expect(find.text('Efectivo cobrado'), findsOneWidget);
      await tap(t, 'Filtros');
      await tap(t, 'Todo el equipo');
      await tap(t, 'Mónica');
      await tap(t, 'Ver resultados');
      expect(api.reports.last['actor'], 'user1');
      expect(find.textContaining('anteriores sin operador'), findsOneWidget);
      expect(api.reports.last['box'], 'Caja A');
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'La vista rápida conserva el carrito y el código desconocido en el alta',
    (t) async {
      narrow(t);
      final db = await PosSync.open(prefs, api, profile());
      await db.setQuickDesk(true);
      db.add(db.products.single);
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      expect(find.text('Fiado'), findsOneWidget);
      await t.enterText(find.byType(TextField).first, '00022');
      await t.testTextInput.receiveAction(TextInputAction.search);
      await t.pumpAndSettle();
      await tap(t, 'Crear');
      expect(find.text('Código · 00022'), findsOneWidget);
      await t.enterText(
        find.widgetWithText(TextFormField, 'Nombre del producto'),
        'Queso',
      );
      await t.enterText(
        find.widgetWithText(TextFormField, 'Precio por pieza'),
        '20',
      );
      await tap(t, 'Crear y agregar al ticket');
      expect(db.cart.length, 2);
      expect(db.cart[1], 1);
      expect(lookupProduct(db.products, '00022')!['name'], 'Queso');
      expect(t.takeException(), isNull);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets(
    'Sin acceso a precios el lector permite avisar sin borrar el ticket',
    (t) async {
      narrow(t);
      api.shared = true;
      final db = await PosSync.open(prefs, api, profile('cashier'));
      db.add(db.products.single);
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).first, '00022');
      await t.testTextInput.receiveAction(TextInputAction.search);
      await t.pumpAndSettle();
      await tap(t, 'Avisar');
      await tap(t, 'Enviar solicitud');
      expect(api.writes.single['data']['action'], 'request');
      expect(api.writes.single['data']['code'], '00022');
      expect(db.cart[1], 1);
      expect(t.takeException(), isNull);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets(
    'Bloqueo por inactividad cubre la pantalla y exige contraseña del mismo operador',
    (t) async {
      narrow(t);
      api.shared = true;
      final db = await PosSync.open(prefs, api, profile('cashier'));
      db.add(db.products.single);
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      await t.pump(const Duration(minutes: 5));
      await t.pumpAndSettle();
      expect(find.text('Caja bloqueada'), findsOneWidget);
      expect(find.text('Vender'), findsNothing);
      await t.enterText(find.byType(TextField), 'prueba');
      await tap(t, 'Desbloquear');
      expect(api.unlock, 1);
      expect(db.cart[1], 1);
      expect(find.text('Vender'), findsOneWidget);
      expect(prefs.getString(db.pos!.key), isNot(contains('prueba')));
      await t.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets('La vista previa del CSV no toca inventario sin confirmación', (
    t,
  ) async {
    narrow(t);
    final db = await PosSync.open(prefs, api, profile());
    await t.pumpWidget(PointAppearance(prefs: prefs, home: CounterCatalog(db)));
    await t.pumpAndSettle();
    await tap(t, 'Pegar desde una hoja');
    await t.enterText(find.byType(TextFormField), catalogTemplate);
    await t.pumpAndSettle();
    await tap(t, 'Revisar filas');
    expect(find.text('2 filas validadas'), findsOneWidget);
    expect(api.writes, isEmpty);
    expect(db.products, hasLength(1));
    expect(t.takeException(), isNull);
  });
}
