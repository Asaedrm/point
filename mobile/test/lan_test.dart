import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/lan_link.dart';
import 'package:point/lan_register.dart';
import 'package:point/desktop_reader.dart';
import 'package:point/sales.dart';
import 'package:point/sheets.dart';
import 'package:point/theme.dart';
import 'package:point/main.dart';
import 'package:point/reader_link.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show TestCamera;
import 'pos_test.dart' show Server, profile;

class _Host implements LanChannel {
  @override
  String session = 'abcd' * 8;
  @override
  String box = 'Caja 01';
  @override
  String branchName = 'Norte';
  final requests = <RecordMap>[];
  Completer<void>? reply;
  Completer<void>? stockCheck;
  bool fail = false;
  bool reject = false;
  int stock = 3;
  final saved = <String, RecordMap>{};
  List<RecordMap> get products => [
    {
      'id': 1,
      'name': 'Leche',
      'code': '7501000000012',
      'price': 1000,
      'stock': stock,
      'tiers': [
        {'min': 2, 'price': 900},
        {'min': 3, 'price': 800},
      ],
    },
  ];

  @override
  Future<RecordMap> request(RecordMap data) async {
    if (data['type'] == 'state') {
      await stockCheck?.future;
      return {'ok': true, 'products': products, 'version': saved.length};
    }
    requests.add(data);
    if (reject) return {'ok': false, 'message': 'No hay existencias.'};
    final sale = saved.putIfAbsent(data['requestId'], () {
      final line = data['lines'][0];
      stock -= line['qty'] as int;
      return {
        'requestId': data['requestId'],
        'seq': saved.length + 1,
        'ref': 'PT1${'A' * 32}',
        'box': box,
        'at': 1900000000000,
        'received': data['received'],
        'total': line['price'] * line['qty'],
        'lines': [
          <String, dynamic>{'name': 'Leche', ...line},
        ],
      };
    });
    await reply?.future;
    if (fail) throw const SocketException('No hay respuesta');
    return {
      'ok': true,
      'sale': sale,
      'products': products,
      'version': saved.length,
    };
  }

  @override
  void close() {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Store db;
  late _Host host;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    db = await PosSync.open(
      await SharedPreferences.getInstance(),
      Server(),
      profile(),
    );
    host = _Host();
  });
  final qr = "point:2:192.168.1.5:4021:${'a' * 64}:${'b' * 32}";
  test('La caja local y el lector usan invitaciones distintas', () {
    expect(PairCode.parse(qr), isNull);
    expect(PairCode.parseLan(qr), isNotNull);
    expect(
      PairCode.parseLan(qr.replaceFirst('192.168.1.5', '8.8.8.8')),
      isNull,
    );
    expect(PairCode.parseLan(qr.replaceFirst('point:2', 'point:1')), isNull);
  });
  test('La vinculación distingue negocio, sucursal y sesión inválida', () {
    void validate(LanData overrides) => LanLink.validateHello(
      {
        'tenant': 'acme',
        'branch': 'north',
        'session': host.session,
        'box': host.box,
        'branchName': host.branchName,
        ...overrides,
      },
      tenant: 'acme',
      branch: 'north',
    );

    expect(() => validate({}), returnsNormally);
    expect(
      () => validate({'tenant': 'otro', 'branch': 'south'}),
      throwsA(
        isA<LanScopeMismatch>().having((e) => e.branch, 'branch', isNull),
      ),
    );
    expect(
      () => validate({'branch': 'south'}),
      throwsA(
        isA<LanScopeMismatch>().having((e) => e.branch, 'branch', 'south'),
      ),
    );
    expect(() => validate({'session': 'inválida'}), throwsFormatException);
    expect(() => validate({'session': 42}), throwsFormatException);
  });
  test('Antes de vincular exige sesión sin cambios pendientes', () {
    db.toggleTill(0);
    expect(() => LanRegister(db, host), throwsStateError);
    expect(host.requests, isEmpty);
  });
  test(
    'El host es la única caja y cada ticket confirmado usa la mejor promoción',
    () async {
      final desk = LanRegister(db, host);
      await desk.start();
      expect(() => db.sell('Efectivo', 1000), throwsStateError);
      desk.change(1, 3);
      expect(desk.amount, 2400);
      await expectLater(desk.pay(2200), throwsStateError);
      final sale = await desk.pay(2500);
      expect(sale['total'], 2400);
      expect(host.stock, 0);
      expect(db.history, isEmpty);
      expect(db.pos!.pending, 0);
      expect(desk.history.single, sale);
      expect(desk.cart, isEmpty);
      expect(() => desk.change(1, 1), throwsStateError);
    },
  );
  test(
    'Tras una caída se reintenta la misma venta solo en el turno original',
    () async {
      final desk = LanRegister(db, host);
      await desk.start();
      desk.change(1, 2);
      host.fail = true;
      await expectLater(desk.pay(2000), throwsA(isA<SocketException>()));
      expect(host.stock, 1);
      expect(desk.history, isEmpty);
      expect(LanRegister.unresolved(db.pos!), isTrue);
      await db.prefs.reload();
      final second = _Host()..session = 'b' * 32;
      final changed = LanRegister(db, second);
      await changed.start();
      await expectLater(changed.retry(), throwsStateError);
      expect(second.requests, isEmpty);
      final restored = LanRegister(db, host);
      await restored.start();
      host.fail = false;
      await restored.retry();
      expect(host.requests[0], host.requests[1]);
      expect(host.stock, 1);
      expect(restored.history, hasLength(1));
      expect(LanRegister.unresolved(db.pos!), isFalse);
    },
  );
  test(
    'Un rechazo explícito conserva el ticket y no crea una venta local',
    () async {
      final desk = LanRegister(db, host);
      await desk.start();
      desk.change(1, 2);
      host.reject = true;
      await expectLater(desk.pay(2000), throwsStateError);
      expect(desk.cart, {1: 2});
      expect(desk.pending, isNull);
      expect(desk.history, isEmpty);
      expect(db.pos!.pending, 0);
      host.stock = 1;
      await desk.poll();
      expect(desk.available, isFalse);
    },
  );
  test('Un turno que se cierra durante el reintento conserva la solicitud hasta conciliar', () async {
    final till = LanRegister(db, host);
    await till.start();
    till.change(1, 1);
    host.fail = true;
    await expectLater(till.pay(1200), throwsA(isA<SocketException>()));
    host.fail = false;
    host.reject = true;
    await expectLater(till.retry(), throwsStateError);
    final id = host.requests.first['requestId'];
    expect(LanRegister.outstanding(db.pos!)?['requestId'], id);
    expect(host.stock, 2);
    await expectLater(LanRegister.reconcileClosed(db, id), throwsStateError);
    await db.pos!.refresh();
    expect(db.shop['lanActive'], isFalse);
    expect(LanRegister.unresolved(db.pos!), isTrue);
    await expectLater(
      LanRegister.reconcileClosed(db, 'otro'),
      throwsStateError,
    );
    await LanRegister.reconcileClosed(db, id);
    expect(LanRegister.unresolved(db.pos!), isFalse);
    expect(db.history, isEmpty);
    expect(db.pos!.pending, 0);
    expect(host.requests, hasLength(2));
  });
  test('Sin internet se vende por LAN y no se reabre la caja normal con datos viejos', () async {
    db.pos!.failure = 503;
    final till = LanRegister(db, host);
    await till.start();
    till.change(1, 1);
    final receipt = await till.pay(1500);
    expect(receipt['total'], 1000);
    expect(db.shop['lanActive'], isTrue);
    expect(db.pos!.pending, 0);
    expect(db.history, isEmpty);
    expect(() => db.sell('Efectivo', 1000), throwsStateError);
  });
  testWidgets('La venta normal queda bloqueada hasta confirmar cierre remoto', (
    t,
  ) async {
    db = await PosSync.open(db.prefs, Server(), profile());
    db.shop['lanActive'] = true;
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    expect(find.text('Vender'), findsOneWidget);
    expect(find.text('Vincular con PC'), findsOneWidget);
    await t.tap(find.text('Vender'));
    await t.pumpAndSettle();
    expect(find.byType(SaleDesk), findsOneWidget);
    expect(find.text('Vincular con PC'), findsOneWidget);
    expect(find.text('Cobrar'), findsNothing);
    expect(find.text('Abrir caja'), findsNothing);
    await t.tap(find.text('Inventario'));
    await t.pumpAndSettle();
    expect(find.text('Producto'), findsNothing);
    expect(find.byTooltip('Herramientas de inventario'), findsNothing);
    await t.tap(find.byTooltip('Actualizar y reintentar'));
    await t.pumpAndSettle();
    expect(find.text('Vender'), findsOneWidget);
  });

  TestCamera installCamera() {
    final previous = MobileScannerPlatform.instance;
    final camera = TestCamera();
    MobileScannerPlatform.instance = camera;
    addTearDown(() async {
      MobileScannerPlatform.instance = previous;
      await camera.frames.close();
    });
    return camera;
  }

  testWidgets('Un QR de otra sucursal autorizada permite cambiar de sucursal', (
    t,
  ) async {
    final camera = installCamera();
    final navigator = GlobalKey<NavigatorState>();
    await t.pumpWidget(
      MaterialApp(navigatorKey: navigator, home: const SizedBox()),
    );
    final change = navigator.currentState!.push<Object?>(
      MaterialPageRoute<Object?>(
        builder: (_) => DesktopReader(
          db: db,
          canChangeBranch: true,
          open: (code, {required tenant, required branch}) async {
            throw const LanScopeMismatch('south');
          },
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('Sucursal actual · Norte'), findsOneWidget);
    camera.scan(qr, qr: true);
    await t.pumpAndSettle();
    expect(find.textContaining('La computadora está en Sur.'), findsOneWidget);
    expect(db.pos!.api.branch, 'north');
    expect(db.shop['lanActive'], isNot(true));
    await t.tap(find.text('Cambiar de sucursal'));
    await t.pumpAndSettle();
    expect(await change, isTrue);
  });
  Future<void> tap(WidgetTester t, String text) async {
    final target = find.text(text).last;
    await t.ensureVisible(target);
    await t.tap(target);
    await t.pumpAndSettle();
  }

  Future<TestCamera> linked(WidgetTester t, {bool local = true}) async {
    t.view.physicalSize = const Size(360, 760);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final camera = installCamera();
    db = await PosSync.open(db.prefs, Server(), profile());
    db.shop['lanActive'] = local;
    await t.pumpWidget(
      PointAppearance(
        prefs: db.prefs,
        home: Home(
          db,
          open: (code, {required tenant, required branch}) async {
            expect(tenant, 'acme');
            expect(branch, 'north');
            expect(code.isLan, isTrue);
            return host;
          },
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('Vincular con PC'), findsOneWidget);
    expect(find.byTooltip('Lector PC'), findsNothing);
    await tap(t, 'Vincular con PC');
    camera.scan(qr, qr: true);
    await t.pumpAndSettle();
    expect(
      find.byType(DesktopReader),
      findsNothing,
      reason: t
          .widgetList<Text>(find.byType(Text))
          .map((e) => e.data)
          .join(' / '),
    );
    expect(find.byType(SaleDesk), findsOneWidget);
    expect(find.text('PC vinculada'), findsOneWidget);
    expect(find.text('Venta exprés'), findsOneWidget);
    expect(find.text('Catálogo'), findsOneWidget);
    expect(find.text('Cobrar'), findsOneWidget);
    expect(find.text('Historial'), findsOneWidget);
    return camera;
  }

  testWidgets('Una sola caja al escanear, cobrar y consultar ventas a 360 px', (
    t,
  ) async {
    final camera = await linked(t, local: false);
    camera.scan('7501000000012');
    await t.pumpAndSettle();
    expect(find.text('Leche'), findsOneWidget);
    await tap(t, 'Cobrar');
    expect(find.byType(Payment), findsOneWidget);
    expect(find.text('Apartar'), findsNothing);
    expect(find.text('Asignar por celular'), findsNothing);
    expect(find.text('Exacto'), findsOneWidget);
    expect(host.requests, isEmpty);
    await t.enterText(find.byType(TextField), '12');
    await t.pumpAndSettle();
    expect(find.text(r'Cambio $2.00'), findsOneWidget);
    host.reply = Completer<void>();
    await tap(t, 'Confirmar cobro');
    expect(find.text('Confirmando cobro…'), findsOneWidget);
    expect(find.text('Cobro sin confirmar'), findsNothing);
    expect(find.byType(SaleDesk), findsOneWidget);
    expect(LanRegister.unresolved(db.pos!), isTrue);
    host.reply!.complete();
    await t.pumpAndSettle();
    expect(find.textContaining('Venta confirmada'), findsOneWidget);
    expect(host.requests.single['received'], 1200);
    expect(db.history, isEmpty);
    expect(db.cart, isEmpty);
    expect(db.pos!.pending, 0);
    await tap(t, 'Historial');
    expect(find.text('#1 · Efectivo'), findsOneWidget);
    expect(find.text('Devolver o cambiar con QR'), findsNothing);
    await tap(t, '#1 · Efectivo');
    expect(find.text(r'Cambio $2.00'), findsOneWidget);
    await tap(t, 'Listo');
    await tap(t, 'Inventario');
    expect(find.textContaining('2 uds.'), findsOneWidget);
    expect(find.text('Producto'), findsNothing);
    await tap(t, 'Más');
    expect(find.text('Sucursal y caja'), findsOneWidget);
    expect(find.text('Apartados'), findsNothing);
    await tap(t, 'Vender');
    await tap(t, 'Desconectar PC');
    await tap(t, 'Desconectar');
    expect(db.shop['lanActive'], isFalse);
    expect(find.text('Vincular con PC'), findsOneWidget);
    expect(find.text('Abrir caja'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('Catálogo, descuentos por cantidad y stock de la PC en tablet', (
    t,
  ) async {
    await linked(t);
    t.view.physicalSize = const Size(960, 680);
    await t.pumpAndSettle();
    await tap(t, 'Catálogo');
    expect(find.byType(GridView), findsOneWidget);
    await tap(t, 'Leche');
    await t.tap(find.byTooltip('Agregar unidad'));
    await t.pumpAndSettle();
    expect(find.text(r'$18.00'), findsWidgets);
    expect(find.text('Cotizar'), findsNothing);
    await tap(t, 'Resumen');
    await tap(t, 'Continuar');
    expect(find.text('Ticket · 2 uds.'), findsOneWidget);
    host.stock = 1;
    await t.tap(find.byTooltip('Actualizar y reintentar'));
    await t.pumpAndSettle();
    expect(find.text('Stock insuficiente'), findsOneWidget);
    await tap(t, 'Cobrar');
    expect(find.textContaining('Revisa el stock'), findsOneWidget);
    expect(
      t
          .widget<FilledButton>(
            find.ancestor(
              of: find.text('Confirmar cobro'),
              matching: find.byType(FilledButton),
            ),
          )
          .onPressed,
      isNull,
    );
    await t.tap(find.byTooltip('Volver al ticket'));
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Quitar unidad'));
    await t.pumpAndSettle();
    await tap(t, 'Cobrar');
    await tap(t, 'Confirmar cobro');
    expect(host.requests.single['received'], 1000);
    expect(db.history, isEmpty);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets(
    'Una confirmación perdida bloquea otra venta y recupera el mismo ticket',
    (t) async {
      final camera = await linked(t);
      camera.scan('7501000000012');
      await t.pumpAndSettle();
      host.fail = true;
      await tap(t, 'Cobrar');
      await tap(t, 'Confirmar cobro');
      expect(find.text('Cobro sin confirmar'), findsOneWidget);
      expect(find.text('Vincular con PC'), findsOneWidget);
      expect(find.text('Cobrar'), findsNothing);
      host.fail = false;
      await tap(t, 'Vincular con PC');
      camera.scan(qr, qr: true);
      await t.pumpAndSettle();
      await tap(t, 'Confirmar solicitud original');
      expect(find.text('Venta confirmada por la caja'), findsOneWidget);
      expect(host.requests[0], host.requests[1]);
      expect(host.stock, 2);
      expect(db.pos!.pending, 0);
      await tap(t, 'Listo');
      expect(find.text('Venta exprés'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'Si la PC cae durante la consulta de stock, no se abre el cobro',
    (t) async {
      final camera = await linked(t);
      camera.scan('7501000000012');
      await t.pumpAndSettle();
      host.stockCheck = Completer<void>();
      await t.tap(find.byTooltip('Actualizar y reintentar'));
      await t.pump();
      await tap(t, 'Cobrar');
      expect(find.byType(Payment), findsNothing);
      host.stockCheck!.completeError(const SocketException('Desconectado'));
      await t.pumpAndSettle();
      expect(find.byType(Payment), findsNothing);
      expect(find.text('Vincular con PC'), findsOneWidget);
      expect(host.requests, isEmpty);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets('El reintento confirmado no cubre la pantalla de bloqueo', (
    t,
  ) async {
    final camera = await linked(t);
    camera.scan('7501000000012');
    await t.pumpAndSettle();
    host.fail = true;
    await tap(t, 'Cobrar');
    await tap(t, 'Confirmar cobro');
    host.fail = false;
    await tap(t, 'Vincular con PC');
    camera.scan(qr, qr: true);
    await t.pumpAndSettle();
    host.reply = Completer<void>();
    await tap(t, 'Confirmar solicitud original');
    final nav = t.state<NavigatorState>(find.byType(Navigator));
    unawaited(
      nav.push(
        MaterialPageRoute<void>(
          builder: (_) => const Scaffold(body: Text('Bloqueado')),
        ),
      ),
    );
    await t.pumpAndSettle();
    host.reply!.complete();
    await t.pumpAndSettle();
    expect(find.text('Bloqueado'), findsOneWidget);
    expect(find.text('Venta confirmada por la caja'), findsNothing);
    nav.pop();
    await t.pumpAndSettle();
    await tap(t, 'Historial');
    expect(find.text('#1 · Efectivo'), findsOneWidget);
    expect(host.stock, 2);
    await t.pumpWidget(const SizedBox());
  });
}
