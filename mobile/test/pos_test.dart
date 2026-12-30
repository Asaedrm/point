import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show TestCamera;

RecordMap profile([String role = 'owner']) => {
  'name': 'Alba',
  'scope': {'user': 'user1', 'tenant': 'acme', 'role': role, 'branch': 'north'},
  'branches': [
    <String, dynamic>{'name': 'Norte', 'id': 'north'},
    if (role == 'owner') <String, dynamic>{'name': 'Sur', 'id': 'south'},
  ],
};

class Server extends PosApi {
  Server()
    : super(
        'https://point.example',
        branch: 'north',
        session: 'secret-session',
      );
  final writes = <RecordMap>[];
  final posted = <String, RecordMap>{};
  int? fail;
  bool loseSale = false;
  bool logout = false;
  String role = 'owner';
  List<RecordMap>? branches;
  List<RecordMap>? availableProducts;
  @override
  PosApi select(String id) => this;
  @override
  Future<PosApi> login(
    RecordMap data, {
    bool register = false,
    bool remember = false,
  }) async => this;
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'identity' && data?['action'] == 'config') {
      return {'verification': true};
    }
    if (path == 'me') {
      return {...profile(role), if (branches != null) 'branches': branches};
    }
    if (path == 'logout') {
      logout = true;
      return {'ok': true};
    }
    if (path.startsWith('snapshot')) {
      return jsonDecode(
        jsonEncode({
          'cursor': 7,
          'branch': {
            'name': 'Norte',
            'remoteId': 'north',
            'boxes': [
              {
                'name': 'Caja A',
                'open': availableProducts != null,
                if (availableProducts != null) 'shiftId': 'shift-0001',
              },
            ],
            'sales': [],
            'products': availableProducts ?? [],
            'changes': [],
            'lots': [],
            'promotions': [],
            'operations': {},
          },
        }),
      );
    }
    if (path.startsWith('insights?')) throw const PosFailure(503);
    writes.add({'path': path, 'data': data});
    if (fail != null) throw PosFailure(fail!);
    final key = data!['requestId'];
    final answer = posted.putIfAbsent(key, () {
      final id = 40 + posted.length;
      if (path == 'tills') {
        final opening = data['action'] == 'open';
        return {
          'name': data['box'],
          'open': opening,
          'shiftId': data['shiftId'],
          if (opening) 'float': data['amount'] else 'count': data['amount'],
        };
      }
      if (path == 'sales') {
        final payments = Map<String, int>.from(data['payments']);
        return {
          'id': id,
          'ref': data['ref'],
          'box': data['box'],
          'lines': data['lines'],
          'total': payments.values.reduce((a, b) => a + b),
          'received': data['received'],
          'payments': payments,
          'paymentRef': ?data['paymentRef'],
          'orderId': ?data['orderId'],
        };
      }
      if (path == 'refunds') {
        return {
          'sale': <String, dynamic>{'ref': data['ref']},
          'refund': <String, dynamic>{
            'box': data['box'],
            'lines': data['lines'],
            if (data['replacement'] != null) 'replacement': id,
          },
          if (data['replacement'] != null)
            'replacement': <String, dynamic>{
              'id': id,
              'ref': data['replacementRef'],
              'box': data['box'],
              'lines': data['replacement'],
            },
        };
      }
      return {'id': id};
    });
    if (path == 'sales' && loseSale) {
      loseSale = false;
      throw const PosFailure(503);
    }
    return answer;
  }
}

class _WrongReceipt extends Server {
  String? wrong;
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    final receipt = await super.request(path, data);
    if (path == 'sales') {
      if (wrong == 'ref') return {...receipt, 'ref': 'otro'};
      if (wrong == 'total') return {...receipt, 'total': 5000};
      if (wrong == 'lines') return {...receipt, 'lines': []};
    }
    if (path == 'refunds' && wrong == 'refund') {
      return {
        ...receipt,
        'refund': <String, dynamic>{
          ...receipt['refund'],
          'lines': [
            <String, dynamic>{...data!['lines'][0], 'qty': 2},
          ],
        },
      };
    }
    if (path == 'refunds' && wrong == 'replacement') {
      return {
        ...receipt,
        'replacement': <String, dynamic>{
          ...receipt['replacement'],
          'ref': 'otro',
        },
      };
    }
    return receipt;
  }
}

class _SlowServer extends Server {
  final waiting = Completer<void>(), resume = Completer<void>();
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path.startsWith('snapshot?')) {
      waiting.complete();
      await resume.future;
    }
    return super.request(path, data);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Server server;
  late SharedPreferences prefs;
  const product = <String, dynamic>{
    'name': 'Pan',
    'category': 'Básicos',
    'price': 1000,
    'stock': 5,
    'cost': 300,
    'min': 1,
    'code': '8000',
  };
  setUp(() async {
    SharedPreferences.setMockInitialValues({Store.key: 'datos demo'});
    prefs = await SharedPreferences.getInstance();
    server = Server();
  });
  test('POS exige TLS o loopback y no admite credenciales en la URL', () {
    for (final bad in [
      'http://192.168.1.50',
      'http://127.0.0.1.example',
      'https://pwd@example.com',
      'https://example.com/path',
    ]) {
      expect(() => PosApi(bad), throwsFormatException);
    }
    expect(PosApi('http://127.0.0.1:4303').origin.port, 4303);
  });
  test(
    'El apartado envía el saldo revisado antes de abonar, liquidar o cancelar',
    () async {
      server.availableProducts = [
        {...product, 'id': 41, 'version': 1},
      ];
      final db = await PosSync.open(prefs, server, profile());
      db.add(db.products.single);
      final order = db.reserve(100, today());
      db.addAdvance(order, 200);
      db.completeLayaway(order);
      db.add(db.products.single);
      db.cancelLayaway(db.reserve(150, today()));
      final commands = db.pos!.queue.where((op) => op['path'] == 'layaways');
      expect(commands.map((op) => op['body']['expectedPaid']), [
        null,
        100,
        300,
        null,
        150,
      ]);
      expect(server.writes, isEmpty);
    },
  );
  test(
    'Recupera el ticket al reiniciar sin mezclar cuentas ni Wallet',
    () async {
      final db = await PosSync.open(prefs, server, profile());
      db.toggleTill(0);
      db.editProduct(null, product);
      db.editProduct(null, {...product, 'code': '8001', 'name': 'Leche'});
      db.chooseWallet({'token': 'private-buyer'});
      db.add(db.products.last);
      db.add(db.products.first);
      db.add(db.products.first);
      await db.pos!.saveCart();
      expect(server.writes, isEmpty);
      expect(prefs.getString(db.pos!.key), isNot(contains('private-buyer')));
      await prefs.reload();
      final other = await PosSync.open(prefs, server, profile('cashier'));
      expect(other.cart, isEmpty);
      server.availableProducts = [
        {...product, 'id': 42, 'name': 'Leche', 'code': '8001', 'version': 1},
        {...product, 'id': 41, 'price': 1100, 'version': 2},
      ];
      final restored = await PosSync.open(prefs, server, profile());
      expect(restored.pos!.recoveredCart, isTrue);
      expect(restored.wallet, isNull);
      expect(restored.cart.keys, [41, 42]);
      expect(restored.cart, {41: 1, 42: 2});
      expect(restored.lines.map((l) => l['name']), ['Pan', 'Leche']);
      expect(restored.history, isEmpty);
      expect(total(restored.lines), 3100);
      restored.sell('Efectivo', 3100);
      server.fail = 503;
      await restored.save();
      await restored.pos!.sync();
      await prefs.reload();
      final sold = await PosSync.open(prefs, server, profile());
      expect(sold.cart, isEmpty);
      expect(sold.pos!.pending, 1);
      expect(sold.history.single['total'], 3100);
    },
  );
  test(
    'Un producto retirado no desaparece del ticket ni puede cobrarse',
    () async {
      final db = await PosSync.open(prefs, server, profile());
      db.toggleTill(0);
      db.editProduct(null, product);
      db.add(db.products.single);
      await db.pos!.saveCart();
      final restored = await PosSync.open(prefs, server, profile());
      expect(restored.cart, db.cart);
      expect(restored.pos!.recoveryIssue, isNotNull);
      expect(() => restored.sell('Efectivo', 1000), throwsStateError);
      expect(restored.history, isEmpty);
      restored.cart.clear();
      await restored.pos!.refresh();
      expect(restored.pos!.recoveryIssue, isNull);
      expect(restored.products, isEmpty);
    },
  );
  test('Una actualización tardía no reemplaza una venta ya enviada', () async {
    final slow = _SlowServer();
    final db = await PosSync.open(prefs, slow, profile());
    final refresh = db.pos!.refresh();
    await slow.waiting.future;
    db.toggleTill(0);
    db.editProduct(null, product);
    db.add(db.products.single);
    db.sell('Efectivo', 1000);
    await db.save();
    await db.pos!.sync();
    expect(db.pos!.pending, 0);
    slow.resume.complete();
    await refresh;
    expect(db.history.single['total'], 1000);
    expect(db.products.single['stock'], 4);
  });
  test(
    'Un 200 equivocado no confirma la venta ni el cambio posterior',
    () async {
      final api = _WrongReceipt()..wrong = 'ref';
      final db = await PosSync.open(prefs, api, profile());
      db.toggleTill(0);
      db.editProduct(null, product);
      final item = db.products.single;
      db.add(item);
      final sale = db.sell('Efectivo', 1500);
      db.exchange(sale, {item['id']: 1}, {item['id']: 1});
      await db.save();
      final pos = db.pos!;
      await pos.sync();
      expect(pos.pending, 2);
      expect(pos.failure, 502);
      expect(pos.error, contains('sin volver a cobrar'));
      final request = api.writes.last['data'];
      for (final wrong in ['total', 'lines']) {
        api.wrong = wrong;
        await pos.sync();
        expect(api.writes.last['path'], 'sales');
        expect(api.writes.last['data'], request);
        expect(pos.pending, 2);
      }
      api.wrong = 'refund';
      await pos.sync();
      expect(pos.pending, 1);
      expect(pos.error, contains('sin repetir'));
      final refund = api.writes.last['data'];
      expect(refund['expectedCredited'], 0);
      expect(api.writes.last['path'], 'refunds');
      api.wrong = 'replacement';
      await pos.sync();
      expect(pos.pending, 1);
      expect(api.writes.last['data'], refund);
      api.wrong = null;
      await pos.sync();
      expect(pos.pending, 0);
      expect(api.writes.last['data'], refund);
      expect(api.posted, hasLength(4));
    },
  );
  test('Sin fixtures. Se guarda antes de enviar y se reanuda tras perder el acuse de una venta', () async {
    final db = await PosSync.open(prefs, server, profile());
    expect(db.products, isEmpty);
    expect(db.demo.single, isEmpty);
    expect(db.till, 'Caja A');
    db.toggleTill(100);
    db.editProduct(null, product);
    db.add(db.products.single);
    final sale = db.sell('Efectivo', 1000);
    db.refund(sale);
    expect(server.writes, isEmpty);
    expect(db.pos!.pending, 4);
    server.loseSale = true;
    expect(await db.save(), isTrue);
    await db.pos!.sync();
    expect(db.pos!.pending, 2);
    expect(db.pos!.failure, 503);
    final stored = prefs.getString(db.pos!.key)!;
    expect(stored, isNot(contains('secret-session')));
    expect(prefs.getString(Store.key), 'datos demo');
    expect(prefs.containsKey('point.wallet.shop'), isFalse);
    final sent = server.writes.last['data'];
    expect(sent['lines'][0]['id'], 41);
    expect(sent['ref'], db.reference(sale));
    await db.pos!.stop();
    await prefs.reload();
    final restored = await PosSync.open(prefs, server, profile());
    expect(restored.pos!.pending, 0);
    expect(server.posted.length, 4);
    expect(server.writes[3]['data'], sent);
    expect(server.writes.last['data']['ref'], sent['ref']);
    expect(server.writes.last['data']['lines'][0]['id'], 41);
  });
  test(
    'Dos devoluciones parciales conservan el abono previo al sincronizar',
    () async {
      final db = await PosSync.open(prefs, server, profile());
      db.toggleTill(0);
      db.editProduct(null, product);
      final item = db.products.single;
      db.add(item);
      db.add(item);
      final sale = db.sell('Efectivo', 2000);
      db.refund(sale, {item['id']: 1});
      db.refund(sale);
      await db.save();
      await db.pos!.sync();
      expect(db.pos!.pending, 0);
      expect(
        server.writes
            .where((entry) => entry['path'] == 'refunds')
            .map((entry) => entry['data']['expectedCredited']),
        [0, 1000],
      );
    },
  );
  test('Un conflicto bloquea la cadena y no se mezcla con otro rol', () async {
    final db = await PosSync.open(prefs, server, profile());
    db.toggleTill(0);
    db.editProduct(null, product);
    server.fail = 409;
    await db.save();
    await db.pos!.sync();
    await db.pos!.refresh();
    expect(db.pos!.pending, 2);
    expect(db.pos!.failure, 409);
    expect(db.products.single['name'], 'Pan');
    expect(server.writes.every((v) => v['path'] == 'tills'), isTrue);
    final cashier = await PosSync.open(prefs, server, profile('cashier'));
    expect(cashier.pos!.pending, 0);
    expect(cashier.canManage, isFalse);
    expect(() => cashier.switchOperator(1), throwsStateError);
    expect(() => cashier.toggleTill(0), throwsStateError);
    expect(() => cashier.editProduct(null, product), throwsStateError);
    expect(cashier.products, isEmpty);
    expect(cashier.pos!.key, isNot(db.pos!.key));
    await db.pos!.discardRejected();
    expect(db.pos!.pending, 0);
    expect(db.products, isEmpty);
    expect(db.open, isFalse);
    expect(
      PosSync.open(prefs, server, profile('guest')),
      throwsA(isA<PosFailure>()),
    );
  });
  test('No se aceptan permisos vencidos ni operaciones posteriores a una revocación', () async {
    final stale = PosApi('https://point.example', expires: 1).select('north');
    expect(stale.expired, isTrue);
    await expectLater(
      PosSync.open(prefs, stale, profile()),
      throwsA(isA<PosFailure>()),
    );
    final db = await PosSync.open(prefs, server, profile());
    db.toggleTill(0);
    db.editProduct(null, product);
    db.add(db.products.single);
    server.fail = 401;
    await db.save();
    await db.pos!.sync();
    expect(db.pos!.locked, isTrue);
    expect(db.pos!.pending, 2);
    expect(() => db.add(db.products.single), throwsStateError);
    expect(() => db.sell('Efectivo', 1000), throwsStateError);
    expect(db.history, isEmpty);
    expect(db.products.single['stock'], 5);
  });
  Future<void> login(WidgetTester t) async {
    await t.pumpWidget(MaterialApp(home: PosGate(prefs, api: server)));
    await t.enterText(find.byType(TextFormField).at(0), 'acme');
    await t.enterText(find.byType(TextFormField).at(1), 'ana');
    await t.enterText(find.byType(TextFormField).at(2), 'test-password-only');
    await t.tap(find.text('Entrar'));
    await t.pumpAndSettle();
  }

  testWidgets('El dueño ve sucursales nuevas sin cerrar sesión', (t) async {
    const north = {'id': 'north', 'name': 'Norte'};
    const lan = {'id': 'lan', 'name': 'Pruebas LAN'};
    server.branches = [north];
    await login(t);
    expect(find.text('Norte'), findsOneWidget);
    expect(find.text('Elige una sucursal'), findsNothing);
    server.branches = [north, lan];
    await t.tap(find.text('Caja A · Cerrada'));
    await t.pumpAndSettle();
    final switchBranch = find.text('Cambiar de sucursal');
    await t.ensureVisible(switchBranch);
    await t.tap(switchBranch);
    await t.pumpAndSettle();
    expect(find.text('Elige una sucursal'), findsOneWidget);
    expect(find.text('Norte'), findsOneWidget);
    expect(find.text('Pruebas LAN'), findsOneWidget);
    expect(find.text('Actualizar sucursales'), findsOneWidget);
    server.branches = [
      north,
      lan,
      {'id': 'south', 'name': 'Sur'},
    ];
    await t.tap(find.text('Actualizar sucursales'));
    await t.pumpAndSettle();
    expect(find.text('Sur'), findsOneWidget);
    expect(server.logout, isFalse);
    expect(server.writes, isEmpty);
  });
  testWidgets('Un cajero no puede cambiar de sucursal', (t) async {
    final platform = MobileScannerPlatform.instance;
    final camera = TestCamera();
    MobileScannerPlatform.instance = camera;
    addTearDown(() async {
      MobileScannerPlatform.instance = platform;
      await camera.frames.close();
    });
    server.role = 'cashier';
    await login(t);
    await t.tap(find.text('Caja A · Cerrada'));
    await t.pumpAndSettle();
    expect(find.text('Cambiar contraseña'), findsOneWidget);
    expect(find.text('Cambiar de sucursal'), findsNothing);
    expect(find.text('Actualizar sucursales'), findsNothing);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('Login, sucursal, caja vacía y cierre de sesión', (t) async {
    await login(t);
    await t.tap(find.text('Norte'));
    await t.pumpAndSettle();
    expect(find.text('Sincronizado'), findsOneWidget);
    await t.tap(find.text('Caja A · Cerrada'));
    await t.pumpAndSettle();
    await t.tap(find.text('Abrir Caja A'));
    await t.pumpAndSettle();
    expect(server.writes.single['path'], 'tills');
    expect(find.text('Caja A · Abierta'), findsOneWidget);
    await t.tap(find.text('Inventario'));
    await t.pumpAndSettle();
    expect(find.text('No hay coincidencias'), findsOneWidget);
    await t.tap(find.byTooltip('Cerrar sesión'));
    await t.pumpAndSettle();
    expect(server.logout, isTrue);
    expect(find.text('Entrar'), findsOneWidget);
    expect(prefs.getKeys(), {Store.key});
  });
}
