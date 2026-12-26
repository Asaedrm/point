import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/labels_views.dart';
import 'package:point/main.dart';
import 'package:point/quotes.dart';
import 'package:point/quotes_pdf.dart';
import 'package:point/stocktake.dart';
import 'package:point/stocktake_views.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show TestCamera, MockWallet;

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
  test('Se retoma el conteo guardado y se bloquea el ajuste completo si hubo una venta', () async {
    final p = db.find(1);
    db.scanCount(p['code']);
    db.scanCount(p['code']);
    db.setCount(db.find(2), 0);
    await db.save();
    final restored = Store(db.prefs, db.catalog);
    expect(restored.counted.length, 2);
    restored.change(restored.find(1), -1, 'Venta');
    expect(restored.applyCount, throwsStateError);
    expect(restored.find(2)['stock'], 4);
    restored.setCount(restored.find(1), 5, recount: true);
    restored.applyCount();
    expect(restored.find(2)['stock'], 0);
    expect(restored.find(1)['stock'], 5);
    expect(restored.counted, isEmpty);
  });
  test('Favoritos y cotizaciones locales. Se confirman cambios sin duplicar la venta.', () async {
    final p = db.find(1);
    db.toggleFavorite(p);
    db.add(p);
    db.add(p);
    db.chooseWallet({'token': 'privado'});
    final q = db.issueQuote();
    expect(q['total'], 4000);
    expect(jsonEncode(q), isNot(contains('privado')));
    expect(db.wallet, isNull);
    expect(db.cart, isEmpty);
    expect(p['stock'], 62);
    db.state['branch'] = 1;
    expect(db.favorites, isEmpty);
    expect(db.quotes, isEmpty);
    db.state['branch'] = 0;
    expect(db.favorites, [1]);
    p['price'] = 2100;
    final r = db.reviewCart(q);
    expect(r.changed, true);
    expect(() => db.loadCart(r), throwsStateError);
    db.loadCart(r, acceptChanges: true);
    expect(() => db.loadCart(r, acceptChanges: true), throwsStateError);
    final sale = db.sell('Efectivo', 4200);
    db.refund(sale, {1: 1});
    final review = db.reviewCart(sale, repeat: true);
    db.loadCart(review);
    expect(db.cart, {1: 1});
    expect(db.wallet, isNull);
  });
  test('PDF de etiquetas y cotización con todo el catálogo', () async {
    final labels = await labelsPdf(db, {
      for (final p in db.products) p['id']: 1,
    });
    for (final p in db.products) {
      if (db.available(p) > 0) db.add(p);
    }
    final quote = await quotePdf(db.issueQuote());
    for (final bytes in [labels, quote]) {
      expect(ascii.decode(bytes.take(5).toList()), '%PDF-');
    }
    await expectLater(labelsPdf(db, {1: 101}), throwsStateError);
    if (Platform.environment.containsKey('POINT_SHOTS')) {
      final dir = Platform.environment['POINT_SHOTS'];
      await File('$dir/flutter-etiquetas.pdf').writeAsBytes(labels);
      await File('$dir/flutter-cotizacion.pdf').writeAsBytes(quote);
    }
  });
  testWidgets('Conteo y etiquetas en pantalla compacta', (t) async {
    t.view.physicalSize = const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(MaterialApp(home: StocktakePage(db, save: () {})));
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    await t.pumpWidget(MaterialApp(home: LabelsPage(db)));
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Sumar a Refresco Cola 600 ml'));
    await t.pumpAndSettle();
    expect(find.textContaining('1 etiqueta'), findsOneWidget);
  });
  for (final operatorId in [1, 2, 3]) {
    testWidgets(
      'Vender ocupa el centro y abre la caja para operador $operatorId',
      (t) async {
        final old = MobileScannerPlatform.instance;
        final cam = TestCamera();
        MobileScannerPlatform.instance = cam;
        addTearDown(() {
          MobileScannerPlatform.instance = old;
          cam.frames.close();
        });
        db.switchOperator(operatorId);
        await t.pumpWidget(Point(db));
        await t.pumpAndSettle();
        final bar = find.byType(NavigationBar);
        final center = t.getCenter(bar);
        expect(t.getCenter(find.text('Vender')).dx, closeTo(center.dx, 1));
        expect(
          t.widget<NavigationBar>(bar).destinations.length,
          operatorId == 3 ? 3 : 5,
        );
        await t.tap(find.text('Historial'));
        await t.pumpAndSettle();
        await t.tapAt(center);
        await t.pumpAndSettle();
        expect(find.text('Venta exprés'), findsOneWidget);
      },
    );
  }
  testWidgets('Un toque en Vender, cotizar y cargar el ticket de nuevo', (
    t,
  ) async {
    final old = MobileScannerPlatform.instance;
    final cam = TestCamera();
    MobileScannerPlatform.instance = cam;
    addTearDown(() {
      MobileScannerPlatform.instance = old;
      cam.frames.close();
    });
    t.view.physicalSize = const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    Future<void> tap(String s) async {
      final f = find.text(s).last;
      await t.ensureVisible(f);
      await t.pumpAndSettle();
      await t.tap(f);
      await t.pumpAndSettle();
    }

    await tap('Vender');
    cam.scan('7501000000012');
    await t.pumpAndSettle();
    await tap('Cotizar');
    await tap('Guardar cotización');
    await tap('Pasar a venta');
    await tap('Cargar en Vender');
    expect(db.cart, {1: 1});
    expect(db.quotes.length, 1);
    await tap('Catálogo');
    await t.tap(find.byTooltip('Marcar favorito').first);
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Favoritos'));
    await t.pumpAndSettle();
    expect(find.text('Leche entera 1 L'), findsNothing);
    expect(db.favorites, [1]);
  });
}
