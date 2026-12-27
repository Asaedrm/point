import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as im;
import 'package:material_ui/material_ui.dart';
import 'package:point/business_views.dart';
import 'package:point/growth.dart';
import 'package:point/shop_media.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show profile, Server;

class _Shop extends Server {
  String plan = 'Plus', status = 'unpublished';
  bool conflict = false;
  RecordMap? saved;
  int? days;
  final calls = <String>[];
  final current = <String, dynamic>{
    'visits': 40,
    'orders': 3,
    'completed': 2,
    'sales': 7200,
  };
  final previous = <String, dynamic>{
    'visits': 0,
    'orders': 0,
    'completed': 0,
    'sales': 0,
  };
  RecordMap get shop => {
    'plan': plan,
    'status': status,
    'profile': saved?['profile'] ?? <String, dynamic>{},
    'slug': saved?['slug'],
    'version': saved == null ? 0 : 1,
  };

  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    calls.add(path);
    if (path == 'subscription') {
      return {'plan': plan, 'plans': <RecordMap>[], 'sandbox': false};
    }
    if (path == 'shop') return shop;
    if (path == 'shop/check') {
      if (data!['slug'] == 'Admin') {
        return {'slug': 'admin', 'available': false, 'reason': 'reserved'};
      }
      if (data['slug'] == 'Tienda') {
        return {'slug': 'tienda', 'available': false, 'reason': 'taken'};
      }
      return {'slug': 'cafehidalgo', 'available': true};
    }
    if (path == 'shop/save') {
      if (conflict) throw const PosFailure(409);
      saved = data;
      return shop;
    }
    if (path == 'shop/stats') {
      days = data!['days'];
      return {
        'current': current,
        'previous': previous,
        'products': [
          <String, dynamic>{'id': 7, 'name': 'Café de olla', 'views': 22},
        ],
        'branches': [
          for (final name in ['Norte', 'Sur'])
            <String, dynamic>{
              'id': name,
              'name': name,
              'current': current,
              'previous': previous,
            },
        ],
      };
    }
    return super.request(path, data);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late _Shop api;
  late SharedPreferences prefs;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    api = _Shop();
  });

  Future<Store> open(
    WidgetTester t, {
    String role = 'owner',
    double width = 320,
  }) async {
    t.view.physicalSize = Size(width, 740);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final db = await PosSync.open(prefs, api, profile(role));
    await t.pumpWidget(
      MaterialApp(
        theme: pointTheme(width < 600 ? Brightness.light : Brightness.dark),
        home: StoreSettings(db, () {}),
      ),
    );
    await t.pumpAndSettle();
    return db;
  }

  Future<void> tap(WidgetTester t, String label) async {
    final f = find.text(label);
    if (f.evaluate().isEmpty) {
      await t.scrollUntilVisible(
        f,
        250,
        scrollable: find.byType(Scrollable).first,
      );
    }
    await t.ensureVisible(f);
    await t.pumpAndSettle();
    await t.tap(f);
    await t.pumpAndSettle();
  }

  test('Límites del perfil y QR imprimible', () async {
    final image = im.Image(width: 1520, height: 820, numChannels: 4);
    im.fill(image, color: im.ColorRgba8(45, 82, 169, 169));
    for (final logo in [true, false]) {
      final input = logo ? im.encodePng(image) : im.encodeJpg(image);
      final data = prepareShopImage((input, logo));
      expect(data, startsWith('data:image/jpeg;base64,'));
      final bytes = base64Decode(data.split(',').last);
      expect(bytes.length, lessThanOrEqualTo((logo ? 24 : 90) * 1024));
      final jpg = im.decodeJpg(bytes)!;
      expect(jpg.width, lessThanOrEqualTo(logo ? 256 : 1280));
      expect(jpg.height, lessThanOrEqualTo(logo ? 256 : 640));
      expect(jpg.exif.isEmpty, isTrue);
    }
    for (final bad in [
      Uint8List(8),
      Uint8List(shopImageLimit + 1),
      Uint8List(128),
    ]) {
      expect(() => prepareShopImage((bad, true)), throwsFormatException);
    }
    final pdf = await shopQrPdf('https://cafehidalgo.cobrario.com/');
    expect(ascii.decode(pdf.take(4).toList()), '%PDF');
    expect(pdf.length, greaterThan(800));
  });

  for (final scenario in [
    ('Esencial', 'grace'),
    ('Pro', 'expired'),
    ('Plus', 'suspended'),
  ]) {
    testWidgets(
      '${scenario.$1} · ${scenario.$2} conserva pedidos y no ofrece publicar',
      (t) async {
        api.plan = scenario.$1;
        api.status = scenario.$2;
        final db = await open(t);
        expect(find.textContaining('Los pedidos anteriores'), findsOneWidget);
        expect(find.text('Personalizar tienda'), findsNothing);
        expect(find.text('Compartir tienda'), findsNothing);
        await t.drag(find.byType(ListView), const Offset(0, -510));
        await t.pumpAndSettle();
        expect(
          find.textContaining('Ver Plus'),
          api.plan == 'Plus' ? findsNothing : findsOneWidget,
        );
        expect(api.calls, isNot(contains('publish')));
        expect(db.pos!.pending, 0);
        expect(db.pickups, isEmpty);
      },
    );
  }

  testWidgets(
    'Gerencia Plus puede consultar métricas y no cambiar la identidad',
    (t) async {
      await open(t, role: 'manager');
      expect(find.text('Personalizar tienda'), findsNothing);
      expect(find.text('Estadísticas de tienda'), findsOneWidget);
    },
  );

  testWidgets('Propietario edita la tienda sin copiar información privada', (
    t,
  ) async {
    final db = await open(t, width: 1024);
    db.shop['address'] = 'privada';
    await tap(t, 'Personalizar tienda');
    final slug = find.byType(TextField).first;
    Future<void> check(String text) async {
      await t.enterText(slug, text);
      await t.pump(const Duration(milliseconds: 500));
      await t.pumpAndSettle();
    }

    await check('Admin');
    expect(find.textContaining('Nombre reservado'), findsOneWidget);
    await check('Tienda');
    expect(find.textContaining('Otra tienda'), findsOneWidget);
    await check('Café Hidalgo');
    expect(find.textContaining('cafehidalgo.cobrario.com'), findsWidgets);
    await t.enterText(
      find.byKey(const ValueKey('description')),
      'Café al momento',
    );
    await t.pumpAndSettle();
    expect(find.text('Café al momento'), findsWidgets);
    api.conflict = true;
    await tap(t, 'Guardar personalización');
    expect(find.textContaining('El perfil o el nombre cambió'), findsOneWidget);
    api.conflict = false;
    await tap(t, 'Guardar personalización');
    expect(api.saved?['slug'], 'cafehidalgo');
    expect(api.saved?['profile']['location'], '');
    expect(api.saved?['profile']['description'], 'Café al momento');
    expect(api.saved?['version'], 0);
    expect(api.calls, isNot(contains('publish')));
    expect(db.pos!.pending, 0);
  });

  testWidgets('Vista móvil, cambio de periodo y comparación por sucursal', (
    t,
  ) async {
    await open(t);
    await tap(t, 'Personalizar tienda');
    await t.tap(find.byTooltip('Vista previa'));
    await t.pumpAndSettle();
    expect(find.text('Vista previa'), findsOneWidget);
    await tap(t, 'Cerrar');
    await t.pageBack();
    await t.pumpAndSettle();
    await tap(t, 'Estadísticas de tienda');
    expect(api.days, 30);
    expect(find.text('7.5%'), findsOneWidget);
    expect(find.text('Antes · —'), findsOneWidget);
    for (final days in [7, 90]) {
      await tap(t, '$days días');
      expect(api.days, days);
    }
    await tap(t, 'Sur');
    expect(find.text('Café de olla'), findsOneWidget);
    expect(find.text('7.5%'), findsWidgets);
  });
}
