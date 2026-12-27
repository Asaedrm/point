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
              {'name': 'Caja A', 'open': false},
            ],
            'sales': [],
            'products': [],
            'changes': [],
            'lots': [],
            'promotions': [],
            'operations': {},
          },
        }),
      );
    }
    writes.add({'path': path, 'data': data});
    if (fail != null) throw PosFailure(fail!);
    final key = data!['requestId'];
    final answer = posted.putIfAbsent(key, () => {'id': 40 + posted.length});
    if (path == 'sales' && loseSale) {
      loseSale = false;
      throw const PosFailure(503);
    }
    return answer;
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
    server.fail = 401;
    await db.save();
    await db.pos!.sync();
    expect(db.pos!.locked, isTrue);
    expect(db.pos!.pending, 2);
    db.add(db.products.single);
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
