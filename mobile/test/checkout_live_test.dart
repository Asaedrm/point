// Explicit opt-in. This suite only targets a disposable loopback bridge.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/business.dart';
import 'package:point/point_sheet.dart';
import 'package:point/sheets.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:point/till.dart';
import 'package:shared_preferences/shared_preferences.dart';

Future<Store> _prepare(String key) async {
  const port = int.fromEnvironment('POINT_POS_TEST_PORT', defaultValue: 4303);
  const path = String.fromEnvironment('POINT_POS_TEST_ACCOUNTS');
  final api = PosApi('http://127.0.0.1:$port');
  final PosApi session;
  if (path.isEmpty) {
    session = await api.login({
      'tenant': 'tienda-${newOrderId()}',
      'login': 'tienda',
      'password': newOrderId(),
      'name': 'Tienda',
      'branchName': 'Centro',
    }, register: true);
  } else {
    final fixtures = jsonDecode(await File(path).readAsString());
    expect(fixtures['url'], api.origin.origin);
    final user = fixtures[key];
    session = await api.login({
      for (final k in ['tenant', 'login', 'password']) k: user[k],
    });
  }
  SharedPreferences.setMockInitialValues({});
  final prefs = await SharedPreferences.getInstance();
  final me = await session.request('me');
  final db = await PosSync.open(
    prefs,
    session.select(me['scope']['branch']),
    me,
  );
  if (!db.open) db.toggleTill(0);
  if (db.products.isEmpty) {
    db.editProduct(null, {
      'code': '00073',
      'name': 'Pan de prueba',
      'price': 1000,
      'cost': 500,
      'category': 'Básicos',
      'stock': 30,
      'min': 2,
    });
  }
  await db.save();
  final pos = db.pos!;
  await pos.refresh();
  expect(db.products.single['code'], '00073');
  final summary = await pos.creditAccounts();
  if (summary['enabled'] != true) {
    await pos.manageCredit({'action': 'enable', 'enabled': true});
  }
  if (rows(summary['accounts']).isEmpty) {
    await pos.manageCredit({
      'action': 'create',
      'name': 'María Pérez',
      'limit': 5000,
    });
  }
  return db;
}

void main() {
  if (!const bool.fromEnvironment('POINT_POS_E2E')) return;
  for (final width in [320, 360]) {
    testWidgets('Cobro y abono con API local a $width px', (t) async {
      final overrides = HttpOverrides.current;
      HttpOverrides.global = null;
      addTearDown(() => HttpOverrides.global = overrides);
      final db = (await t.runAsync(
        () => _prepare(width == 320 ? 'android' : 'android2'),
      ))!;
      final pos = db.pos!;
      final int initialStock = db.products.single['stock'];
      Future<int> cash() async =>
          (await db.reviewPayments(null, null)).expected['Efectivo']!;
      final start = (await t.runAsync(cash))!;
      db.add(db.products.single);
      t.view.physicalSize = Size(width.toDouble(), width == 320 ? 568 : 640);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      addTearDown(t.view.resetViewInsets);
      await t.pumpWidget(
        MaterialApp(
          theme: pointTheme(Brightness.light),
          home: Scaffold(
            body: Builder(
              builder: (ctx) => TextButton(
                onPressed: () => showPointSheet<RecordMap>(
                  ctx,
                  builder: (_) => Payment(Till(db, null)),
                ),
                child: const Text('Cobrar'),
              ),
            ),
          ),
        ),
      );
      // The HTTP bridge uses wall time while Flutter animations use fake time.
      Future<void> waitFor(Finder target) async {
        final clock = Stopwatch()..start();
        while (target.evaluate().isEmpty && clock.elapsed.inSeconds < 5) {
          await t.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 10)),
          );
          await t.pump(const Duration(milliseconds: 20));
        }
        expect(target, findsWidgets);
        await t.pumpAndSettle();
      }

      await t.tap(find.text('Cobrar'));
      final cashField = find.byKey(const ValueKey('Efectivo-Efectivo'));
      await waitFor(cashField);
      await t.enterText(cashField, '4,25');
      t.view.viewInsets = const FakeViewPadding(bottom: 248);
      await t.pumpAndSettle();
      await t.tap(find.text(r'Fiar el resto · $5.75'));
      t.view.resetViewInsets();
      final search = find.widgetWithText(
        TextFormField,
        'Buscar por nombre o número',
      );
      await waitFor(search);
      await t.enterText(search, 'maria');
      t.view.viewInsets = const FakeViewPadding(bottom: 248);
      await t.pumpAndSettle();
      await t.tap(find.textContaining('María Pérez · #').hitTestable());
      t.view.resetViewInsets();
      await t.pumpAndSettle();
      final confirm = find.text('Confirmar venta fiada');
      await t.ensureVisible(confirm);
      await t.pumpAndSettle();
      await t.tap(confirm);
      await waitFor(find.text('Venta fiada confirmada'));
      await t.tap(find.text('Listo'));
      await t.pumpAndSettle();
      expect(db.cart, isEmpty);
      expect(t.takeException(), isNull);
      await t.runAsync(() async {
        await pos.refresh();
        expect(db.products.single['stock'], initialStock - 1);
        expect(await cash(), start + 425);
        final account = rows((await pos.creditAccounts())['accounts']).single;
        expect(account['balance'], 575);
        await pos.payCredit(account, 575);
        expect(await cash(), start + 1000);
        expect(
          rows((await pos.creditAccounts())['accounts']).single['balance'],
          0,
        );
      });
      expect(t.takeException(), isNull);
    });
  }
}
