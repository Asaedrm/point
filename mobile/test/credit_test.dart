import 'package:flutter_test/flutter_test.dart' hide fail;
import 'package:material_ui/material_ui.dart';
import 'package:point/credit_views.dart';
import 'package:point/point_sheet.dart';
import 'package:point/sheets.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:point/theme.dart';
import 'package:point/till.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

const _customer = <String, dynamic>{
  'id': 12,
  'version': 3,
  'name': 'Cliente privada',
  'balance': 2000,
  'overdue': 0,
  'limit': 3000,
  'blocked': false,
  'linked': false,
  'invitePending': true,
  'lastPayment': 1723050400000,
};

class _Server extends Server {
  _Server() {
    availableProducts = [
      {
        'id': 7,
        'name': 'Pan',
        'price': 1000,
        'stock': 10,
        'category': 'Básicos',
        'code': '73',
        'version': 1,
        'min': 2,
        'image': '',
      },
    ];
  }
  bool failBefore = false, losePayment = false;
  bool secondAccount = false;
  int lookups = 0;

  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'credit-list') {
      if (data?['attempt'] != null) {
        lookups++;
        final reply = posted[data!['attempt']];
        return {'found': reply != null, 'result': ?reply};
      }
      if (data?['id'] == 12) {
        return {
          'account': _customer,
          'debts': [
            <String, dynamic>{
              'ticket': -1,
              'due': '2026-11-02',
              'original': 2000,
              'outstanding': 2000,
            },
          ],
          'reversible': 7,
          'events': [
            for (final id in [9, 8, 7])
              <String, dynamic>{
                'id': id,
                'at': 1723050400000,
                'ticket': id == 7 ? -1 : 44,
                'kind': id == 9 ? 'Reverso' : 'Abono',
                'amount': id == 9 ? 500 : -500,
                'balance': 2000,
              },
          ],
        };
      }
      return {
        'enabled': true,
        'today': '2026-11-01',
        'balance': 2000,
        'overdue': 0,
        'chargedToday': 2000,
        'paidToday': 0,
        'accounts': [
          _customer,
          if (secondAccount)
            <String, dynamic>{..._customer, 'id': 17, 'name': 'María Pérez'},
        ],
        'aging': {'current': 2000, 'week': 0, 'month': 0, 'older': 0},
        'breakdown': [
          {'actor': 'Lucía', 'charged': 2000, 'paid': 0},
        ],
      };
    }
    if (path != 'sales' && path != 'credit') return super.request(path, data);
    final body = data!;
    writes.add({'path': path, 'data': body});
    if (failBefore) throw const PosFailure(503);
    if (fail != null) throw PosFailure(fail!);
    final RecordMap result = posted.putIfAbsent(body['requestId'], () {
      if (body['action'] == 'create') return {'account': _customer};
      if (path == 'sales') {
        return {
          ...body,
          'method': 'Fiado',
          'id': 39,
          'total': 1000,
          'credit': <String, dynamic>{
            ...body['credit'],
            'original': 1000 - body['received'],
            'outstanding': 1000 - body['received'],
          },
        };
      }
      return {
        'account': _customer,
        'events': [
          <String, dynamic>{
            'kind': 'Abono',
            'amount': -body['amount'],
            'ticket': 39,
            'box': body['box'],
          },
        ],
      };
    });
    if (loseSale || losePayment) throw const PosFailure(503);
    return result;
  }
}

void main() {
  late _Server server;
  late SharedPreferences prefs;
  late Store db;
  late PosSync pos;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    server = _Server();
    db = await PosSync.open(prefs, server, profile());
    pos = db.pos!;
  });
  test(
    'Fiado exige permiso explícito y separa la consulta de la venta',
    () async {
      for (final role in ['cashier', 'manager']) {
        final db = await PosSync.open(prefs, server, profile(role));
        expect(db.can('credit'), isFalse);
        await expectLater(db.pos!.creditAccounts(), throwsStateError);
      }
      final p = profile('cashier');
      p['scope'] = <String, dynamic>{
        ...p['scope'],
        'permissions': ['credit'],
      };
      final reader = await PosSync.open(prefs, server, p);
      expect((await reader.pos!.creditAccounts())['accounts'], hasLength(1));
      await expectLater(
        reader.pos!.manageCredit({'action': 'enable', 'enabled': true}),
        throwsStateError,
      );
      expect(() => reader.pos!.payCredit(_customer, 100), throwsStateError);
      expect(
        () => reader.pos!.sellOnCredit(_customer, '2026-01-01', 0),
        throwsStateError,
      );
      expect(server.writes, isEmpty);
      expect(db.can('credit'), isTrue);
    },
  );
  test(
    'Un límite agotado, una mora o una caja en red no admiten nuevos cargos',
    () async {
      db.add(db.products.single);
      expect(creditBlock(_customer, 1000), isNull);
      for (final changed in [
        {'blocked': true},
        {'overdue': 1},
        {'limit': 2999},
      ]) {
        expect(
          () => pos.sellOnCredit({..._customer, ...changed}, '2026-11-07', 0),
          throwsStateError,
        );
      }
      db.shop['lanActive'] = true;
      await expectLater(pos.creditAccounts(), throwsStateError);
      expect(
        () => pos.sellOnCredit(_customer, '2026-11-07', 0),
        throwsStateError,
      );
      expect(server.writes, isEmpty);
      expect(pos.pending, 0);
    },
  );
  test('Un rechazo definitivo conserva el carrito sin encolar ni alterar existencias', () async {
    db.add(db.products.single);
    server.fail = 409;
    await expectLater(
      pos.sellOnCredit(_customer, '2026-11-07', 0),
      throwsA(isA<PosFailure>()),
    );
    expect(db.cart, {7: 1});
    expect(db.products.single['stock'], 10);
    expect(pos.pending, 0);
  });
  test('Una respuesta perdida se consulta tras reiniciar, sin duplicar el cargo ni guardar nombres', () async {
    db.add(db.products.single);
    server.loseSale = true;
    await expectLater(
      pos.sellOnCredit(_customer, '2026-11-07', 300),
      throwsA(isA<PosFailure>()),
    );
    expect(pos.queue, isEmpty);
    expect(pos.pending, 1);
    expect(prefs.getString(pos.key), isNot(contains(_customer['name'])));
    final restored = await PosSync.open(prefs, server, profile());
    final ticket = await restored.pos!.recoverCredit();
    expect(outstanding(ticket), 700);
    expect(restored.pos!.pending, 0);
    expect(restored.cart, isEmpty);
    expect(server.writes, hasLength(1));
    expect(server.lookups, 1);
  });
  test(
    'Solo se reenvía la misma operación si el servidor no la recibió',
    () async {
      server.failBefore = true;
      await expectLater(
        pos.payCredit(_customer, 500, ticket: 39),
        throwsA(isA<PosFailure>()),
      );
      expect(pos.pending, 1);
      expect(pos.queue, isEmpty);
      await pos.refresh();
      expect(server.writes, hasLength(1));
      expect(server.lookups, 0);
      server.failBefore = false;
      final restored = await PosSync.open(prefs, server, profile());
      await restored.pos!.recoverCredit();
      expect(server.writes, hasLength(2));
      expect(server.lookups, 1);
      expect(server.writes.first, server.writes.last);
      expect(restored.pos!.pending, 0);
      expect(prefs.getString(pos.key), isNot(contains(_customer['name'])));
    },
  );
  test('Un abono procesado se recupera aunque el servidor haya perdido la respuesta', () async {
    server.losePayment = true;
    await expectLater(
      pos.payCredit(_customer, 500),
      throwsA(isA<PosFailure>()),
    );
    final result = await pos.recoverCredit();
    expect(rows(result['events']).single['amount'], -500);
    expect(pos.pending, 0);
    expect(server.writes, hasLength(1));
    expect(prefs.getString(pos.key), isNot(contains(_customer['name'])));
  });

  Future<void> tap(WidgetTester t, String label) async {
    final target = find.text(label).last;
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
  }

  Future<void> open(WidgetTester t, Widget child) async {
    t.view.physicalSize = const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(() {
      t.view.resetPhysicalSize();
      t.view.resetDevicePixelRatio();
    });
    await t.pumpWidget(
      MaterialApp(theme: pointTheme(Brightness.light), home: child),
    );
    await t.pumpAndSettle();
  }

  testWidgets(
    'El propietario ve plazos, operador y código pendiente en pantalla estrecha',
    (t) async {
      await open(t, CreditBook(db));
      await tap(t, 'Plazos y equipo');
      expect(find.text('Lucía'), findsOneWidget);
      expect(find.text('Más de 30 días'), findsOneWidget);
      await tap(t, 'Plazos y equipo');
      await tap(t, 'Cliente privada · #12');
      expect(find.text('Cancelar código de Wallet'), findsOneWidget);
      expect(find.textContaining('Último abono'), findsOneWidget);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'Un abono repartido permite revertir solo la parte pendiente que indicó el servidor',
    (t) async {
      await open(t, CreditBook(db));
      await t.drag(find.byType(ListView), const Offset(0, -300));
      await t.pumpAndSettle();
      await tap(t, 'Cliente privada · #12');
      await t.drag(find.byType(ListView), const Offset(0, -450));
      await t.pumpAndSettle();
      await tap(t, 'Revertir el último abono');
      expect(find.textContaining('Movimiento #7'), findsOneWidget);
      expect(find.text('Saldo inicial'), findsWidgets);
      expect(find.textContaining('Ticket #-1'), findsNothing);
      expect(server.writes, isEmpty);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'Un saldo anterior requiere confirmar el importe y el vencimiento',
    (t) async {
      await open(t, CreditBook(db));
      await tap(t, 'Nuevo cliente');
      Future<void> type(String label, String value) async {
        final field = find.widgetWithText(TextFormField, label);
        await t.ensureVisible(field);
        await t.enterText(field, value);
        await t.pumpAndSettle();
      }

      await type('Nombre o apodo', 'María');
      await type('Límite de fiado', '30');
      await tap(t, 'Traer saldo anterior');
      await type('Saldo inicial', '31');
      expect(find.text('El saldo supera el límite de fiado.'), findsOneWidget);
      await type('Saldo inicial', '20.50');
      await type('Motivo', 'Libreta');
      await tap(t, 'Crear cuenta');
      expect(server.writes, isEmpty);
      await tap(t, 'Registrar saldo');
      expect(server.writes.single['data']['opening'], {
        'amount': 2050,
        'due': '2026-11-01',
        'note': 'Libreta',
      });
      expect(t.takeException(), isNull);
    },
  );

  Future<void> startSale(WidgetTester t) async {
    db = await PosSync.open(prefs, server, profile());
    db.add(db.products.single);
    await open(
      t,
      Scaffold(
        body: Builder(
          builder: (ctx) => TextButton(
            onPressed: () => showPointSheet<RecordMap>(
              ctx,
              builder: (_) => Payment(Till(db, null)),
            ),
            child: const Text('Iniciar cobro'),
          ),
        ),
      ),
    );
    await tap(t, 'Iniciar cobro');
  }

  testWidgets(
    'El cobro permite fiar sin anticipo y muestra el saldo de la venta confirmada',
    (t) async {
      await startSale(t);
      await tap(t, 'Vender fiado');
      await tap(t, 'Cliente privada · #12');
      await tap(t, 'Confirmar venta fiada');
      expect(find.text('Venta fiada confirmada'), findsOneWidget);
      await tap(t, 'Listo');
      expect(find.text('Iniciar cobro'), findsOneWidget);
      expect(db.cart, isEmpty);
      expect(server.writes.single['data']['received'], 0);
      expect(server.writes.single['data']['payments'], {'Efectivo': 0});
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'En 320 px el buscador de fiado deja el resultado a la vista con teclado',
    (t) async {
      server.secondAccount = true;
      await startSale(t);
      await tap(t, 'Vender fiado');
      final search = find.widgetWithText(
        TextFormField,
        'Buscar por nombre o número',
      );
      await t.enterText(search, 'maria per');
      t.view.viewInsets = const FakeViewPadding(bottom: 248);
      addTearDown(t.view.resetViewInsets);
      await t.pumpAndSettle();
      expect(find.text('Cliente privada · #12'), findsNothing);
      expect(find.text('María Pérez · #17').hitTestable(), findsOneWidget);
      await t.enterText(search, '#12');
      await t.pumpAndSettle();
      expect(find.text('Cliente privada · #12').hitTestable(), findsOneWidget);
      expect(server.writes, isEmpty);
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'Fiar el resto conserva el anticipo y pide confirmación antes de vender',
    (t) async {
      await startSale(t);
      t.view.physicalSize = const Size(360, 640);
      t.view.viewInsets = const FakeViewPadding(bottom: 284);
      addTearDown(t.view.resetViewInsets);
      await t.enterText(
        find.byKey(const ValueKey('Efectivo-Efectivo')),
        '4,25',
      );
      await t.pumpAndSettle();
      await t.tap(find.text(r'Fiar el resto · $5.75').hitTestable());
      t.view.resetViewInsets();
      await t.pumpAndSettle();
      await tap(t, 'Cliente privada · #12');
      expect(find.text('4.25'), findsOneWidget);
      expect(find.text(r'$5.75'), findsOneWidget);
      expect(server.writes, isEmpty);
      await tap(t, 'Confirmar venta fiada');
      expect(server.writes.single['data']['received'], 425);
      expect(server.writes.single['data']['payments'], {'Efectivo': 425});
      await tap(t, 'Listo');
      expect(db.cart, isEmpty);
      expect(t.takeException(), isNull);
    },
  );
}
