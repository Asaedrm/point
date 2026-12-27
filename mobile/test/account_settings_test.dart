import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/account_settings.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:qr_flutter/qr_flutter.dart';

class _AccountAPI extends PosApi {
  _AccountAPI() : super('https://staging.example');
  final writes = <RecordMap>[];
  bool enabled = false, available = true;
  int? fail;
  RecordMap profile = {'version': 0};
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'me') {
      return {'twoFactor': enabled, 'twoFactorAvailable': available};
    }
    if (path == 'business' && data == null) return profile;
    writes.add({'path': path, ...data!});
    if (fail != null) throw PosFailure(fail!);
    if (path == 'business') {
      profile = {...data, 'version': data['version'] + 1};
      return {'version': profile['version']};
    }
    if (data['action'] == 'begin') {
      return {
        'secret': 'FAKE',
        'uri': 'otpauth://totp/Cobrario:fake?secret=FAKE',
      };
    }
    return {'ok': true};
  }
}

void main() {
  const channel = MethodChannel('point/branch-location');
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late _AccountAPI api;
  var permissionRequests = 0, closed = 0;
  bool denied = false, canLeave = true;

  setUp(() {
    permissionRequests = closed = 0;
    api = _AccountAPI();
    denied = false;
    canLeave = true;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'current') {
        permissionRequests++;
        if (denied) throw PlatformException(code: 'denied');
        return [19.421297, -99.165392];
      }
      return null;
    });
  });
  tearDown(() => messenger.setMockMethodCallHandler(channel, null));

  Future<void> tap(WidgetTester t, Finder button) async {
    await t.ensureVisible(button);
    await t.pumpAndSettle();
    await t.tap(button);
    await t.pumpAndSettle();
  }

  Future<void> launch(WidgetTester t, Widget page) async {
    t.view.physicalSize = const Size(320, 720);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(
      MaterialApp(
        theme: pointTheme(Brightness.light),
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => Navigator.push(
                context,
                MaterialPageRoute<void>(builder: (_) => page),
              ),
              child: const Text('Abrir'),
            ),
          ),
        ),
      ),
    );
    await tap(t, find.text('Abrir'));
  }

  Future<void> business(WidgetTester t) async {
    await launch(t, BusinessProfilePage(api, 'Centro'));
    expect(permissionRequests, 0);
    await t.enterText(find.byType(TextFormField).first, 'La Veracruzana');
    await t.enterText(find.byType(TextFormField).last, 'Av. Prueba 123');
    await t.pumpAndSettle();
  }

  Future<void> security(WidgetTester t) async {
    await launch(
      t,
      TwoFactorPage(
        api,
        onRevoked: () async {
          closed++;
        },
        canLeave: () => canLeave,
      ),
    );
    if (api.available) {
      await t.enterText(find.byType(TextField).first, 'password-fixture');
    }
    await t.pumpAndSettle();
  }

  testWidgets('La dirección funciona sin ubicación y con permiso denegado', (
    t,
  ) async {
    denied = true;
    await business(t);
    await tap(t, find.text('Usar mi ubicación'));
    expect(permissionRequests, 1);
    expect(find.textContaining('Permiso denegado'), findsOneWidget);
    await tap(t, find.text('Guardar datos'));
    expect(api.writes.single, {
      'path': 'business',
      'version': 0,
      'businessName': 'La Veracruzana',
      'address': 'Av. Prueba 123',
      'latitude': null,
      'longitude': null,
      'consent': false,
    });
  });

  testWidgets(
    'Las coordenadas exigen consentimiento y pueden eliminarse después',
    (t) async {
      await business(t);
      await tap(t, find.text('Usar mi ubicación'));
      await tap(t, find.text('Guardar datos'));
      expect(api.writes, isEmpty);
      await tap(t, find.byType(Checkbox));
      await tap(t, find.text('Guardar datos'));
      expect(api.writes.single['latitude'], 19.4213);
      expect(api.writes.single['longitude'], -99.1654);
      expect(api.writes.single['consent'], true);
      await tap(t, find.text('Quitar ubicación'));
      await tap(t, find.text('Guardar datos'));
      expect(api.writes.last['version'], 1);
      expect(api.writes.last['consent'], false);
      expect(api.writes.last['latitude'], null);
      expect(permissionRequests, 1);
    },
  );

  testWidgets('Una edición simultánea exige recargar el perfil', (t) async {
    api.fail = 409;
    await business(t);
    await tap(t, find.text('Guardar datos'));
    expect(find.textContaining('Otra persona'), findsOneWidget);
    expect(find.text('Guardar datos'), findsNothing);
    await tap(t, find.text('Recargar perfil'));
    expect(find.text('Guardar datos'), findsOneWidget);
  });

  testWidgets(
    'Configurar TOTP valida el código y cierra sesiones una sola vez',
    (t) async {
      await security(t);
      await tap(t, find.text('Configurar autenticador'));
      expect(find.byType(QrImageView), findsOneWidget);
      expect(api.writes.single['action'], 'begin');
      expect(api.writes.single.containsKey('otp'), false);
      await tap(t, find.text('Activar verificación'));
      expect(api.writes.length, 1);
      await t.enterText(find.byType(TextField).last, '012345');
      api.fail = 401;
      await tap(t, find.text('Activar verificación'));
      expect(closed, 0);
      expect(find.textContaining('Revisa tu contraseña'), findsOneWidget);
      api.fail = null;
      await t.enterText(find.byType(TextField).last, '000123');
      await tap(t, find.text('Activar verificación'));
      expect(api.writes.last['action'], 'enable');
      expect(api.writes.last['otp'], '000123');
      expect(closed, 1);
      expect(find.text('Abrir'), findsOneWidget);
    },
  );

  testWidgets('La clave temporal y el QR desaparecen a los tres minutos', (
    t,
  ) async {
    await security(t);
    await tap(t, find.text('Configurar autenticador'));
    await t.pump(const Duration(minutes: 3, seconds: 1));
    await t.pumpAndSettle();
    expect(find.byType(QrImageView), findsNothing);
    expect(find.textContaining('QR venció'), findsOneWidget);
    expect(closed, 0);
  });

  testWidgets(
    'Desactivar TOTP requiere código y espera a sincronizar los pendientes',
    (t) async {
      api.enabled = true;
      canLeave = false;
      await security(t);
      await t.enterText(find.byType(TextField).last, '123456');
      await tap(t, find.text('Desactivar verificación'));
      expect(api.writes, isEmpty);
      canLeave = true;
      await tap(t, find.text('Desactivar verificación'));
      expect(api.writes.single['action'], 'disable');
      expect(closed, 1);
    },
  );

  testWidgets('No solicita contraseña con TOTP deshabilitado en el servidor', (
    t,
  ) async {
    api.available = false;
    await security(t);
    expect(find.byType(TextField), findsNothing);
    expect(find.textContaining('aún no tiene configurada'), findsOneWidget);
  });
}
