// Run with flutter test --no-pub tool/marketing_test.dart in mobile/.
// Capture actual Flutter screens. Only the camera feed is simulated.
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:pdf/widgets.dart' as pdf;
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../test/point_test.dart' show TestCamera, MockWallet;

class _Label extends CustomPainter {
  final String code;
  _Label(this.code);

  @override
  void paint(Canvas canvas, Size size) {
    final ink = Paint()..color = const Color(0xff0d1b33);
    for (final bar
        in pdf.Barcode.code128()
            .make(code, width: size.width, height: size.height, drawText: false)
            .whereType<pdf.BarcodeBar>()) {
      if (bar.black) {
        canvas.drawRect(
          Rect.fromLTWH(bar.left, bar.top, bar.width, bar.height),
          ink,
        );
      }
    }
  }

  @override
  bool shouldRepaint(_Label oldDelegate) => oldDelegate.code != code;
}

class _Camera extends TestCamera {
  final String code;
  _Camera(this.code);
  @override
  Widget buildCameraView() => ColoredBox(
    color: const Color(0xff15746f),
    child: Center(
      child: Container(
        width: 540,
        height: 220,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(18),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            CustomPaint(size: const Size(446, 114), painter: _Label(code)),
            const SizedBox(height: 6),
            Text(
              code,
              style: const TextStyle(
                fontSize: 30,
                letterSpacing: 6,
                color: Colors.black,
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets('Venta, catálogo, cobro y ticket de ejemplo', (t) async {
    await t.runAsync(() async {
      final sdk = Platform.environment['FLUTTER_ROOT'] ?? '../.tools/flutter';
      for (final entry in {
        'Roboto': [
          'Roboto-Regular.ttf',
          'Roboto-Medium.ttf',
          'Roboto-Bold.ttf',
        ],
        'MaterialIcons': ['MaterialIcons-Regular.otf'],
      }.entries) {
        final loader = FontLoader(entry.key);
        for (final file in entry.value) {
          final bytes = File('$sdk/bin/cache/artifacts/material_fonts/$file')
              .readAsBytesSync();
          loader.addFont(Future.value(ByteData.sublistView(bytes)));
        }
        await loader.load();
      }
    });
    t.view.physicalSize = const Size(780, 1688);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    // Test entry point run separately with flutter test.
    // ignore: invalid_use_of_visible_for_testing_member
    SharedPreferences.setMockInitialValues({});
    final db = Store(
      await SharedPreferences.getInstance(),
      rows(jsonDecode(await rootBundle.loadString('assets/catalog.json'))),
      walletApi: MockWallet(),
    );
    final old = MobileScannerPlatform.instance;
    final camera = _Camera(db.find(1)['code']);
    MobileScannerPlatform.instance = camera;
    addTearDown(() async {
      MobileScannerPlatform.instance = old;
      await camera.frames.close();
    });
    final key = GlobalKey();
    await t.pumpWidget(RepaintBoundary(key: key, child: Point(db)));
    await t.pumpAndSettle();
    await t.runAsync(() async {
      final context = t.element(find.byType(Home));
      for (final p in db.products) {
        await precacheImage(
          AssetImage("assets/products/${p['image']}"),
          context,
        );
      }
    });
    Future<void> tap(String label) async {
      await t.tap(find.text(label).last);
      await t.pumpAndSettle();
    }

    Future<void> capture(String name) async {
      final rb =
          key.currentContext!.findRenderObject() as RenderRepaintBoundary;
      await t.runAsync(() async {
        final image = await rb.toImage(pixelRatio: 2);
        final bytes = (await image.toByteData(format: ui.ImageByteFormat.png))!;
        final out = File('build/marketing/$name.png');
        out.parent.createSync(recursive: true);
        out.writeAsBytesSync(bytes.buffer.asUint8List());
        image.dispose();
      });
    }

    await tap('Vender');
    for (final id in [1, 3, 1]) {
      camera.scan(db.find(id)['code']);
      await t.pumpAndSettle();
    }
    expect(db.cart, {1: 2, 3: 1});
    await capture('venta');
    await tap('Catálogo');
    await capture('catalogo');
    await tap('Venta exprés');
    await tap('Cobrar');
    await capture('cobro');
    await tap('Confirmar cobro');
    await capture('ticket');
    await tap('Inventario');
    await tap('Catálogo');
    await tap('Más vendidos');
    await capture('inventario');
    await tap('Días y horas');
    await capture('tendencias');
  });
}
