import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/global_catalog.dart';
import 'package:point/point_sheet.dart';
import 'package:point/sheets.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  CatalogItem item(
    String code,
    String name,
    String pack, [
    String brand = 'Marca',
  ]) => CatalogItem({
    'code': code,
    'name': name,
    'pack': pack,
    'brand': brand,
    'category': 'Bebidas',
  });

  test(
    'El tamaño es completo y distingue unidades, fabricante y otros envases',
    () {
      final db = MexicanCatalog([
        item('75009809', 'Marca', ''),
        item('00000002', 'Marca', '5000 ml'),
        item('00000003', 'Marca de 500 ml', '0,5 L'),
        item('00000004', 'Otra bebida', '500 ml'),
        item('00000005', 'Marca Light', '600 ml'),
        item('00000006', 'Marca 350 ml', '500 ml'),
        item('00000007', 'Marca 6 x 500 ml', '500 ml'),
        item('00000008', 'Marca', '500 g'),
        item('00000009', 'Marca Clásica 1.5 litros', ''),
      ]);
      expect(db.search('marca de 500 ml').single.label, 'Marca 500 ml');
      expect(
        db.search('marca 500').map((p) => p.code),
        unorderedEquals(['00000003', '00000008']),
      );
      expect(db.search('marca 0.5kg').single.label, 'Marca 500 g');
      expect(
        db.search('marca clasica 1,5 L').single.label,
        'Marca Clásica 1.5 L',
      );
      expect(db.search('marca 600ml').single.label, 'Marca Light 600 ml');
      expect(db.search('marca 50 ml'), isEmpty);
      expect(db.search('75009809').single.label, 'Marca');
      expect(db.search('00000006').single.conflict, isTrue);
      expect(db.search('00000000'), isEmpty);
    },
  );

  test(
    'Se pueden elegir todas las presentaciones y códigos aunque haya más de 40',
    () {
      final db = MexicanCatalog([
        for (var i = 0; i < 55; i++)
          item('1111${i.toString().padLeft(4, '0')}', 'Marca', '500 ml'),
        item('22222222', 'Marca', '250 ml'),
      ]);
      expect(db.results('marca').sizes, contains('250 ml'));
      expect(
        db.results('marca', selected: '250 ml').items.single.code,
        '22222222',
      );
      expect(
        db.results('marca 500 ml').items.map((p) => p.code).toSet().length,
        55,
      );
    },
  );

  test(
    'Datos mexicanos: evita el 500 del GTIN y separa 500 de 600 ml',
    () async {
      final db = await MexicanCatalog.load();
      final result = db.results('coca cola');
      expect(result.sizes.take(2), orderedEquals(['500 ml', '600 ml']));
      final repeated = RegExp(
        r'coca[ -]?cola.*coca[ -]?cola',
        caseSensitive: false,
      );
      expect(result.items.any((p) => repeated.hasMatch(p.label)), isFalse);
      expect(result.items.first.label, 'Coca-Cola 500 ml');
      expect(result.items[1].label, 'Coca-Cola 600 ml');
      expect(db.exact('75009809')?.label, 'Coca-Cola');
      for (final q in [
        'coca 500',
        'coca cola de 500',
        'coca-cola 500ml',
        'cocacola 0.5 L',
        'coca cola 0,5 litros',
      ]) {
        final rows = db.search(q);
        expect(rows.first.code, '75004699');
        expect(
          rows.every((p) => p.pack == '500 ml' && p.code != '75009809'),
          isTrue,
        );
      }
      expect(db.search('coca cola 600 ml').first.code, '75007614');
    },
  );

  testWidgets(
    'En Nuevo producto elegir 600 ml rellena el nombre visible y el código del envase',
    (t) async {
      await t.runAsync(() => MexicanCatalog.load());
      SharedPreferences.setMockInitialValues({});
      final db = Store(
        await SharedPreferences.getInstance(),
        rows(jsonDecode(await rootBundle.loadString('assets/catalog.json'))),
      );
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(360, 740);
      addTearDown(t.view.reset);
      await t.pumpWidget(
        MaterialApp(
          theme: pointTheme(Brightness.light),
          home: const Scaffold(),
        ),
      );
      showPointSheet<bool>(
        t.element(find.byType(Scaffold)),
        builder: (_) => ProductEditor(db, null),
      );
      await t.pumpAndSettle();
      await t.tap(find.text('Buscar en catálogo mexicano'));
      await t.pump();
      await t.runAsync(() => Future<void>.delayed(Duration.zero));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).last, 'coca cola');
      await t.pumpAndSettle();
      expect(find.text('500 ml').hitTestable(), findsOneWidget);
      await t.tap(find.text('600 ml'));
      await t.pumpAndSettle();
      expect(find.text('Coca-Cola 500 ml'), findsNothing);
      await t.tap(find.text('Coca-Cola 600 ml').first);
      await t.pumpAndSettle();
      expect(find.text('Coca-Cola 600 ml'), findsOneWidget);
      expect(find.text('75007614'), findsOneWidget);
      expect(find.text('Coca Cola Coca-Cola'), findsNothing);
    },
  );
}
