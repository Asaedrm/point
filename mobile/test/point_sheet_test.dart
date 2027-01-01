import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/main.dart';
import 'package:point/point_sheet.dart';
import 'package:point/sheets.dart';
import 'package:point/stock_tools.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:point/till.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show MockWallet;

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

  void screen(WidgetTester t, Size size) {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = size;
    addTearDown(t.view.reset);
  }

  Future<void> tap(WidgetTester t, Finder target) async {
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
  }

  testWidgets('La caja activa se distingue y el carrito bloquea el cambio', (
    t,
  ) async {
    screen(t, const Size(320, 568));
    await db.prefs.setString('point.theme', 'dark');
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await tap(t, find.text('Caja 01 · Abierta'));
    final sheet = find.byType(PointSheet);
    expect(t.element(sheet).isDark, isTrue);
    final options = find.descendant(of: sheet, matching: find.byType(ListTile));
    expect(options, findsNWidgets(4));
    expect(t.widget<ListTile>(options.first).selected, isTrue);
    await tap(t, options.at(2));
    expect(db.branch, 1);
    expect(db.box, 0);
    db.add(db.find(1));
    await tap(t, find.text('Caja 01 · Abierta'));
    expect(t.widget<ListTile>(options.at(2)).selected, isTrue);
    expect(t.widgetList<ListTile>(options).every((o) => !o.enabled), isTrue);
    expect(find.textContaining('Pausa o termina'), findsOneWidget);
    await tap(t, find.byTooltip('Cerrar'));
    expect(sheet, findsNothing);
    expect(db.branch, 1);
    expect(db.cart, {1: 1});
  });

  testWidgets(
    'Un ticket largo mantiene el folio y el QR visibles al revisar el saldo',
    (t) async {
      screen(t, const Size(320, 568));
      for (final product in db.products.take(8)) {
        db.add(product);
      }
      final amount = total(db.lines);
      final sale = db.sell(
        'Mixto',
        amount,
        payments: {'Efectivo': 2000, 'Tarjeta': amount - 2000},
      );
      db.refund(sale, {1: 1});
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      await tap(t, find.text('Historial'));
      await tap(t, find.textContaining('#9001').first);
      final title = find.text('Ticket #9001');
      final qr = find.text('Mostrar QR del ticket');
      final titleTop = t.getTopLeft(title);
      final qrTop = t.getTopLeft(qr);
      expect(find.text('Devolución parcial'), findsOneWidget);
      expect(qr.hitTestable(), findsOneWidget);
      await t.ensureVisible(find.text('Devolver o cambiar'));
      await t.pumpAndSettle();
      expect(find.text('Tarjeta'), findsOneWidget);
      expect(find.text('Saldo · ${money(amount - 2000)}'), findsOneWidget);
      expect(t.getTopLeft(title), titleTop);
      expect(t.getTopLeft(qr), qrTop);
      expect(qr.hitTestable(), findsOneWidget);
      await tap(t, find.byTooltip('Cerrar'));
      expect(find.byType(PointSheet), findsNothing);
    },
  );

  testWidgets('Editar conserva los cambios al abrir el teclado en horizontal', (
    t,
  ) async {
    screen(t, const Size(740, 360));
    await t.pumpWidget(
      MaterialApp(theme: pointTheme(Brightness.light), home: const Scaffold()),
    );
    final ctx = t.element(find.byType(Scaffold));
    final saved = showPointSheet<bool>(
      ctx,
      builder: (_) => ProductEditor(db, db.find(1)),
    );
    await t.pumpAndSettle();
    expect(t.getSize(find.byType(PointSheet)).width, 600);
    final field = find.widgetWithText(TextFormField, 'Nombre');
    expect(find.widgetWithText(TextFormField, 'Presentación'), findsOneWidget);
    expect(find.text('600 ml'), findsOneWidget);
    await t.enterText(field, 'Refresco');
    t.view.viewInsets = const FakeViewPadding(bottom: 210);
    await t.pumpAndSettle();
    expect(find.text('Refresco'), findsOneWidget);
    expect(find.byTooltip('Cerrar').hitTestable(), findsOneWidget);
    await tap(t, find.text('Guardar producto'));
    expect(await saved, isTrue);
    expect(db.find(1)['name'], 'Refresco 600 ml');

    // Renaming keeps the volume. Clearing its separate field removes it.
    t.view.resetViewInsets();
    await t.pumpAndSettle();
    final reopened = showPointSheet<bool>(
      ctx,
      builder: (_) => ProductEditor(db, db.find(1)),
    );
    await t.pumpAndSettle();
    expect(find.text('Refresco'), findsOneWidget);
    expect(find.text('600 ml'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextFormField, 'Presentación'), '');
    await tap(t, find.text('Guardar producto'));
    expect(await reopened, isTrue);
    expect(db.find(1)['name'], 'Refresco');
  });

  testWidgets(
    'El buscador de cambio conserva la cotización y permite limpiar',
    (t) async {
      screen(t, const Size(320, 568));
      await t.pumpWidget(
        MaterialApp(theme: pointTheme(Brightness.dark), home: const Scaffold()),
      );
      final ctx = t.element(find.byType(Scaffold));
      final selected = chooseStockProduct(
        ctx,
        db,
        replacementPrice: (_) => 1234,
      );
      await t.pumpAndSettle();
      t.view.viewInsets = const FakeViewPadding(bottom: 294);
      await t.enterText(find.byType(TextField), 'zzz');
      await t.pumpAndSettle();
      expect(find.text('Sin coincidencias'), findsOneWidget);
      await tap(t, find.byTooltip('Borrar búsqueda'));
      await t.enterText(find.byType(TextField), 'cafe soluble');
      await t.pumpAndSettle();
      expect(find.text(r'$12.34'), findsOneWidget);
      await tap(t, find.text('Café soluble 120 g'));
      expect(await selected, db.find(8));
    },
  );

  testWidgets(
    'Cobrar con texto grande y teclado deja accesible el cierre y conserva el importe',
    (t) async {
      screen(t, const Size(320, 568));
      t.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      db.add(db.find(1));
      await t.pumpWidget(
        MaterialApp(
          theme: pointTheme(Brightness.light),
          home: const Scaffold(),
        ),
      );
      final ctx = t.element(find.byType(Scaffold));
      final result = showPointSheet<RecordMap>(
        ctx,
        builder: (_) => Payment(Till(db, null)),
      );
      await t.pumpAndSettle();
      final field = find.byKey(const ValueKey('Efectivo-Efectivo'));
      await tap(t, field);
      t.view.viewInsets = const FakeViewPadding(bottom: 282);
      await t.enterText(field, '50');
      await t.pumpAndSettle();
      final change = find.text(r'Cambio $30.00');
      await t.ensureVisible(change);
      await t.pumpAndSettle();
      expect(change.hitTestable(), findsOneWidget);
      expect(find.text('Confirmar cobro').hitTestable(), findsOneWidget);
      await tap(t, find.byTooltip('Volver al ticket'));
      expect(await result, isNull);
      expect(db.cart, {1: 1});
    },
  );
}
