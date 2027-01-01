import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/catalog_csv.dart';
import 'package:point/counter_catalog.dart' show quickProduct;
import 'package:point/global_catalog.dart';
import 'package:point/point_sheet.dart';
import 'package:point/sheets.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

const sample = <String, dynamic>{
  'code': '75004699',
  'name': 'Refresco 500 ml',
  'category': 'Bebidas',
};
const large = <String, dynamic>{
  'code': '75007614',
  'name': 'Refresco 600 ml',
  'category': 'Bebidas',
};

class _Community extends Server {
  final queries = <RecordMap>[];
  final pending = Completer<RecordMap>();
  final snapshots = <String>[];
  List<RecordMap> results = [sample, large];
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path.startsWith('snapshot?after=')) {
      snapshots.add(path);
      return {...await super.request(path, data), 'cursor': 8};
    }
    if (path != 'global-catalog') return super.request(path, data);
    queries.add(data!);
    if (data['query'] == 'lenta') return pending.future;
    if (data['query'] == 'fallo') throw const PosFailure(503);
    return {'products': results};
  }
}

String paddedCode(String prefix, int digits) {
  final body = prefix.padRight(digits - 1, '1');
  var sum = 0;
  for (var i = 0; i < body.length; i++) {
    sum += int.parse(body[body.length - 1 - i]) * (i.isEven ? 3 : 1);
  }
  return '$body${(10 - sum % 10) % 10}';
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late SharedPreferences prefs;
  late _Community server;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    server = _Community();
  });

  test('Solo GTIN de comercio, sin códigos internos ni restringidos', () {
    for (final code in [
      '75004699',
      '036000291452',
      '0036000291452',
      paddedCode('1750', 14),
    ]) {
      expect(commercialGtin(code), isTrue);
    }
    final generated = internalBarcode([]);
    for (final code in [
      '',
      'SKU-1',
      '00000000',
      '036000291453',
      '75004690',
      generated,
      '0$generated',
      paddedCode('12', 14),
      paddedCode('9750', 14),
      paddedCode('2', 12),
      paddedCode('4', 12),
      for (final prefix in [
        '2',
        '02',
        '04',
        '00000',
        '951',
        '952',
        '980',
        '999',
      ])
        paddedCode(prefix, 13),
      for (final prefix in ['0', '2', '952', '977', '999'])
        paddedCode(prefix, 8),
    ]) {
      expect(commercialGtin(code), isFalse, reason: code);
    }
    expect(gtinKey('036000291452'), gtinKey('0036000291452'));
  });

  test(
    'El escaneo descarta coincidencias ajenas y conserva el nombre comunitario',
    () {
      expect(
        CatalogItem.parse([sample, large, large], '75007614').single.name,
        'Refresco 600 ml',
      );
      expect(
        CatalogItem.parse([
          {...sample, 'code': internalBarcode([])},
        ], 'producto'),
        isEmpty,
      );
      final item = CatalogItem.parse([
        {...sample, 'name': 'Refresco 0,5 L'},
      ], 'refresco').single;
      expect(item.name, 'Refresco 0,5 L');
      expect(item.presentation, '500 ml');
      expect(
        () => CatalogItem.parse(List.filled(81, sample), 'refresco'),
        throwsFormatException,
      );
    },
  );

  test('La cola conserva el consentimiento solo en la creación marcada, sin compartir por edición, código interno o granel', () async {
    final db = await PosSync.open(prefs, server, profile());
    final product = <String, dynamic>{
      ...sample,
      'stock': 1,
      'min': 0,
      'cost': 100,
      'price': 500,
    };
    db.editProduct(null, product, shareCatalog: true);
    final created = db.products.first;
    expect(created.containsKey('shareCatalog'), isFalse);
    db.editProduct(created, {
      ...created,
      'name': 'Edición',
    }, shareCatalog: true);
    db.editProduct(null, {
      ...product,
      'code': large['code'],
      'shareCatalog': true,
    });
    db.editProduct(null, {
      ...product,
      'code': internalBarcode(db.products),
    }, shareCatalog: true);
    db.editProduct(null, {
      ...product,
      'code': '036000291452',
      'unit': 'kg',
    }, shareCatalog: true);
    final payloads = db.pos!.queue.map((e) => e['body'] as RecordMap);
    expect(payloads.first['shareCatalog'], isTrue);
    expect(
      payloads.skip(1).every((p) => !p.containsKey('shareCatalog')),
      isTrue,
    );
    expect(server.writes, isEmpty);
  });

  Future<void> tap(WidgetTester t, String label) async {
    final f = find.text(label).last;
    await t.ensureVisible(f);
    await t.pumpAndSettle();
    await t.tap(f);
    await t.pumpAndSettle();
  }

  Future<void> editor(
    WidgetTester t,
    Store db, {
    String? code,
    RecordMap? existing,
  }) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(360, 740);
    addTearDown(t.view.reset);
    await t.pumpWidget(
      MaterialApp(theme: pointTheme(Brightness.light), home: const Scaffold()),
    );
    showPointSheet<bool>(
      t.element(find.byType(Scaffold)),
      builder: (_) => ProductEditor(db, existing, code: code),
    );
    await t.pumpAndSettle();
  }

  test(
    'Catálogo y CSV admiten 150 en nombre sin ampliar código ni categoría',
    () {
      final name = "${'Café'.padRight(143, 'x')} 500 ml";
      CatalogPreview parse(
        String value, {
        String code = '123',
        String category = 'Café',
      }) => CatalogPreview.parse(
        'codigo,nombre,categoria,precio,stock\n$code,$value,$category,5,3',
        finance: true,
      );
      expect(parse(name).items.single['name'], name);
      expect(parse('${name}x').valid, isFalse);
      expect(parse(name, code: '0' * 41).valid, isFalse);
      expect(parse(name, category: 'x' * 101).valid, isFalse);
      expect(
        CatalogItem.parse([
          {...sample, 'name': '${name}x'},
          {...sample, 'name': name, 'category': 'x' * 101},
          {...sample, 'name': name},
        ], 'café').single.presentation,
        '500 ml',
      );
    },
  );

  testWidgets(
    'Búsqueda, selección y consentimiento muestran la presentación de un nombre largo',
    (t) async {
      final db = await PosSync.open(prefs, server, profile());
      final name = "${'Refresco'.padRight(143, 'x')} 500 ml";
      server.results = [
        {...sample, 'name': name},
      ];
      await editor(t, db);
      await tap(t, 'Buscar en catálogo comunitario');
      await t.enterText(find.byType(TextField).last, name);
      await t.pumpAndSettle();
      await tap(t, 'Buscar');
      expect(server.queries.single['query'], name);
      await tap(t, name);
      expect(find.text('500 ml'), findsOneWidget);
      expect(find.textContaining('150/150'), findsOneWidget);
      expect(
        find.textContaining('correcciones ortográficas del Superadmin'),
        findsOneWidget,
      );
      expect(find.textContaining('Mis cambios prevalecen.'), findsOneWidget);
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'Una corrección remota actualiza la sucursal y un editor anterior no la sobrescribe',
    (t) async {
      final product = <String, dynamic>{
        ...sample,
        'id': 7,
        'price': 1500,
        'cost': 800,
        'stock': 1,
        'min': 0,
        'version': 1,
      };
      server.availableProducts = [product];
      final db = await PosSync.open(prefs, server, profile());
      await editor(t, db, existing: db.products.single);
      await t.enterText(find.widgetWithText(TextFormField, 'Precio'), '21');
      final corrected = "${'Refresco'.padRight(143, 'x')} 500 ml";
      server.availableProducts = [
        {...product, 'name': corrected, 'version': 2},
      ];
      await db.pos!.refresh();
      expect(server.snapshots.last, 'snapshot?after=7');
      expect(db.products.single['name'], corrected);
      await tap(t, 'Guardar producto');
      expect(find.textContaining('El inventario cambió'), findsOneWidget);
      expect(db.products.single['name'], corrected);
      expect(db.pos!.queue, isEmpty);
    },
  );

  testWidgets(
    'Consulta explícita, elige tamaño y al generar código se descarta el consentimiento',
    (t) async {
      final db = await PosSync.open(prefs, server, profile());
      await editor(t, db);
      await tap(t, 'Buscar en catálogo comunitario');
      await t.enterText(find.byType(TextField).last, 'refresco');
      await t.pumpAndSettle();
      expect(server.queries, isEmpty);
      await tap(t, 'Buscar');
      expect(server.queries, [
        {'query': 'refresco'},
      ]);
      await tap(t, '600 ml');
      expect(find.text('Refresco 500 ml'), findsNothing);
      await tap(t, 'Refresco 600 ml');
      expect(find.text('75007614'), findsOneWidget);
      expect(find.text('Refresco'), findsOneWidget);
      expect(find.text('600 ml'), findsOneWidget);
      expect(
        t.widget<CatalogConsent>(find.byType(CatalogConsent)).checked,
        isFalse,
      );
      await tap(t, 'Aportar al catálogo comunitario');
      expect(
        t.widget<CatalogConsent>(find.byType(CatalogConsent)).checked,
        isTrue,
      );
      await t.enterText(
        find.widgetWithText(TextFormField, 'Presentación'),
        '500 ml',
      );
      await t.pumpAndSettle();
      expect(
        t.widget<CatalogConsent>(find.byType(CatalogConsent)).checked,
        isFalse,
      );
      await tap(t, 'Aportar al catálogo comunitario');
      await tap(t, 'Generar código interno');
      expect(find.byType(CatalogConsent), findsNothing);
      expect(find.text('Buscar en catálogo comunitario'), findsNothing);
      expect(server.writes, isEmpty);
    },
  );

  testWidgets(
    'El alta sin consultas solo aporta si hay consentimiento vigente',
    (t) async {
      final db = await PosSync.open(prefs, server, profile());
      await editor(t, db, code: '75004699');
      for (final entry in {
        'Nombre': 'Refresco 500ml',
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
      await tap(t, 'Aportar al catálogo comunitario');
      await tap(t, 'Usar Bebidas');
      expect(
        t.widget<CatalogConsent>(find.byType(CatalogConsent)).checked,
        isFalse,
      );
      await tap(t, 'Aportar al catálogo comunitario');
      await tap(t, 'Guardar producto');
      expect(server.queries, isEmpty);
      expect(db.pos!.queue.single['body']['shareCatalog'], isTrue);
      expect(db.pos!.queue.single['body']['name'], 'Refresco 500 ml');
      expect(db.pos!.queue.single['body'], isNot(contains('presentation')));
      expect(db.products.single['price'], 2000);
    },
  );

  testWidgets(
    'Editar solo el precio conserva literalmente el nombre registrado',
    (t) async {
      final db = await PosSync.open(prefs, server, profile());
      const old = 'Mi-Marca  1,5L';
      db.editProduct(null, {
        ...sample,
        'name': old,
        'price': 1500,
        'cost': 800,
        'stock': 1,
        'min': 0,
      });
      await editor(t, db, existing: db.products.single);
      expect(find.text('Mi-Marca'), findsOneWidget);
      expect(find.text('1,5 L'), findsOneWidget);
      await t.enterText(find.widgetWithText(TextFormField, 'Precio'), '21');
      await tap(t, 'Guardar producto');
      expect(db.products.single['name'], old);
      expect(db.products.single['price'], 2100);
      expect(db.pos!.queue.last['body'], isNot(contains('name')));
    },
  );

  testWidgets(
    'El alta rápida solo consulta el código solicitado y nace privada',
    (t) async {
      final db = await PosSync.open(prefs, server, profile());
      await t.pumpWidget(
        MaterialApp(
          theme: pointTheme(Brightness.light),
          home: const Scaffold(),
        ),
      );
      final saved = quickProduct(
        t.element(find.byType(Scaffold)),
        db,
        '75004699',
        sell: false,
      );
      await t.pumpAndSettle();
      expect(server.queries, isEmpty);
      await tap(t, 'Consultar código en catálogo comunitario');
      expect(server.queries.single, {'query': '75004699'});
      expect(find.text('Refresco 600 ml'), findsNothing);
      await tap(t, 'Refresco 500 ml');
      expect(find.text('Refresco'), findsOneWidget);
      expect(find.text('500 ml'), findsOneWidget);
      await t.enterText(
        find.widgetWithText(TextFormField, 'Precio por pieza'),
        '17',
      );
      await t.pumpAndSettle();
      expect(find.text('Categoría · Bebidas'), findsOneWidget);
      expect(
        t.widget<CatalogConsent>(find.byType(CatalogConsent)).checked,
        isFalse,
      );
      await tap(t, 'Crear producto');
      expect((await saved)?['name'], 'Refresco 500 ml');
      expect(server.writes.single['data'], isNot(contains('shareCatalog')));
    },
  );

  testWidgets(
    'Una búsqueda atrasada no pisa la actual y sin conexión se mantiene el alta manual',
    (t) async {
      final db = await PosSync.open(prefs, server, profile());
      await editor(t, db);
      await tap(t, 'Buscar en catálogo comunitario');
      final input = find.byType(TextField).last;
      await t.enterText(input, 'lenta');
      await t.tap(find.text('Buscar'));
      await t.pump();
      await t.enterText(input, 'fallo');
      await t.pumpAndSettle();
      await tap(t, 'Buscar');
      server.pending.complete({
        'products': [sample],
      });
      await t.pumpAndSettle();
      expect(find.textContaining('Revisa la conexión'), findsOneWidget);
      expect(find.text('Refresco 500 ml'), findsNothing);
      await t.pageBack();
      await t.pumpAndSettle();
      expect(find.widgetWithText(TextFormField, 'Nombre'), findsOneWidget);
    },
  );
}
