import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show MockWallet;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Store db;
  late SharedPreferences prefs;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    db = Store(
      prefs,
      rows(jsonDecode(await rootBundle.loadString('assets/catalog.json'))),
      walletApi: MockWallet(),
    );
  });

  for (final size in [const Size(360, 780), const Size(1024, 768)]) {
    testWidgets('Tema, carrito y reinicio en $size', (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = size;
      addTearDown(t.view.reset);
      db.cart[1] = 2;
      Future<void> tap(Finder finder) async {
        await t.tap(finder);
        await t.pumpAndSettle();
      }

      Brightness brightness() =>
          Theme.of(t.element(find.byType(Scaffold).first)).brightness;
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      expect(brightness(), Brightness.light);
      await tap(find.text('Más').last);
      await tap(find.byTooltip('Usar tema oscuro'));
      expect(brightness(), Brightness.dark);
      expect(find.text('Mi negocio'), findsOneWidget);
      expect(db.cart[1], 2);
      expect(prefs.getString('point.theme'), 'dark');
      await tap(find.text('Inventario').last);
      expect(brightness(), Brightness.dark);
      await t.pumpWidget(const SizedBox.shrink());
      await t.pumpWidget(Point.online(prefs));
      await t.pumpAndSettle();
      expect(brightness(), Brightness.dark);
      await tap(find.byTooltip('Usar tema claro'));
      expect(brightness(), Brightness.light);
      expect(prefs.getString('point.theme'), 'light');
    });
  }
}
