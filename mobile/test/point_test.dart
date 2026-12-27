import 'dart:async';
import 'dart:io';

import 'package:point/poster.dart';

import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/main.dart';
import 'package:point/reader_link.dart';
import 'package:point/scan_view.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:point/store.dart';
import 'package:point/wallet.dart';
import 'package:shared_preferences/shared_preferences.dart';

class MockWallet extends WalletApi {
  final deliveries = <RecordMap>[];
  bool offline = false;
  static const code = 'PW10123456789ABCDEF1234';
  @override
  Future<RecordMap?> post(String path, RecordMap body) async {
    if (offline) throw const HttpException('Sin conexión');
    if (path == 'info') return {'url': 'http://127.0.0.1:4203/'};
    if (path == 'resolve') {
      if (body['value'] != code && phoneKey(body['value']) != '525512345678') {
        return null;
      }
      return {'label': 'Wallet · ABCD', 'token': body['merchant']};
    }
    if (path == 'deliver') deliveries.add(body);
    return {'ok': true};
  }
}

class TestCamera extends MobileScannerPlatform {
  final frames = StreamController<BarcodeCapture>.broadcast();
  @override
  Stream<BarcodeCapture?> get barcodesStream => frames.stream;
  @override
  Stream<TorchState> get torchStateStream => const Stream.empty();
  @override
  Stream<double> get zoomScaleStateStream => const Stream.empty();
  @override
  Future<void> updateScanWindow(Rect? window) async {}
  @override
  Future<void> dispose() async {}
  @override
  Future<void> stop() async {}
  @override
  Future<MobileScannerViewAttributes> start(StartOptions options) async =>
      const MobileScannerViewAttributes(
        cameraDirection: CameraFacing.back,
        currentTorchMode: TorchState.off,
        size: Size(720, 1280),
      );
  @override
  Widget buildCameraView() => const SizedBox.expand();
  void scan(String code, {bool qr = false}) => frames.add(
    BarcodeCapture(
      barcodes: [
        Barcode(
          format: qr ? BarcodeFormat.qrCode : BarcodeFormat.ean13,
          rawValue: code,
        ),
      ],
    ),
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Store db;
  late TestCamera camera;
  final platform = MobileScannerPlatform.instance;
  tearDown(() async {
    MobileScannerPlatform.instance = platform;
    await camera.frames.close();
  });
  setUp(() async {
    camera = TestCamera();
    MobileScannerPlatform.instance = camera;
    SharedPreferences.setMockInitialValues({});
    db = Store(
      await SharedPreferences.getInstance(),
      rows(jsonDecode(await rootBundle.loadString('assets/catalog.json'))),
      walletApi: MockWallet(),
    );
  });
  test(
    'El cobro reduce stock y la devolución se guarda una sola vez',
    () async {
      final p = db.products.first;
      expect(
        total(
          db.history.where((s) => s['at'] >= today().millisecondsSinceEpoch),
        ),
        1227020,
      );
      expect(db.add(p), isTrue);
      expect(() => db.sell('Efectivo', 100), throwsStateError);
      final sale = db.sell('Efectivo', 2000);
      expect(p['stock'], 61);
      db.refund(sale);
      expect(p['stock'], 62);
      expect(() => db.refund(sale), throwsStateError);
      await db.save();
      final copy = Store(db.prefs, db.catalog);
      expect(copy.returned(copy.history.first), isTrue);
      expect(copy.find(1)['stock'], 62);
    },
  );
  testWidgets('Wallet por QR y celular en dos tiendas, sin alta local', (
    t,
  ) async {
    t.view.physicalSize = const Size(375, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final api = db.walletApi as MockWallet;
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    Future<void> tap(String label) async {
      await t.ensureVisible(find.text(label).last);
      await t.tap(find.text(label).last);
      await t.pumpAndSettle();
    }

    await tap('Vender');
    camera.scan('7501000000012');
    await t.pumpAndSettle();
    camera.scan(MockWallet.code, qr: true);
    await t.pumpAndSettle();
    expect(db.wallet!.keys, ['token']);
    expect(db.cart, {1: 1});
    await tap('Cobrar');
    await tap('Confirmar cobro');
    expect(db.wallet, isNull);
    expect(
      api.deliveries.single['ticket']['ref'],
      db.reference(db.history.first),
    );
    expect(db.state.containsKey('clients'), isFalse);
    final first = db.history.first;
    db.exchange(first, {1: 1}, {2: 1});
    await db.save();
    await t.pumpAndSettle();
    expect(api.deliveries.length, 3);
    expect(api.deliveries.last['ticket']['credited'], 2000);
    expect(api.deliveries[1]['ticket']['exchangeOf'], first['id']);
    db.state['branch'] = 1;
    camera.scan(db.find(2)['code']);
    await t.pumpAndSettle();
    await tap('Cobrar');
    await tap('Asignar por celular');
    await t.enterText(find.byKey(const Key('wallet-phone')), '55 1234 5678');
    await t.pumpAndSettle();
    expect(find.text('El ticket llegará a Cobrario Wallet'), findsOneWidget);
    api.offline = true;
    await tap('Confirmar cobro');
    expect(db.history.first['walletPending'], 1);
    api.offline = false;
    await db.syncWallet();
    expect(api.deliveries.length, 4);
    expect(api.deliveries.first['token'], isNot(api.deliveries.last['token']));
    expect(db.history.first['walletPending'], isNull);
    expect(db.state.containsKey('clients'), isFalse);
    expect(jsonEncode(db.state), isNot(contains('5512345678')));
    expect(db.cart, isEmpty);
  });
  testWidgets('Cobro con lector y alerta de inventario en teléfono', (t) async {
    t.view.physicalSize = const Size(375, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    expect(find.text('Ventas de hoy'), findsOneWidget);
    await t.tap(find.text('Nueva venta'));
    await t.pumpAndSettle();
    await t.tap(find.text('Catálogo'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField), '7501000000012');
    await t.testTextInput.receiveAction(TextInputAction.search);
    await t.pumpAndSettle();
    await t.tap(find.text('Cobrar'));
    await t.pumpAndSettle();
    await t.tap(find.text('Confirmar cobro'));
    await t.pumpAndSettle();
    expect(db.find(1)['stock'], 61);
    await t.tap(find.byTooltip('Stock bajo'));
    await t.pumpAndSettle();
    expect(find.text('Leche entera 1 L'), findsOneWidget);
    await t.tap(find.text('Leche entera 1 L'));
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextFormField, 'Stock actual'), '19');
    await t.ensureVisible(find.text('Guardar producto'));
    await t.pumpAndSettle();
    await t.tap(find.text('Guardar producto'));
    await t.pumpAndSettle();
    expect(db.find(2)['stock'], 19);
    expect(db.low.length, 4);
  });

  test(
    'El lector solo permite QR de Cobrario locales y códigos sin controles',
    () {
      final suffix = ":41922:${'a' * 64}:${'c' * 32}";
      expect(PairCode.parse('point:1:192.168.10.1$suffix'), isNotNull);
      expect(PairCode.parse('point:1:127.0.0.1$suffix'), isNull);
      expect(PairCode.parse('point:1:8.8.8.8$suffix'), isNull);
      expect(PairCode.parse('https://example.com/'), isNull);
      expect(validProductCode('A\nB'), isFalse);
    },
  );
  test('Devoluciones parciales persistentes con precios de la venta', () async {
    for (final id in [1, 1, 2]) {
      db.add(db.find(id));
    }
    final sale = db.sell('Efectivo', 7000);
    final ref = db.reference(sale);
    expect(ref.length, 35);
    db.find(1)['price'] = 9999;
    expect(() => db.refund(sale, {1: 1, 2: 2}), throwsStateError);
    expect(db.find(1)['stock'], 60);
    expect(db.refund(sale, {1: 1})['total'], 2000);
    expect(db.netSale(sale)['total'], 4850);
    expect(db.find(1)['stock'], 61);
    await db.save();
    final saved = Store(db.prefs, db.catalog);
    final original = saved.lookupReceipt(ref)!;
    expect(saved.credited(original), 2000);
    expect(() => saved.refund(original, {1: 2}), throwsStateError);
    expect(saved.refund(original)['total'], 4850);
    expect(saved.find(1)['stock'], 62);
    expect(saved.find(2)['stock'], 4);
    expect(saved.returned(original), true);
    expect(() => saved.refund(original), throwsStateError);
    saved.state['branch'] = 1;
    expect(saved.lookupReceipt(ref), isNull);
  });
  testWidgets(
    'Escanear, elegir una unidad, devolver el resto y detener duplicados',
    (t) async {
      t.view.physicalSize = const Size(375, 812);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      for (final id in [1, 1, 2]) {
        db.add(db.find(id));
      }
      final sale = db.sell('Tarjeta', 6850);
      final ref = db.reference(sale);
      db.add(db.find(4));
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      Future<void> tap(String text) async {
        await t.tap(find.text(text).last);
        await t.pumpAndSettle();
      }

      await tap('Vender');
      camera.scan(ref, qr: true);
      await t.pumpAndSettle();
      expect(find.text('¿Qué quiere devolver?'), findsOneWidget);
      await tap('Refresco Cola 600 ml');
      await tap('Confirmar devolución · 1 ud.');
      expect(find.text('Devolución registrada'), findsOneWidget);
      await tap('Listo');
      expect(db.cart, {4: 1});
      expect(db.credited(sale), 2000);
      await tap('Historial');
      await tap('Devolver o cambiar con QR');
      camera.scan('https://wrong', qr: true);
      await t.pumpAndSettle();
      expect(find.textContaining('al pie del PDF'), findsOneWidget);
      camera.scan(ref, qr: true);
      await t.pumpAndSettle();
      await tap('Lo pendiente');
      await tap('Confirmar devolución · 2 uds.');
      await tap('Listo');
      await tap('Devolver o cambiar con QR');
      camera.scan(ref, qr: true);
      await t.pumpAndSettle();
      expect(find.text('Ticket ya devuelto'), findsOneWidget);
      expect(db.find(1)['stock'], 62);
      expect(db.find(2)['stock'], 4);
    },
  );
  testWidgets('Cambio por escáner, cantidades, carrito y Wallet aislados', (
    t,
  ) async {
    t.view.physicalSize = const Size(360, 740);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    db.add(db.find(1));
    db.add(db.find(1));
    db.chooseWallet({'token': 'original'});
    final sale = db.sell('Efectivo', 4000);
    final qr = db.reference(sale);
    db.add(db.find(4));
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    Future<void> tap(String label) async {
      await t.tap(find.text(label).last);
      await t.pumpAndSettle();
    }

    await tap('Vender');
    camera.scan(qr, qr: true);
    await t.pumpAndSettle();
    await tap('Cambio');
    await tap('Refresco Cola 600 ml');
    await tap('Escanear producto nuevo');
    camera.scan(db.find(2)['code']);
    await t.pumpAndSettle();
    expect(find.text('A cobrar · Efectivo'), findsOneWidget);
    expect(find.text(r'$8.50'), findsOneWidget);
    await t.tap(find.byTooltip('Quitar nuevo'));
    await t.pumpAndSettle();
    camera.scan(db.find(3)['code']);
    await t.pumpAndSettle();
    expect(find.text('A devolver · Efectivo'), findsOneWidget);
    await tap('Confirmar cambio');
    expect(find.text('Cambio registrado'), findsOneWidget);
    expect(db.cart, {4: 1});
    expect(db.credited(sale), 2000);
    expect(db.history.first['exchangeOf'], sale['id']);
    expect(db.history.first['wallet'], {'token': 'original'});
    expect(db.find(3)['stock'], 37);
    await tap('Listo');
    expect(db.lookupReceipt(qr), sale);
    expect(() => db.exchange(sale, {1: 1}, {3: 38}), throwsStateError);
    expect(db.credited(sale), 2000);
    expect(db.exchange(sale, {1: 1}, {1: 1})['difference'], 0);
    expect(db.returned(sale), isTrue);
    expect(() => db.exchange(sale, {1: 1}, {3: 1}), throwsStateError);
  });
  testWidgets(
    'Un celular desconocido no crea un perfil. Se puede omitir o abrir el registro privado',
    (t) async {
      db.add(db.find(1));
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      Future<void> tap(String label) async {
        await t.ensureVisible(find.text(label).last);
        await t.tap(find.text(label).last);
        await t.pumpAndSettle();
      }

      expect(find.byTooltip('Clientes'), findsNothing);
      await tap('Vender');
      await tap('Cobrar');
      await tap('Asignar por celular');
      await t.enterText(find.byKey(const Key('wallet-phone')), '55 8888 9911');
      await t.pumpAndSettle();
      expect(find.byKey(const Key('buyer-name')), findsNothing);
      expect(find.textContaining('Sin Wallet vinculada'), findsOneWidget);
      await tap('Crear Cobrario Wallet');
      expect(find.text('Imprimir o compartir cartel'), findsOneWidget);
      await tap('Listo');
      await tap('Confirmar cobro');
      expect(db.history.first['wallet'], isNull);
      expect(db.state.containsKey('clients'), isFalse);
      expect(jsonEncode(db.state), isNot(contains('8888 9911')));
    },
  );
  test('Al actualizar se conservan los tickets, sin directorio, teléfonos ni nombres', () async {
    db.add(db.find(1));
    final s = db.sell('Efectivo', 2000);
    final ref = db.reference(s);
    db.state['clients'] = [
      {'phone': '525512345678', 'name': 'Ana Privada'},
    ];
    s.addAll({
      'customer': '525512345678',
      'printedName': 'Ana Privada',
      'wallet': {'token': 'token', 'label': 'Wallet · ABCD'},
    });
    await db.save();
    final copy = Store(db.prefs, db.catalog);
    await copy.save();
    expect(copy.reference(copy.history.first), ref);
    expect(copy.history.first['wallet'], {'token': 'token'});
    expect(
      copy.prefs.getString(Store.key),
      isNot(matches(RegExp('525512345678|Ana Privada|ABCD|clients'))),
    );
    expect(copy.history.first['total'], 2000);
  });
  test('Cartel de Wallet reutilizable sin teléfono o datos de la tienda en la liga', () async {
    final url = await db.walletApi.signup();
    expect(url, 'http://127.0.0.1:4203/#registro');
    final svg = await posterSvg(url, 'Sucursal Centro');
    expect(svg, contains('Cobrario Wallet'));
    expect((await posterPdf(svg)).length, greaterThan(1500));
  });
  test('Una etiqueta sostenida no se cobra dos veces', () {
    final gate = ReadGate();
    expect(gate.accept('uno', 0), isTrue);
    for (var ms = 200; ms <= 4000; ms += 200) {
      expect(gate.accept('uno', ms), isFalse);
    }
    expect(gate.accept('uno', 5400), isTrue);
    expect(gate.accept('dos', 5450), isTrue);
  });
  testWidgets(
    'El alta escanea una sola vez y conserva el nombre y los ceros iniciales',
    (t) async {
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      await t.tap(find.text('Inventario'));
      await t.pumpAndSettle();
      await t.tap(find.text('Producto'));
      await t.pumpAndSettle();
      final fields = find.byType(TextFormField);
      await t.enterText(fields.first, 'Prueba');
      for (final code in ['7501000000012', '0000123456789']) {
        await t.tap(find.byTooltip('Escanear código de barras'));
        await t.pumpAndSettle();
        camera.scan(code);
        camera.scan('otra');
        await t.pumpAndSettle();
        expect(find.text('Prueba'), findsOneWidget);
        expect(find.text(code), findsOneWidget);
        expect(
          find.textContaining('Código ya registrado'),
          code.startsWith('7') ? findsOneWidget : findsNothing,
        );
      }
      for (final label in ['Precio', 'Costo', 'Stock actual', 'Stock mínimo']) {
        await t.enterText(find.widgetWithText(TextFormField, label), '5');
      }
      await t.ensureVisible(find.text('Guardar producto'));
      await t.pumpAndSettle();
      await t.tap(find.text('Guardar producto'));
      await t.pumpAndSettle();
      expect(db.lookup('0000123456789')?['name'], 'Prueba');
      expect(db.lookup('0000123456789')?['category'], 'Sin categoría');
      expect(db.cart, isEmpty);
    },
  );
  testWidgets('Quitar por selección y deslizar conserva existencias', (
    t,
  ) async {
    t.view.physicalSize = const Size(375, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    for (final i in [1, 1, 2, 3]) {
      db.add(db.find(i));
    }
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await t.tap(find.text('Vender'));
    await t.pumpAndSettle();
    await t.tap(find.text('Quitar'));
    await t.pumpAndSettle();
    await t.tap(find.text('Seleccionar todo'));
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Quitar menos'));
    await t.pumpAndSettle();
    await t.tap(find.textContaining('Quitar 3 ·'));
    await t.pumpAndSettle();
    expect(db.cart, {1: 1});
    await t.drag(find.byType(Dismissible).first, const Offset(-330, 0));
    await t.pumpAndSettle();
    expect(db.cart, isEmpty);
    expect(db.find(1)['stock'], 62);
    expect(db.find(2)['stock'], 4);
  });
  testWidgets('El QR externo pide autorización y respeta el cobro activo', (
    t,
  ) async {
    final links = StreamController<String>();
    addTearDown(links.close);
    final raw = "point:1:192.168.1.2:41922:${'a' * 64}:${'b' * 32}";
    await t.pumpWidget(Point(db, links: links.stream));
    await t.pumpAndSettle();
    for (final qr in [raw, raw.replaceFirst('point:1:', 'point:2:')]) {
      links.add(qr);
      await t.pumpAndSettle();
      expect(find.text('¿Vincular con la caja?'), findsOneWidget);
      expect(find.byType(MobileScanner), findsNothing);
      await t.tap(find.text('Cancelar'));
      await t.pumpAndSettle();
    }
    await t.tap(find.text('Vender'));
    await t.pumpAndSettle();
    camera.scan('7501000000012');
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Pausar cámara'));
    await t.pumpAndSettle();
    await t.tap(find.text('Cobrar'));
    await t.pumpAndSettle();
    links.add(raw);
    await t.pumpAndSettle();
    expect(find.text('¿Vincular con la caja?'), findsNothing);
    expect(db.cart[1], 1);
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(find.byType(MobileScanner), findsNothing);
    await t.tap(find.text('Reanudar cámara'));
    await t.pumpAndSettle();
    expect(find.byType(MobileScanner), findsOneWidget);
  });
  testWidgets(
    'La cámara agrega productos, respeta stock y se detiene durante el cobro',
    (t) async {
      t.view.physicalSize = const Size(375, 812);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      await t.tap(find.text('Vender'));
      await t.pumpAndSettle();
      camera.scan('7501000000012', qr: true);
      await t.pumpAndSettle();
      expect(db.cart, isEmpty);
      camera.scan('7501000000012');
      camera.scan('7501000000012');
      await t.pumpAndSettle();
      expect(db.cart[1], 1);
      await t.tap(find.byTooltip('Agregar unidad'));
      await t.pumpAndSettle();
      expect(db.cart[1], 2);
      camera.scan('123456');
      await t.pumpAndSettle();
      expect(find.text('Crear'), findsOneWidget);
      camera.scan(db.find(9)['code']);
      await t.pumpAndSettle();
      expect(db.cart[9], 1);
      await t.tap(find.text('Cobrar'));
      await t.pumpAndSettle();
      camera.scan(db.find(3)['code']);
      await t.pumpAndSettle();
      expect(db.cart.containsKey(3), false);
      await t.tap(find.text(r'$100'));
      await t.pumpAndSettle();
      expect(find.text(r'Cambio $14.00'), findsOneWidget);
      await t.tap(find.text('Confirmar cobro'));
      await t.pumpAndSettle();
      expect(db.find(1)['stock'], 60);
      expect(db.find(9)['stock'], 0);
      expect(db.cart, isEmpty);
      camera.scan('7501000000012');
      await t.pumpAndSettle();
      expect(db.cart[1], 1);
      await t.tap(find.text('Vincular con PC'));
      await t.pumpAndSettle();
      camera.scan(db.find(3)['code']);
      await t.pumpAndSettle();
      expect(db.cart.keys, [1]);
      camera.scan('https://example.com', qr: true);
      await t.pumpAndSettle();
      expect(find.text('Ese QR no es de una caja Cobrario.'), findsOneWidget);
    },
  );
}
