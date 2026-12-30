import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/biometrics.dart';
import 'package:point/categories.dart';
import 'package:point/inventory.dart';
import 'package:point/inventory_pdf.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:point/subscription.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show TestCamera;
import 'pos_test.dart' show Server, profile;

class _Membership extends Server {
  bool offline = false;
  bool loseResponse = false;
  bool sandbox = true;
  final activations = <RecordMap>[];
  String plan = 'Esencial';

  RecordMap get status => {
    'plan': plan,
    'until': plan == 'Esencial' ? null : 1900000000000,
    'sandbox': sandbox,
    'plans': [
      {'name': 'Esencial', 'price': 0, 'days': 30},
      {'name': 'Pro', 'price': 7900, 'days': 90},
      {'name': 'Plus', 'price': 14900, 'days': 365},
    ],
  };

  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (offline) throw const PosFailure(503);
    if (path.startsWith('snapshot')) {
      final result = await super.request(path);
      result['branch']['products'] = [
        for (final p in [
          (1, 'Refresco Cola 600 ml', 'Bebidas', 2000),
          (2, 'Leche entera 1 L', 'Lácteos', 2850),
          (3, 'Papas', 'Botanas', 1800),
          (4, 'Agua natural 1 L', 'Bebidas', 1600),
        ])
          <String, dynamic>{
            'id': p.$1,
            'name': p.$2,
            'category': p.$3,
            'price': p.$4,
            'stock': 15,
            'code': '0000${p.$1}',
            'image': '',
            'version': 1,
            'min': 1,
            'cost': 100,
          },
      ];
      result['branch']['boxes'][0]['open'] = true;
      result['branch']['boxes'][0]['shiftId'] = 'shift-0001';
      return result;
    }
    if (path.startsWith('inventory-insights?')) {
      final params = Uri.parse(path).queryParameters;
      expect(
        params['offsetMinutes'],
        '${DateTime.now().timeZoneOffset.inMinutes}',
      );
      if (plan == 'Esencial' && int.parse(params['days']!) > 30) {
        throw const PosFailure(403);
      }
      return {
        'plan': plan,
        'advanced': plan != 'Esencial',
        'rows': [
          {'id': 1, 'qty': 4, 'weekday': 0, 'hour': 12},
          {'id': 1, 'qty': 2, 'weekday': 2, 'hour': 13},
          {'id': 2, 'qty': 3, 'weekday': 2, 'hour': 12},
        ],
      };
    }
    if (path == 'subscription') return status;
    if (path == 'subscription/quote') {
      if (data!['code'] != 'PRUEBA') throw const PosFailure(409);
      return {
        ...data,
        'price': 7900,
        'due': 0,
        'months': 2,
        'until': 1900000000000,
      };
    }
    if (path == 'subscription/activate') {
      activations.add(data!);
      plan = data['plan'];
      if (loseResponse) {
        loseResponse = false;
        throw const PosFailure(503);
      }
      return status;
    }
    if (path == 'subscription/cancel') {
      plan = 'Esencial';
      return status;
    }
    return super.request(path, data);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late SharedPreferences prefs;
  late _Membership server;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    server = _Membership();
  });
  test('Solo las métricas avanzadas se pueden compartir en PDF', () async {
    final db = await PosSync.open(prefs, server, profile());
    Future<List<int>> export() async => inventoryPdf(
      report: await InventoryReport.load(db, 30),
      products: db.products,
      filter: 'Refresco',
      branch: 'Norte',
      day: 0,
      hour: 12,
    );
    await expectLater(export(), throwsA(isA<PosFailure>()));
    server.plan = 'Pro';
    final bytes = await export();
    expect(String.fromCharCodes(bytes.take(4)), '%PDF');
    expect(bytes.length, greaterThan(1000));
  });
  test(
    'Ranking incluye ceros, cruza día y hora y respeta el plan de la API',
    () async {
      final db = await PosSync.open(prefs, server, profile());
      final free = await InventoryReport.load(db, 90);
      expect(free.days, 30);
      expect(free.breakdown({1}).products, isEmpty);
      final products = db.products.toList();
      free.sort(products, InventoryOrder.most);
      expect(products.first['id'], 1);
      free.sort(products, InventoryOrder.least);
      expect(free.units(products.first['id']), 0);
      expect(products.last['id'], 1);
      server.plan = 'Pro';
      final paid = await InventoryReport.load(db, 90);
      final selected = paid.breakdown({1, 2}, day: 2, hour: 12);
      expect(selected.weekdays, [4, 0, 5, 0, 0, 0, 0]);
      expect(selected.hours[12], 3);
      expect(selected.products, {2: 3});
      expect(paid.breakdown({1}, hour: 12).products, {1: 4});
      final cashier = await PosSync.open(prefs, server, profile('cashier'));
      await expectLater(InventoryReport.load(cashier, 30), throwsStateError);
    },
  );
  test(
    'Sin conexión calcula netos con devoluciones, sucursal y fecha locales',
    () async {
      final db = await PosSync.open(prefs, server, profile());
      server.offline = true;
      for (final id in [1, 1, 2]) {
        db.add(db.find(id));
      }
      final sale = db.sell('Efectivo', 7000);
      db.refund(sale, {1: 1});
      final local = await InventoryReport.load(db, 90);
      expect(local.advanced, isFalse);
      expect(local.partial, isTrue);
      expect(local.days, 30);
      expect(local.units(1), 1);
      expect(local.units(2), 1);
      db.refund(sale);
      expect(InventoryReport.local(db, 30).units(1), 0);
      db.add(db.find(1));
      final old = db.sell('Efectivo', 2000);
      old['at'] = today()
          .subtract(const Duration(days: 9))
          .millisecondsSinceEpoch;
      expect(InventoryReport.local(db, 7).units(1), 0);
      expect(InventoryReport.local(db, 30).units(1), 1);
    },
  );

  Future<void> tap(WidgetTester t, String text) async {
    final target = find.text(text).last;
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
  }

  test('Sugerencias de la sucursal y categorías equivalentes', () {
    final items = <RecordMap>[
      {'id': 1, 'name': 'Café premium', 'category': '  Granos   y té '},
      {'id': 2, 'name': 'Cafe solo', 'category': 'granos y te'},
      {
        'id': 3,
        'name': 'Café de olla',
        'category': 'Bebidas',
        'archived': true,
      },
    ];
    final catalog = CategoryCatalog(items);
    expect(catalog.options, ['Granos y té']);
    expect(catalog.suggestion(' Café tostado'), 'Granos y té');
    expect(catalog.suggestion('Cerveza oscura'), 'Bebidas');
    expect(catalog.suggestion('Té de limón'), 'Bebidas');
    expect(catalog.suggestion('Desconocido'), isNull);
    expect(catalog.resolve('   '), uncategorized);
    expect(catalog.resolve('GrAnOs Y TE'), 'Granos y té');
    expect(() => catalog.resolve('Á' * 101), throwsStateError);
    expect(() => catalog.resolve('A\u0000B'), throwsStateError);
    items.last['archived'] = false;
    expect(CategoryCatalog(items).suggestion('Café'), isNull);
    expect(
      CategoryCatalog(items, ignoreId: 3).suggestion('Café'),
      'Granos y té',
    );
  });

  test(
    'Una selección obsoleta o sin permiso no cambia ningún producto',
    () async {
      final db = await PosSync.open(prefs, server, profile());
      final selected = [
        CategorySelection(db.find(1)),
        CategorySelection(db.find(2)),
      ];
      expect(() => db.assignCategory(selected, '   '), throwsStateError);
      expect(
        () => db.assignCategory([selected.first, selected.first], 'Nueva'),
        throwsStateError,
      );
      db.find(2)['version'] = 2;
      expect(() => db.assignCategory(selected, 'Nueva'), throwsStateError);
      expect(db.find(1)['category'], 'Bebidas');
      expect(db.pos!.pending, 0);
      final inventory = profile('cashier');
      inventory['scope'] = <String, dynamic>{
        ...inventory['scope'],
        'permissions': ['inventory'],
      };
      final cashier = await PosSync.open(prefs, server, inventory);
      expect(
        () => cashier.assignCategory([
          CategorySelection(cashier.find(1)),
        ], 'Nueva'),
        throwsStateError,
      );
      expect(cashier.pos!.pending, 0);
      final prices = profile('manager');
      prices['scope'] = <String, dynamic>{
        ...prices['scope'],
        'permissions': ['prices'],
      };
      final manager = await PosSync.open(prefs, server, prices);
      expect(
        manager.assignCategory([CategorySelection(manager.find(2))], 'nueva'),
        1,
      );
      expect(
        manager.pos!.queue.single['body'].keys,
        unorderedEquals(['id', 'version', 'category', 'requestId']),
      );
    },
  );

  test(
    'Lote sin red conserva versiones e identificadores y respeta conflictos',
    () async {
      final db = await PosSync.open(prefs, server, profile());
      server.offline = true;
      final chosen = [
        for (final id in [1, 2, 3]) CategorySelection(db.find(id)),
      ];
      expect(db.assignCategory(chosen, ' bebidas '), 2);
      expect(db.find(1)['version'], 1);
      expect(db.find(2)['version'], 2);
      expect(await db.save(), isTrue);
      await db.pos!.sync();
      final refs = db.pos!.queue.map((e) => e['body']['requestId']).toList();
      expect(refs.toSet(), hasLength(2));
      await db.pos!.stop();
      server.offline = false;
      server.fail = 409;
      final recovered = await PosSync.open(prefs, server, profile());
      await recovered.pos!.sync();
      expect(recovered.pos!.failure, 409);
      expect(recovered.find(3)['category'], 'Bebidas');
      expect(recovered.pos!.queue.map((e) => e['body']['requestId']), refs);
      for (final e in recovered.pos!.queue) {
        expect(e['path'], 'products');
        expect(
          e['body'].keys,
          unorderedEquals(['id', 'version', 'category', 'requestId']),
        );
        expect(e['body']['version'], 1);
      }
      server.fail = null;
      await recovered.pos!.sync();
      expect(recovered.pos!.pending, 0);
    },
  );

  testWidgets('Alta y edición con sugerencia opcional y cambios mínimos', (
    t,
  ) async {
    t.view.physicalSize = const Size(375, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final db = await PosSync.open(prefs, server, profile());
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await tap(t, 'Inventario');
    await tap(t, 'Leche entera 1 L');
    expect(find.text('Categoría'), findsOneWidget);
    expect(find.text('Lácteos'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextFormField, 'Precio'), '31');
    await tap(t, 'Guardar producto');
    expect(db.find(2)['category'], 'Lácteos');
    expect(server.writes.single['data']['price'], 3100);
    expect(server.writes.single['data'], isNot(contains('category')));

    await tap(t, 'Producto');
    for (final entry in {
      'Nombre': 'Agua mineral',
      'Código de barras': '00009',
      'Precio': '20',
      'Costo': '11',
      'Stock actual': '7',
      'Stock mínimo': '2',
    }.entries) {
      await t.enterText(
        find.widgetWithText(TextFormField, entry.key),
        entry.value,
      );
    }
    await t.pumpAndSettle();
    await tap(t, 'Usar Bebidas');
    await tap(t, 'Guardar producto');
    expect(server.writes.last['data']['category'], 'Bebidas');
    expect(db.lookup('00009')?['category'], 'Bebidas');
    await tap(t, 'Leche entera 1 L');
    await t.enterText(
      find.widgetWithText(TextFormField, 'Categoría'),
      '  Alimentos  fríos ',
    );
    await tap(t, 'Guardar producto');
    expect(db.find(2)['category'], 'Alimentos fríos');
    expect(server.writes.last['data']['category'], 'Alimentos fríos');
  });

  testWidgets('La asignación se limita al filtro y necesita confirmación', (
    t,
  ) async {
    t.view.physicalSize = const Size(360, 780);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final db = await PosSync.open(prefs, server, profile());
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await tap(t, 'Inventario');
    await tap(t, 'Todas las categorías');
    await tap(t, 'Bebidas');
    await tap(t, 'Categorías');
    await tap(t, 'Seleccionar visibles');
    await tap(t, 'Asignar (2)');
    await tap(t, 'Aplicar');
    expect(find.text('Escribe o elige una categoría.'), findsOneWidget);
    expect(server.writes, isEmpty);
    await t.enterText(find.widgetWithText(TextFormField, 'Categoría'), 'Frías');
    await tap(t, 'Aplicar');
    expect(db.find(1)['category'], 'Frías');
    expect(db.find(2)['category'], 'Lácteos');
    expect(db.find(3)['category'], 'Botanas');
    expect(db.find(4)['category'], 'Frías');
    expect(server.writes, hasLength(2));
    expect(t.takeException(), isNull);
  });

  testWidgets('Búsqueda, orden y plan activado desde inventario', (t) async {
    t.view.physicalSize = const Size(375, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final db = await PosSync.open(prefs, server, profile());
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await tap(t, 'Inventario');
    expect(find.text('Categorías'), findsOneWidget);
    expect(find.byTooltip('Categoría'), findsOneWidget);
    await t.enterText(find.byType(TextField), '00001');
    await t.pumpAndSettle();
    expect(find.text('Refresco Cola 600 ml'), findsOneWidget);
    expect(find.text('Leche entera 1 L'), findsNothing);
    expect(find.text('6 uds. netas'), findsOneWidget);
    await t.tap(find.byTooltip('Borrar búsqueda'));
    await t.pumpAndSettle();
    await tap(t, 'Catálogo');
    await tap(t, 'Menos vendidos');
    expect(find.text('Leche entera 1 L'), findsOneWidget);
    expect(find.text('9 uds. netas'), findsOneWidget);
    // On narrow screens the fourth result is outside the lazy list's viewport.
    await t.drag(find.text('Leche entera 1 L'), const Offset(0, -140));
    await t.pumpAndSettle();
    expect(
      t.getTopLeft(find.text('Agua natural 1 L')).dy,
      lessThan(t.getTopLeft(find.text('Refresco Cola 600 ml')).dy),
    );
    await tap(t, 'Días y horas');
    await tap(t, 'Ver planes');
    expect(find.text('Plan Esencial'), findsOneWidget);
    server.plan = 'Pro';
    await t.pageBack();
    await t.pumpAndSettle();
    await tap(t, 'Días y horas');
    expect(find.text('¿Qué se vende más?'), findsOneWidget);
    await tap(t, 'Lunes');
    expect(find.text('4 uds.'), findsOneWidget);
  });
  testWidgets(
    'Cupón cotizado en servidor y confirmación reintentada con el mismo ID',
    (t) async {
      t.view.physicalSize = const Size(360, 780);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final db = await PosSync.open(prefs, server, profile());
      await t.pumpWidget(MaterialApp(home: SubscriptionPage(db)));
      await t.pumpAndSettle();
      await tap(t, 'Elegir Pro');
      await t.enterText(find.byType(TextField), 'AGOTADO');
      await tap(t, 'Revisar total');
      expect(
        find.textContaining('cupón ya no está disponible'),
        findsOneWidget,
      );
      await t.enterText(find.byType(TextField), 'PRUEBA');
      await tap(t, 'Revisar total');
      expect(find.textContaining('2 meses'), findsOneWidget);
      expect(server.activations, isEmpty);
      server.loseResponse = true;
      await tap(t, 'Confirmar simulación');
      await tap(t, 'Reintentar confirmación');
      expect(server.activations, hasLength(2));
      final sent = server.activations.first;
      expect(sent, server.activations.last);
      expect(
        sent['requestId'],
        matches(
          RegExp(
            r'^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$',
          ),
        ),
      );
      expect(sent['months'], 2);
      expect(sent['due'], 0);
      expect(sent['code'], 'PRUEBA');
      expect(db.pos!.pending, 0);
      expect(find.text('Plan Pro'), findsOneWidget);
      await tap(t, 'Volver a Esencial');
      await tap(t, 'Volver a Esencial');
      expect(server.plan, 'Esencial');
    },
  );
  testWidgets('Fuera del sandbox no se puede activar ni canjear', (t) async {
    server.sandbox = false;
    final db = await PosSync.open(prefs, server, profile());
    await t.pumpWidget(MaterialApp(home: SubscriptionPage(db)));
    await t.pumpAndSettle();
    expect(find.text('Elegir Pro'), findsNothing);
    expect(find.byType(TextField), findsNothing);
  });
  testWidgets('Sin internet el lector de PC abre sin entrar al negocio', (
    t,
  ) async {
    final previous = MobileScannerPlatform.instance;
    final camera = TestCamera();
    MobileScannerPlatform.instance = camera;
    addTearDown(() async {
      MobileScannerPlatform.instance = previous;
      await camera.frames.close();
    });
    server.offline = true;
    await t.pumpWidget(MaterialApp(home: PosGate(prefs, api: server)));
    await t.pumpAndSettle();
    await tap(t, 'Vincular con PC');
    expect(find.text('Vincular con PC'), findsOneWidget);
    camera.scan('sin-credencial', qr: true);
    await t.pumpAndSettle();
    expect(find.text('Ese QR no es de una caja Cobrario.'), findsOneWidget);
    expect(server.writes, isEmpty);
    expect(find.text('Inventario'), findsNothing);
  });
  testWidgets('El acceso al lector no aparece sobre una sesión protegida', (
    t,
  ) async {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      BiometricVault.channel,
      (call) async => call.method == 'available',
    );
    addTearDown(
      () => messenger.setMockMethodCallHandler(BiometricVault.channel, null),
    );
    await prefs.setString(BiometricVault.marker, server.origin.origin);
    await t.pumpWidget(MaterialApp(home: PosGate(prefs, api: server)));
    await t.pumpAndSettle();
    expect(find.text('Volver a la caja'), findsOneWidget);
    await tap(t, 'Usar contraseña');
    expect(find.text('Vincular con PC'), findsNothing);
  });
}
