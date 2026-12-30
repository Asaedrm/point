import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/business_views.dart';
import 'package:point/main.dart';
import 'package:point/quotes.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show TestCamera;
import 'pos_test.dart' show Server, profile;

RecordMap _profile(String role, List<String> grants) {
  final data = profile(role);
  data['scope'] = {...data['scope'] as Map, 'permissions': grants};
  return data;
}

class _StoreServer extends Server {
  RecordMap? changedStaff;
  List<RecordMap> sales = [];
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'staff') {
      if (data != null) {
        changedStaff = data;
        return {'ok': true};
      }
      return {
        'staff': [
          <String, dynamic>{
            'id': 'user2',
            'version': 3,
            'login': 'leo',
            'name': 'Leo',
            'role': 'cashier',
            'branch': 'north',
            'active': true,
            'permissions': ['sell', 'tills'],
          },
        ],
      };
    }
    final result = await super.request(path, data);
    if (path.startsWith('snapshot')) {
      result['branch']['sales'] = jsonDecode(jsonEncode(sales));
      result['branch']['paused'] = jsonDecode(jsonEncode(sales));
    }
    return result;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late SharedPreferences prefs;
  late _StoreServer api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    api = _StoreServer()
      ..availableProducts = [
        {
          'id': 7,
          'name': 'Pan',
          'price': 1001,
          'stock': 10,
          'version': 1,
          'category': 'Horno',
          'min': 2,
          'code': '73',
          'image': '',
        },
      ]
      ..sales = [
        for (final (id, seller) in ['user1', 'user2', null].indexed)
          {
            'id': id + 1,
            'sellerId': ?seller,
            'box': 'Caja A',
            'ref': 'REF$id',
            'at': 10000,
            'total': 1001,
            'received': 1001,
            'method': 'Efectivo',
            'lines': [
              {'id': 7, 'price': 1001, 'qty': 1, 'name': 'Pan'},
            ],
          },
      ];
  });

  test('Los permisos ausentes usan el rol, una lista vacía elimina los privilegios', () {
    expect(staffPermissions('cashier'), {'sell', 'orders'});
    expect(staffPermissions('manager'), isNot(contains('discounts')));
    expect(staffPermissions('manager', []), isEmpty);
    expect(staffPermissions('cashier', ['branchSales', 'sell', 'unknown']), {
      'sell',
    });
    expect(staffPermissions('owner', []), permissionNames.keys.toSet());
  });

  test('Un cajero solo recibe sus tickets incluso con otros permisos y en la misma caja', () async {
    final db = await PosSync.open(
      prefs,
      api,
      _profile('cashier', ['sell', 'branchSales', 'tills']),
    );
    expect(db.history.single['sellerId'], 'user1');
    expect(db.paused.single['sellerId'], 'user1');
    expect(db.shop['paused'], hasLength(1));
    expect(db.lookupReceipt('REF0'), db.history.single);
    expect(db.can('branchSales'), isFalse);
    expect(db.canReport, isFalse);
    expect(db.lookupReceipt('REF1'), isNull);
    expect(db.shop['references'], {'1': 'REF0'});
    expect(db.can('tills'), isTrue);
    db.toggleTill(0);
    expect(db.open, isFalse);
    expect(() => db.toggleFavorite(db.products.single), throwsStateError);
    expect(
      () => db.editProduct(db.products.single, {
        ...db.products.single,
        'price': 999,
      }),
      throwsStateError,
    );
    expect(db.products.single['price'], 1001);
    expect(db.pos!.queue.single['path'], 'tills');
  });

  test(
    'La revocación elimina el historial ajeno y conserva los ID pendientes',
    () async {
      final original = await PosSync.open(prefs, api, profile('manager'));
      expect(original.history, hasLength(3));
      original.add(original.products.single);
      original.sell('Efectivo', 1001);
      expect(original.history.first['sellerId'], 'user1');
      final request = original.pos!.queue.single['body']['requestId'];
      await original.pos!.persist();
      final cached = jsonDecode(prefs.getString(original.pos!.key)!);
      cached.remove(
        'grants',
      ); // Cache from an earlier app without granular grants.
      await prefs.setString(original.pos!.key, jsonEncode(cached));
      final reduced = await PosSync.open(
        prefs,
        api,
        _profile('manager', ['sell']),
      );
      expect(reduced.history.single['sellerId'], 'user1');
      expect(reduced.pos!.queue, isEmpty);
      expect(api.writes.single['data']['requestId'], request);
      expect(prefs.getString(reduced.pos!.key), isNot(contains('user2')));
      expect(() => reduced.toggleTill(0), throwsStateError);
      expect(reduced.canRefund(reduced.history.single), isFalse);
      final noSales = await PosSync.open(prefs, api, _profile('manager', []));
      expect(() => noSales.add(noSales.products.single), throwsStateError);
      expect(
        () => noSales.requestRefund(noSales.history.single),
        throwsStateError,
      );
    },
  );

  test('El cambio de permisos conserva el borrador con productos de ID provisional', () async {
    final db = await PosSync.open(prefs, api, profile('manager'));
    final p = <String, dynamic>{
      'name': 'Mantequilla',
      'category': 'Cremería',
      'stock': 5,
      'min': 1,
      'price': 1750,
      'cost': 1000,
      'code': '003',
    };
    db.editProduct(null, p);
    db.add(db.products.first);
    await db.pos!.persist();
    final request = db.pos!.queue.single['body']['requestId'];
    final restricted = await PosSync.open(
      prefs,
      api,
      _profile('manager', ['sell', 'prices', 'inventory']),
    );
    expect(api.writes.single['data']['requestId'], request);
    expect(restricted.pos!.pending, 0);
    expect(restricted.lines.single['name'], 'Mantequilla');
    expect(restricted.lines.single['cost'], isNull);
    expect(restricted.pos!.recoveryIssue, isNotNull);
    expect(() => restricted.sell('Efectivo', 1750), throwsStateError);
  });

  test('Descuento por línea después de promoción, pausa y recuperación del carrito', () async {
    final ac = _profile('cashier', ['sell', 'discounts', 'promotions']);
    var db = await PosSync.open(prefs, api, ac);
    final p = db.products.single;
    db.createPromotion(p, 10, 1, today(), afterDays(2));
    db.add(p);
    expect(() => db.setDiscount(7, 100), throwsStateError);
    db.setDiscount(7, 50);
    // 1001 × 90% = 901, then 901 × 50% = 451.
    expect(db.lines.single['price'], 451);
    expect(() => db.reserve(10, today()), throwsStateError);
    expect(() => db.issueQuote(), throwsStateError);
    db.pauseSale();
    expect(db.discounts, isEmpty);
    db.resumeSale(db.paused.first);
    expect(db.lines.single['price'], 451);
    db.setDiscount(7, 0);
    expect(db.lines.single['price'], 901);
    db.setDiscount(7, 50);
    await db.pos!.persist();
    db = await PosSync.open(prefs, api, ac);
    expect(db.discounts, {7: 50});
    expect(db.pos!.terminalLines.single['manualDiscount'], 50);
    final own = db.sell('Efectivo', 1001);
    expect(own['sellerId'], 'user1');
    expect(db.pos!.queue.single['body']['lines'].single['manualDiscount'], 50);
    expect(db.discounts, isEmpty);
    await db.save();
    await db.pos!.sync();
    expect(db.pos!.pending, 0);
    final other = await PosSync.open(prefs, api, profile('cashier'));
    other.add(other.products.single);
    expect(() => other.setDiscount(7, 5), throwsStateError);
  });

  test(
    'Los permisos de precios y existencias no conceden acceso a costos',
    () async {
      final db = await PosSync.open(
        prefs,
        api,
        _profile('cashier', ['prices']),
      );
      final p = db.products.single;
      expect(() => db.editProduct(p, {...p, 'stock': 4}), throwsStateError);
      expect(() => db.editProduct(p, {...p, 'cost': 200}), throwsStateError);
      db.editProduct(p, {...p, 'price': 222});
      expect(db.pos!.queue.single['body'].containsKey('cost'), isFalse);
      expect(p['price'], 222);
      expect(p['stock'], 10);
      expect(db.canReport, isFalse);
    },
  );

  testWidgets(
    'El descuento se muestra solo con permiso y actualiza el precio del ticket',
    (t) async {
      final previous = MobileScannerPlatform.instance;
      final camera = TestCamera();
      MobileScannerPlatform.instance = camera;
      addTearDown(() async {
        MobileScannerPlatform.instance = previous;
        await camera.frames.close();
      });
      for (final granted in [false, true]) {
        final db = await PosSync.open(
          prefs,
          api,
          _profile('cashier', ['sell', if (granted) 'discounts']),
        );
        db.add(db.products.single);
        await t.pumpWidget(MaterialApp(home: Home(db)));
        await t.pumpAndSettle();
        expect(find.text('Descuento'), granted ? findsOneWidget : findsNothing);
        if (granted) {
          await t.tap(find.text('Descuento'));
          await t.pumpAndSettle();
          await t.enterText(find.byType(TextFormField).last, '50');
          await t.pumpAndSettle();
          await t.ensureVisible(find.text('Aplicar descuento'));
          await t.tap(find.text('Aplicar descuento'));
          await t.pumpAndSettle();
          expect(db.lines.single['price'], 501);
          expect(find.text('Descuento −50 %'), findsOneWidget);
          expect(find.text('Cotizar'), findsNothing);
        }
        await t.pumpWidget(const SizedBox());
        await t.pumpAndSettle();
      }
    },
  );

  testWidgets(
    'El propietario edita los permisos de una cuenta sin conceder historial ajeno al cajero',
    (t) async {
      final db = await PosSync.open(prefs, api, profile());
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(body: BusinessMenu(db, save: () {})),
        ),
      );
      await t.pumpAndSettle();
      Future<void> tap(Finder f) async {
        await t.ensureVisible(f);
        await t.pumpAndSettle();
        await t.tap(f);
        await t.pumpAndSettle();
      }

      await tap(find.text('Equipo y permisos'));
      await tap(find.text('Leo'));
      expect(find.byKey(const ValueKey('branchSales')), findsNothing);
      expect(
        t.widget<CheckboxListTile>(find.byKey(const ValueKey('tills'))).value,
        isTrue,
      );
      await tap(find.byKey(const ValueKey('tills')));
      await tap(find.byKey(const ValueKey('discounts')));
      await tap(find.text('Guardar en Cobrario'));
      expect(
        api.changedStaff?['permissions'],
        unorderedEquals(['sell', 'discounts']),
      );
      expect(api.changedStaff?['version'], 3);
    },
  );

  testWidgets(
    'Una cuenta sin venta conserva su historial y no ve otras funciones',
    (t) async {
      final db = await PosSync.open(prefs, api, _profile('manager', []));
      await t.pumpWidget(MaterialApp(home: Home(db)));
      await t.pumpAndSettle();
      expect(find.text('Mis ventas'), findsOneWidget);
      expect(find.text('Vender'), findsNothing);
      expect(find.text('Resumen'), findsNothing);
      expect(find.text('Inventario'), findsNothing);
      expect(find.text('Devolver o cambiar con QR'), findsNothing);
      await t.tap(find.text('Más'));
      await t.pumpAndSettle();
      expect(find.text('Equipo y permisos'), findsNothing);
      expect(find.text('Finanzas'), findsNothing);
      expect(find.text('Apartados'), findsNothing);
      await t.pumpWidget(const SizedBox());
    },
  );
}
