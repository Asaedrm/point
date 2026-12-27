import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/desktop_reader.dart';
import 'package:point/lan_link.dart';
import 'package:point/reader_link.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_test.dart' show TestCamera;
import 'pos_test.dart' show Server, profile;

class _SlowDesk implements LanChannel {
  @override
  String get session => 'a' * 32;
  @override
  String get branchName => 'Norte';
  @override
  String get box => 'Caja A';
  final catalog = Completer<LanData>();
  bool closed = false;
  @override
  Future<LanData> request(LanData data) => catalog.future;
  @override
  void close() => closed = true;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final platform = MobileScannerPlatform.instance;
  final suffix = "192.168.10.1:41922:${'a' * 64}:${'c' * 32}";
  late TestCamera camera;
  setUp(() {
    camera = TestCamera();
    MobileScannerPlatform.instance = camera;
    SharedPreferences.setMockInitialValues({});
  });
  tearDown(() async {
    MobileScannerPlatform.instance = platform;
    await camera.frames.close();
  });

  test('El QR elige el protocolo sin intercambiar las invitaciones', () async {
    final reader = PairCode.parseAny('point:1:$suffix')!;
    final lan = PairCode.parseAny('point:2:$suffix')!;
    expect(reader.isLan, isFalse);
    expect(lan.isLan, isTrue);
    expect(PairCode.parseAny('point:3:$suffix'), isNull);
    expect(
      PairCode.parseAny(
        'point:2:$suffix'.replaceFirst('192.168.10.1', '8.8.8.8'),
      ),
      isNull,
    );
    await expectLater(ReaderLink.connect(lan), throwsFormatException);
    await expectLater(
      LanLink.connect(reader, tenant: 'acme', branch: 'north'),
      throwsFormatException,
    );
  });
  testWidgets('El QR de turno sin sesión pide entrar antes de usar la red', (
    t,
  ) async {
    var attempts = 0;
    await t.pumpWidget(
      MaterialApp(
        home: DesktopReader(
          open: (_, {required tenant, required branch}) async {
            attempts++;
            throw StateError('No se esperaba una conexión.');
          },
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('Vincular con PC'), findsOneWidget);
    camera.scan('point:2:$suffix', qr: true);
    await t.pumpAndSettle();
    expect(attempts, 0);
    expect(
      find.textContaining('Inicia sesión en la misma sucursal'),
      findsOneWidget,
    );
    expect(find.byType(MobileScanner), findsOneWidget);
    expect(find.text('Cambiar de sucursal'), findsNothing);
  });

  testWidgets('Una respuesta de la PC no puede cerrar la pantalla de bloqueo', (
    t,
  ) async {
    final db = await PosSync.open(
      await SharedPreferences.getInstance(),
      Server(),
      profile(),
    );
    final nav = GlobalKey<NavigatorState>();
    final desk = _SlowDesk();
    await t.pumpWidget(
      MaterialApp(
        navigatorKey: nav,
        home: DesktopReader(
          db: db,
          invitation: PairCode.parseAny('point:2:$suffix'),
          open: (_, {required tenant, required branch}) async => desk,
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(db.shop['lanActive'], isTrue);
    nav.currentState!.push<void>(
      MaterialPageRoute(
        builder: (_) => const Scaffold(body: Text('Bloqueado')),
      ),
    );
    await t.pumpAndSettle();
    desk.catalog.complete({'ok': true, 'products': [], 'version': 1});
    await t.pumpAndSettle();
    expect(find.text('Bloqueado'), findsOneWidget);
    expect(desk.closed, isTrue);
    nav.currentState!.pop();
    await t.pumpAndSettle();
    expect(find.textContaining('Genera otro QR'), findsOneWidget);
  });
}
