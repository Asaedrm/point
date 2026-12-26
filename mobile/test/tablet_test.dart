import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show MockWallet, TestCamera;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Store db;
  late TestCamera camera;
  setUp(() async {
    final platform = MobileScannerPlatform.instance;
    camera = TestCamera();
    MobileScannerPlatform.instance = camera;
    addTearDown(() async {
      MobileScannerPlatform.instance = platform;
      await camera.frames.close();
    });
    SharedPreferences.setMockInitialValues({});
    db = Store(
      await SharedPreferences.getInstance(),
      rows(jsonDecode(await rootBundle.loadString('assets/catalog.json'))),
      walletApi: MockWallet(),
    );
  });

  Future<void> tap(WidgetTester t, String label) async {
    await t.tap(find.text(label).last);
    await t.pumpAndSettle();
  }

  testWidgets('Tablet conserva el ticket al rotar, buscar, escanear y cobrar', (
    t,
  ) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(768, 1024);
    addTearDown(t.view.reset);
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await tap(t, 'Vender');
    for (final p in db.products.where((p) => db.available(p) > 0).take(16)) {
      camera.scan(p['code']);
      await t.pumpAndSettle();
    }
    final count = db.cart.length;
    expect(count, greaterThan(10));
    final charge = find.text('Cobrar');
    final start = t.getCenter(charge);
    expect(start.dx, greaterThan(384));
    await tap(t, 'Catálogo');
    expect(t.getCenter(charge), start);
    expect(find.byTooltip('Revisar ticket'), findsNothing);
    expect(find.byType(GridView), findsOneWidget);
    await t.drag(find.byType(ListView), const Offset(0, -520));
    await t.pumpAndSettle();
    expect(t.getCenter(charge), start);
    await t.drag(find.byType(GridView), const Offset(0, -320));
    await t.pumpAndSettle();
    expect(t.getCenter(charge), start);
    for (final size in [
      const Size(600, 960),
      const Size(1024, 768),
      const Size(1280, 800),
    ]) {
      t.view.physicalSize = size;
      await t.pumpAndSettle();
      expect(t.getCenter(charge).dy, lessThan(size.height));
      expect(t.getCenter(charge).dx, greaterThan(size.width / 2));
      expect(db.cart.length, count);
      expect(t.takeException(), isNull);
    }
    await t.enterText(find.byType(TextField), '7501000000012');
    await t.testTextInput.receiveAction(TextInputAction.search);
    await t.pumpAndSettle();
    expect(db.cart[1], 2);
    expect(find.text('Refresco Cola 600 ml').hitTestable(), findsWidgets);
    await t.tap(find.byTooltip('Quitar unidad').first);
    await t.pumpAndSettle();
    expect(db.cart[1], 1);
    await tap(t, 'Venta exprés');
    expect(db.cart.length, count);
    await tap(t, 'Cobrar');
    expect(find.text('Confirmar cobro'), findsOneWidget);
  });

  testWidgets(
    'Tablet compacta con teclado y texto ampliado en los cinco módulos',
    (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(960, 600);
      addTearDown(t.view.reset);
      t.platformDispatcher.textScaleFactorTestValue = 1.3;
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      for (final label in ['Inventario', 'Historial', 'Más', 'Vender']) {
        await tap(t, label);
        expect(t.takeException(), isNull);
      }
      camera.scan(db.find(1)['code']);
      await t.pumpAndSettle();
      await tap(t, 'Catálogo');
      t.view.viewInsets = const FakeViewPadding(bottom: 260);
      await t.enterText(find.byType(TextField), 'Refresco');
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(t.getCenter(find.text('Cobrar')).dy, lessThan(340));
    },
  );
}
