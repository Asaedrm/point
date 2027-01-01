import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/essential.dart';
import 'package:point/essential_register.dart';
import 'package:point/global_catalog.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server;

const sample = <String, dynamic>{
  'code': '0036000291452',
  'name': 'Café molido',
  'category': 'Abarrotes',
  'price': 1900,
  'cost': 1100,
  'stock': 3,
};
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test(
    'Catálogo sin red, acentos, presentación y equivalencia de códigos',
    () async {
      final db = MexicanCatalog([
        CatalogItem({...sample, 'brand': 'Muestra', 'pack': '50 g'}),
      ]);
      expect(
        db.search('cafe muestra').single.label,
        'Café molido Muestra 50 g',
      );
      expect(db.search('036000291452').single.code, sample['code']);
      expect(db.search('ca'), isEmpty);
      final real = await MexicanCatalog.load();
      expect(real.length, greaterThan(20000));
      expect(real.search('leche'), isNotEmpty);
    },
  );
  test('Una venta y su devolución no mutan la copia anterior ni permiten sobreventa', () {
    final db = EssentialRegister.empty().edit(sample);
    expect(
      () => db.edit({...sample, 'code': '036000291452'}),
      throwsStateError,
    );
    expect(() => db.charge({0: 4}), throwsFormatException);
    final sold = db.charge({0: 2});
    expect(sold.sales.single['total'], 3800);
    expect(sold.items.single['stock'], 1);
    expect(db.items.single['stock'], 3);
    final next = EssentialRegister.decode(sold.encode()).refund(0);
    expect(next.items.single['stock'], 3);
    expect(() => next.refund(0), throwsStateError);
    expect(
      next
          .edit({...sample, 'name': 'Otro'}, index: 0)
          .sales
          .single['lines'][0]['name'],
      sample['name'],
    );
  });
  test(
    'Rechaza copias con datos de sesión, importes alterados o índices ajenos',
    () {
      final bytes = EssentialRegister.empty().edit(sample).charge({
        0: 1,
      }).encode();
      for (final alter in <void Function(dynamic)>[
        (d) => d['session'] = 'invalid',
        (d) => d['sales'][0]['total'] = 0,
        (d) => d['sales'][0]['lines'][0]['index'] = 12,
        (d) => d['items'][0]['price'] = -1,
      ]) {
        final data = jsonDecode(utf8.decode(bytes));
        alter(data);
        expect(
          () => EssentialRegister.decode(utf8.encode(jsonEncode(data))),
          throwsFormatException,
        );
      }
    },
  );

  testWidgets('Alta, cobro y recuperación aislados del POS en línea', (
    t,
  ) async {
    await t.runAsync(() => MexicanCatalog.load());
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final api = Server();
    Uint8List? saved;
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(EssentialRegister.channel, (call) async {
      if (call.method == 'read') return saved;
      expect(call.method, 'write');
      saved = call.arguments;
      return true;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(EssentialRegister.channel, null),
    );
    await t.pumpWidget(
      PointAppearance(
        prefs: prefs,
        home: PosGate(prefs, api: api),
      ),
    );
    await t.pumpAndSettle();
    final before = api.writes.length;
    Future<void> tap(String label) async {
      final target = find.text(label).last;
      await t.ensureVisible(target);
      await t.pumpAndSettle();
      await t.tap(target);
      await t.pumpAndSettle();
    }

    await tap('Abrir Esencial local sin cuenta');
    expect(find.byType(EssentialPage), findsOneWidget);
    await tap('Nuevo producto');
    await t.tap(find.text('Buscar en catálogo mexicano'));
    await t.pump();
    // The asset cache completes in the real async zone used by compute.
    await t.runAsync(() => Future<void>.delayed(Duration.zero));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField).last, 'leche');
    await t.pumpAndSettle();
    await t.tap(find.byType(ListTile).first);
    await t.pumpAndSettle();
    final fields = find.byType(TextField);
    expect(t.widget<TextField>(fields.at(1)).controller!.text, isNotEmpty);
    await t.enterText(fields.at(3), '19');
    await t.enterText(fields.at(4), '11');
    await t.enterText(fields.at(5), '3');
    await tap('Guardar en inventario');
    await t.tap(find.byTooltip('Agregar pieza'));
    await t.pumpAndSettle();
    expect(find.byTooltip('Ocultar anuncio'), findsNothing);
    await tap('Cobrar ${money(1900)}');
    await tap('Confirmar cobro');
    final restored = await EssentialRegister.read();
    expect(restored.items.single['stock'], 2);
    expect(restored.sales.single['total'], 1900);
    expect(api.writes.length, before);
    expect(prefs.getKeys().where((k) => k.contains('essential')), isEmpty);
  });
  testWidgets('Si falla la lectura no se inicializa un registro vacío', (
    t,
  ) async {
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      EssentialRegister.channel,
      (call) async => Uint8List(2),
    );
    addTearDown(
      () => messenger.setMockMethodCallHandler(EssentialRegister.channel, null),
    );
    await t.pumpWidget(const MaterialApp(home: EssentialPage()));
    await t.pumpAndSettle();
    expect(find.text('Volver a leer'), findsOneWidget);
    expect(find.text('Nuevo producto'), findsNothing);
  });
}
