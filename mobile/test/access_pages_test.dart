import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/biometrics.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

class _AuthServer extends PosApi {
  _AuthServer({
    String url = 'https://point.example',
    super.session,
    super.expires,
  }) : super(url);

  RecordMap config = {'verification': true, 'google': true, 'apple': true};
  String redirect =
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=fake';
  final calls = <RecordMap>[];
  bool rejectLogin = false;
  bool rejectKey = false, mailDown = false;
  bool requireOtp = false;
  bool remembered = false;
  int? renewFailure;
  _AuthServer? restored;
  bool loggedOut = false;

  @override
  PosApi withSession(String session, int? expires) => restored = _AuthServer(
    url: origin.origin,
    session: session,
    expires: expires,
  );

  @override
  PosApi select(String id) => Server();

  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'device-session') {
      calls.add(data!);
      if (renewFailure != null) throw PosFailure(renewFailure!);
      return {
        'session': 'b' * 64,
        'expires': DateTime.now().millisecondsSinceEpoch + 60000,
      };
    }
    if (path == 'logout') {
      loggedOut = true;
      return {};
    }
    if (path == 'me') {
      return {
        ...profile(),
        'name': 'Mar',
        'branches': [
          {'name': 'Centro', 'id': 'north'},
          {'name': 'Sur', 'id': 'south'},
        ],
      };
    }
    if (path != 'identity') throw StateError(path);
    if (data!['action'] == 'config') return config;
    calls.add(data);
    return switch (data['action']) {
      'send' when mailDown => throw const PosFailure(503),
      'send' => {'challenge': 'pending', 'local': true},
      'reset-key' when rejectKey => throw const PosFailure(401),
      'link' || 'reset' || 'reset-key' => {'ok': true},
      'social' => {'request': 'social-id', 'url': redirect},
      _ => throw StateError('unexpected'),
    };
  }

  @override
  Future<PosApi> login(
    RecordMap data, {
    bool register = false,
    bool remember = false,
  }) async {
    remembered = remember;
    calls.add({'register': register, ...data});
    if (requireOtp) {
      if (data['otp'] == null) throw const PosFailure(428);
      if (data['otp'] != '000321') throw const PosFailure(401);
    }
    if (rejectLogin) throw const PosFailure(401);
    return this;
  }
}

Future<void> _show(
  WidgetTester t,
  _AuthServer api, {
  bool saved = false,
}) async {
  SharedPreferences.setMockInitialValues({
    if (saved) BiometricVault.marker: true,
  });
  final prefs = await SharedPreferences.getInstance();
  await t.pumpWidget(
    PointAppearance(
      prefs: prefs,
      home: PosGate(prefs, api: api),
    ),
  );
  await t.pumpAndSettle();
}

Future<void> _tap(WidgetTester t, String label) async {
  final target = find.text(label).last;
  await t.ensureVisible(target);
  await t.pumpAndSettle();
  await t.tap(target);
  await t.pumpAndSettle();
}

Future<void> _fill(WidgetTester t, List<String> values) async {
  final fields = find.byType(TextFormField);
  expect(fields, findsNWidgets(values.length));
  for (var i = 0; i < values.length; i++) {
    await t.ensureVisible(fields.at(i));
    await t.enterText(fields.at(i), values[i]);
  }
  await t.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  group('Acceso biométrico', () {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    var available = true;
    var expired = false;
    var cancelFirst = false;
    var reads = 0;
    var clears = 0;
    String? savedSession;
    setUp(() {
      savedSession = null;
      available = true;
      expired = false;
      cancelFirst = false;
      reads = clears = 0;
      messenger.setMockMethodCallHandler(BiometricVault.channel, (call) async {
        switch (call.method) {
          case 'available':
            return available;
          case 'save':
            savedSession = call.arguments as String;
            return true;
          case 'read':
            reads++;
            if (expired) {
              return '{"origin":"https://point.example","session":"${'a' * 64}","expires":0}';
            }
            if ((!cancelFirst || reads > 1) && savedSession != null) {
              return savedSession;
            }
            throw PlatformException(code: 'cancelled');
          case 'clear':
            clears++;
            savedSession = null;
            return null;
          default:
            throw MissingPluginException();
        }
      });
    });
    tearDown(
      () => messenger.setMockMethodCallHandler(BiometricVault.channel, null),
    );

    testWidgets(
      'Cancelar permite reintentar o entrar con contraseña sin borrar la sesión',
      (t) async {
        final api = _AuthServer();
        await _show(t, api, saved: true);
        expect(find.byType(TextFormField), findsNothing);
        expect(reads, 0);
        await _tap(t, 'Entrar');
        expect(reads, 1);
        expect(find.textContaining('Cancelaste'), findsOneWidget);
        expect(api.calls, isEmpty);
        await _tap(t, 'Usar contraseña');
        expect(find.byType(TextFormField), findsNWidgets(3));
        expect(find.text('Olvidé mi contraseña'), findsOneWidget);
        expect(clears, 0);
        await _tap(t, 'Entrar con huella o rostro');
        expect(reads, 2);
        await _tap(t, 'Usar contraseña');
        await _tap(t, 'Quitar acceso biométrico');
        await _tap(t, 'Cancelar');
        expect(clears, 0);
        await _tap(t, 'Quitar acceso biométrico');
        await _tap(t, 'Quitar acceso');
        expect(clears, 1);
        expect(find.byType(TextFormField), findsNWidgets(3));
      },
    );

    testWidgets(
      'Al volver a la app, cancelar o retroceder mantiene la caja bloqueada',
      (t) async {
        final api = _AuthServer(
          session: 'a' * 64,
          expires: DateTime.now().millisecondsSinceEpoch + 60000,
        );
        cancelFirst = true;
        await _show(t, api);
        expect(find.byType(TextFormField), findsNWidgets(3));
        expect(
          t.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
          isTrue,
        );
        await _tap(t, 'Entrar');
        expect(api.calls, isEmpty);
        expect(savedSession, isNull);
        await _fill(t, ['local-shop', 'owner', 'Clave de pruebas 12345']);
        await _tap(t, 'Entrar');
        expect(api.remembered, isTrue);
        expect(
          jsonDecode(savedSession!).keys,
          unorderedEquals(['origin', 'session', 'expires']),
        );
        expect(find.text('Elige una sucursal'), findsOneWidget);
        t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        await t.pumpAndSettle();
        await _tap(t, 'Entrar');
        await t.binding.handlePopRoute();
        await t.pumpAndSettle();
        expect(find.text('Cobrario bloqueado'), findsOneWidget);
        expect(find.text('Elige una sucursal'), findsNothing);
        await _tap(t, 'Entrar');
        expect(find.text('Elige una sucursal'), findsOneWidget);
        await _tap(t, 'Cerrar sesión');
        expect(api.loggedOut, isTrue);
        expect(savedSession, isNull);
        expect(find.byType(TextFormField), findsNWidgets(3));
        await t.pumpWidget(const SizedBox.shrink());
      },
    );

    testWidgets('Una sesión vencida devuelve al formulario', (t) async {
      expired = true;
      await _show(t, _AuthServer(), saved: true);
      await _tap(t, 'Entrar');
      expect(clears, 1);
      expect(find.textContaining('sesión vencida'), findsOneWidget);
      expect(find.byType(TextFormField), findsNWidgets(3));
    });

    testWidgets('Un celular compartido permite entrar sin recordar el acceso', (
      t,
    ) async {
      final api = _AuthServer();
      await _show(t, api);
      await _fill(t, ['local-shop', 'owner', 'Clave de pruebas 12345']);
      await _tap(t, 'Usar huella o rostro');
      await _tap(t, 'Entrar');
      expect(find.text('Elige una sucursal'), findsOneWidget);
      expect(api.remembered, isFalse);
      expect(savedSession, isNull);
      expect((await SharedPreferences.getInstance()).getKeys(), isEmpty);
    });

    String rememberedDevice() => jsonEncode({
      'origin': 'https://point.example',
      'session': 'a' * 64,
      'expires': 0,
      'deviceToken': 'c' * 64,
      'deviceExpires': DateTime.now().millisecondsSinceEpoch + 86400000,
    });

    testWidgets(
      'Al día siguiente Entrar renueva la sesión con una sola lectura',
      (t) async {
        final api = _AuthServer();
        savedSession = rememberedDevice();
        await _show(t, api, saved: true);
        final prefs = await SharedPreferences.getInstance();
        await BiometricVault(prefs).rememberBranch('eliminada');
        expect(api.calls, isEmpty);
        expect(reads, 0);
        await _tap(t, 'Entrar');
        expect(reads, 1);
        expect(api.calls.single, {'deviceToken': 'c' * 64});
        expect(find.text('Elige una sucursal'), findsOneWidget);
        t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        await t.pumpAndSettle();
        await _tap(t, 'Entrar');
        expect(find.text('Elige una sucursal'), findsOneWidget);
        expect(reads, 2);
        expect(api.calls, hasLength(1));
        final renewed = api.restored!;
        await t.pump(const Duration(seconds: 61));
        await t.pumpAndSettle();
        expect(find.text('Volver a la caja'), findsOneWidget);
        expect(renewed.loggedOut, isFalse);
        expect(clears, 0);
        await _tap(t, 'Entrar');
        expect(api.calls, hasLength(2));
        await _tap(t, 'Cerrar sesión');
        expect(api.restored!.loggedOut, isTrue);
        expect(clears, 1);
        expect(prefs.getKeys(), isEmpty);
      },
    );

    testWidgets('El acceso rápido abre la última sucursal autorizada', (
      t,
    ) async {
      final first = _AuthServer(
        session: 'a' * 64,
        expires: DateTime.now().millisecondsSinceEpoch + 60000,
      );
      await _show(t, first);
      await _fill(t, ['local-shop', 'owner', 'Clave de pruebas 12345']);
      await _tap(t, 'Entrar');
      await _tap(t, 'Centro');
      final prefs = await SharedPreferences.getInstance();
      expect(BiometricVault(prefs).lastBranch, 'north');
      await t.pumpWidget(const SizedBox.shrink());
      final api = _AuthServer();
      await t.pumpWidget(
        PointAppearance(
          prefs: prefs,
          home: PosGate(prefs, api: api),
        ),
      );
      await t.pumpAndSettle();
      expect(find.byType(TextFormField), findsNothing);
      expect(reads, 0);
      await _tap(t, 'Entrar');
      expect(reads, 1);
      expect(find.text('Elige una sucursal'), findsNothing);
      expect(find.text('Norte'), findsOneWidget);
      await t.tap(find.byTooltip('Cerrar sesión'));
      await t.pumpAndSettle();
      expect(api.restored!.loggedOut, isTrue);
      expect(prefs.getKeys(), isEmpty);
    });

    testWidgets(
      'Una falla de red permite reintentar y la revocación borra el acceso',
      (t) async {
        final api = _AuthServer()..renewFailure = 503;
        savedSession = rememberedDevice();
        await _show(t, api, saved: true);
        await _tap(t, 'Entrar');
        expect(clears, 0);
        expect(find.text('Volver a la caja'), findsOneWidget);
        api.renewFailure = 401;
        await _tap(t, 'Entrar');
        expect(clears, 1);
        expect(find.byType(TextFormField), findsNWidgets(3));
        expect(api.restored, isNull);
      },
    );

    testWidgets('Sin sensor, el formulario sigue disponible con texto grande', (
      t,
    ) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(320, 640);
      t.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(t.view.reset);
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      available = false;
      await _show(t, _AuthServer(), saved: true);
      expect(find.text('Entrar con huella o rostro'), findsNothing);
      expect(find.text('Identificador del negocio'), findsOneWidget);
      expect(find.byType(TextFormField), findsNWidgets(3));
      expect(reads, 0);
    });
  });

  const email = 'owner@example.org',
      phone = '55 1234 5678',
      pw = 'Clave de pruebas 12345';
  testWidgets('Registro con correo y domicilio no pide teléfono ni ubicación', (
    t,
  ) async {
    t.view.physicalSize = const Size(320, 640);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final api = _AuthServer(url: PosApi.stagingOrigin)
      ..config = {'verification': true, 'emailOnly': true};
    await _show(t, api);
    await _tap(t, 'Registrar un negocio');
    await _fill(t, ['local-shop', 'La Veracruzana', '', 'Centro']);
    await _tap(t, 'Continuar');
    expect(find.text('Campo obligatorio'), findsOneWidget);
    expect(api.calls, isEmpty);
    await _fill(t, [
      'local-shop',
      'La Veracruzana',
      'Av. Prueba 123',
      'Centro',
    ]);
    await _tap(t, 'Continuar');
    await _fill(t, ['Mar', 'owner', email]);
    await _tap(t, 'Enviar código');
    expect(api.calls.single, {
      'action': 'send',
      'purpose': 'signup',
      'tenant': 'local-shop',
      'login': 'owner',
      'email': email,
    });
    await _fill(t, ['004321', pw, pw]);
    await _tap(t, 'Crear cuenta');
    expect(api.calls.last, {
      'register': true,
      'tenant': 'local-shop',
      'login': 'owner',
      'branchName': 'Centro',
      'business': {
        'businessName': 'La Veracruzana',
        'address': 'Av. Prueba 123',
      },
      'name': 'Mar',
      'email': email,
      'password': pw,
      'challenge': 'pending',
      'emailCode': '004321',
    });
    expect(find.text('Elige una sucursal'), findsOneWidget);
  });
  testWidgets('Un reto TOTP exige seis dígitos y borra los intentos fallidos', (
    t,
  ) async {
    final api = _AuthServer()..requireOtp = true;
    await _show(t, api);
    await _fill(t, ['local-shop', 'owner', pw]);
    await _tap(t, 'Entrar');
    expect(api.calls.single.containsKey('otp'), isFalse);
    expect(find.text('Código del autenticador'), findsOneWidget);
    final otp = find.byType(TextFormField).last;
    await t.enterText(otp, '0001');
    await _tap(t, 'Entrar');
    expect(find.text('Escribe los 6 dígitos'), findsOneWidget);
    expect(api.calls, hasLength(1));
    await t.enterText(otp, '000111');
    await _tap(t, 'Entrar');
    expect(api.calls.last['otp'], '000111');
    expect(t.widget<TextFormField>(otp).controller!.text, isEmpty);
    expect(find.text('Elige una sucursal'), findsNothing);
    await t.enterText(otp, '000321');
    await _tap(t, 'Entrar');
    expect(api.calls.last['otp'], '000321');
    expect(find.text('Elige una sucursal'), findsOneWidget);
  });
  testWidgets('Staging pide su propia sesión y precarga el negocio', (t) async {
    final api = _AuthServer(url: PosApi.stagingOrigin)..config = {};
    await _show(t, api, saved: true);
    expect(find.text('point-staging'), findsOneWidget);
    expect(find.text('Entrar con huella o rostro'), findsNothing);
    expect(find.text('Registrar un negocio'), findsNothing);
    expect(await api.signup(), 'https://wallet.staging.cobrario.com/#registro');
  });

  testWidgets(
    'El gestor solo recibe la orden de guardar si el login se acepta',
    (t) async {
      final api = _AuthServer()..rejectLogin = true;
      await _show(t, api);
      final fields = t.widgetList<TextField>(find.byType(TextField)).toList();
      expect(fields[1].autofillHints, [AutofillHints.username]);
      expect(fields[2].autofillHints, [AutofillHints.password]);
      final finished = t.testTextInput.log
          .where((call) => call.method == 'TextInput.finishAutofillContext')
          .map((call) => call.arguments);
      await _fill(t, ['local-shop', 'owner', 'incorrecta']);
      await _tap(t, 'Entrar');
      expect(finished, [false]);
      expect(fields[2].controller!.text, isEmpty);
      api.rejectLogin = false;
      await t.enterText(find.byType(TextFormField).last, pw);
      await _tap(t, 'Entrar');
      expect(find.text('Elige una sucursal'), findsOneWidget);
      expect(finished.where((save) => save == true), hasLength(1));
      expect(fields[2].controller!.text, isEmpty);
      expect((await SharedPreferences.getInstance()).getKeys(), isEmpty);
    },
  );

  testWidgets(
    'Alta de desarrollo en loopback sin códigos solo si el servidor lo permite',
    (t) async {
      final api = _AuthServer(url: 'http://127.0.0.1:4303')
        ..config = {'legacy': true};
      await _show(t, api);
      await _tap(t, 'Registrar un negocio');
      await _fill(t, ['local-shop', 'Centro']);
      await _tap(t, 'Continuar');
      await _fill(t, ['Mar', 'owner']);
      await _tap(t, 'Continuar');
      await _fill(t, [pw, pw]);
      await _tap(t, 'Crear cuenta');
      expect(api.calls.single, {
        'register': true,
        'tenant': 'local-shop',
        'login': 'owner',
        'name': 'Mar',
        'branchName': 'Centro',
        'password': pw,
      });
      expect(find.text('Elige una sucursal'), findsOneWidget);
    },
  );
  testWidgets(
    'Alta guiada, verificación de dos canales y confirmación de contraseña',
    (t) async {
      t.view.physicalSize = const Size(340, 650);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final api = _AuthServer();
      await _show(t, api);
      await _tap(t, 'Registrar un negocio');
      expect(find.text('Paso 1 de 3'), findsOneWidget);
      await _fill(t, ['local-shop', 'Centro']);
      await _tap(t, 'Continuar');
      await _fill(t, ['Mar', 'owner', email, phone]);
      await _tap(t, 'Enviar códigos');
      expect(api.calls.single, {
        'action': 'send',
        'purpose': 'signup',
        'tenant': 'local-shop',
        'login': 'owner',
        'email': email,
        'phone': '+525512345678',
      });
      expect(find.textContaining('identity-codes'), findsNothing);
      await _fill(t, ['123456', '789012', pw, 'incorrecta']);
      await _tap(t, 'Crear cuenta');
      expect(find.text('Las contraseñas no coinciden'), findsOneWidget);
      expect(api.calls.length, 1);
      await _fill(t, ['123456', '789012', pw, pw]);
      await _tap(t, 'Crear cuenta');
      expect(api.calls.last, {
        'register': true,
        'tenant': 'local-shop',
        'login': 'owner',
        'branchName': 'Centro',
        'name': 'Mar',
        'email': email,
        'phone': '+525512345678',
        'password': pw,
        'challenge': 'pending',
        'emailCode': '123456',
        'smsCode': '789012',
      });
      expect(find.text('Elige una sucursal'), findsOneWidget);
    },
  );
  testWidgets(
    'Recuperación y vinculación regresan al login sin conservar secretos',
    (t) async {
      final api = _AuthServer();
      await _show(t, api);
      for (final mode in ['reset', 'link']) {
        await _tap(
          t,
          mode == 'reset'
              ? 'Olvidé mi contraseña'
              : 'Verificar correo y celular',
        );
        await _fill(t, ['local-shop', 'owner', email, phone]);
        await _tap(t, 'Enviar códigos');
        expect(api.calls.last['purpose'], mode);
        await _fill(t, ['123456', '789012', pw, if (mode == 'reset') pw]);
        await _tap(
          t,
          mode == 'reset' ? 'Guardar contraseña' : 'Verificar datos',
        );
        expect(api.calls.last, {
          'action': mode,
          'tenant': 'local-shop',
          'login': 'owner',
          'email': email,
          'phone': '+525512345678',
          'challenge': 'pending',
          'emailCode': '123456',
          'smsCode': '789012',
          'password': pw,
        });
        expect(find.text('Iniciar sesión'), findsOneWidget);
        expect(
          t
              .widget<EditableText>(find.byType(EditableText).last)
              .controller
              .text,
          isEmpty,
        );
        expect((await SharedPreferences.getInstance()).getKeys(), isEmpty);
      }
    },
  );
  const recoveryKey = '00112233-' '44556677-' '8899AABB-' 'CCDDEEFF';
  testWidgets(
    'Sin correo, la clave de recuperación cambia la contraseña sin abrir sesión',
    (t) async {
      t.view.physicalSize = const Size(320, 640);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final api = _AuthServer()
        ..config = {'verification': false, 'recoveryKey': true}
        ..rejectKey = true;
      // A biometric vault error cannot hide an accepted password reset.
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(BiometricVault.channel, (call) async {
        if (call.method == 'available') return false;
        throw PlatformException(code: 'unavailable');
      });
      addTearDown(
        () => messenger.setMockMethodCallHandler(BiometricVault.channel, null),
      );
      await _show(t, api, saved: true);
      expect(find.text('Registrar un negocio'), findsNothing);
      await _tap(t, 'Olvidé mi contraseña');
      await _fill(t, ['local-shop', 'owner']);
      await _tap(t, 'Continuar');
      expect(api.calls, isEmpty);
      expect(find.text('Correo electrónico'), findsNothing);
      final field = find.byType(TextField).first;
      expect(t.widget<TextField>(field).obscureText, isTrue);
      expect(t.widget<TextField>(field).autofillHints, isNull);
      await _fill(t, ['123456', pw, pw]);
      await _tap(t, 'Guardar contraseña');
      expect(find.textContaining('Usa los 32'), findsOneWidget);
      expect(api.calls, isEmpty);
      await _fill(t, [recoveryKey, pw, pw]);
      await _tap(t, 'Guardar contraseña');
      expect(find.textContaining('Revisa el negocio'), findsOneWidget);
      expect(t.widget<TextField>(field).controller!.text, isEmpty);
      api.rejectKey = false;
      await t.enterText(field, recoveryKey);
      await _tap(t, 'Guardar contraseña');
      expect(api.calls.last, {
        'action': 'reset-key',
        'tenant': 'local-shop',
        'login': 'owner',
        'recoveryKey': recoveryKey,
        'password': pw,
      });
      expect(find.textContaining('genera una nueva clave'), findsOneWidget);
      expect(
        find.textContaining('No se pudo borrar la sesión'),
        findsOneWidget,
      );
      expect(find.text('Iniciar sesión'), findsOneWidget);
      expect(
        t.widget<TextField>(find.byType(TextField).last).controller!.text,
        isEmpty,
      );
      expect((await SharedPreferences.getInstance()).getKeys(), isEmpty);
    },
  );
  testWidgets(
    'Al fallar el envío o no llegar el código se puede cambiar de método',
    (t) async {
      final api = _AuthServer()
        ..config = {
          'verification': true,
          'recoveryKey': true,
          'emailOnly': true,
        }
        ..mailDown = true;
      await _show(t, api);
      await _tap(t, 'Olvidé mi contraseña');
      await _fill(t, ['local-shop', 'owner', email]);
      await _tap(t, 'Enviar código');
      expect(
        find.textContaining('No pudimos enviar el correo'),
        findsOneWidget,
      );
      await _tap(t, 'Usar clave de recuperación');
      expect(find.textContaining('No pudimos enviar el correo'), findsNothing);
      expect(find.text('Correo electrónico'), findsNothing);
      await _tap(t, 'Continuar');
      expect(find.text('Clave de recuperación'), findsOneWidget);
      await _fill(t, [recoveryKey, pw, pw]);
      await _tap(t, 'Usar correo');
      api.mailDown = false;
      await _tap(t, 'Enviar código');
      expect(find.text('Código del correo'), findsOneWidget);
      await _fill(t, ['123456', pw, pw]);
      await _tap(t, 'Usar clave de recuperación');
      for (final field in t.widgetList<TextField>(find.byType(TextField))) {
        expect(field.controller!.text, isEmpty);
      }
      final key = recoveryKey.replaceAll('-', '').toLowerCase();
      await _fill(t, [key, pw, pw]);
      await _tap(t, 'Guardar contraseña');
      expect(api.calls.last, {
        'action': 'reset-key',
        'tenant': 'local-shop',
        'login': 'owner',
        'recoveryKey': key,
        'password': pw,
      });
      expect(find.text('Iniciar sesión'), findsOneWidget);
    },
  );
  testWidgets('No se habilita alta de prueba en canales HTTPS', (t) async {
    final api = _AuthServer()..config = {'legacy': true};
    await _show(t, api);
    expect(find.text('Registrar un negocio'), findsNothing);
    expect(find.text('Olvidé mi contraseña'), findsNothing);
    expect(find.text('Continuar con Apple'), findsNothing);
    expect(find.text('Entrar'), findsOneWidget);
  });
  testWidgets(
    'Google y Apple requieren un origen permitido y código asociado al intento',
    (t) async {
      final api = _AuthServer();
      final browser = <String>[];
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      const channel = MethodChannel('point/sign-in');
      messenger.setMockMethodCallHandler(channel, (method) async {
        expect(method.method, 'open');
        browser.add(method.arguments as String);
        return true;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      await _show(t, api);
      await _tap(t, 'Continuar con Apple');
      await _fill(t, ['local-shop', 'owner']);
      api.redirect = 'https://appleid.apple.com.example.org/sso';
      await _tap(t, 'Abrir Apple');
      expect(browser, isEmpty);
      api.redirect = 'https://appleid.apple.com/auth/authorize';
      await _tap(t, 'Abrir Apple');
      expect(browser.single, api.redirect);
      await _tap(t, 'Paso anterior');
      await _tap(t, 'Volver al inicio de sesión');
      api.redirect = 'https://accounts.google.com/o/oauth2/v2/auth';
      await _tap(t, 'Continuar con Google');
      await _fill(t, ['local-shop', 'owner']);
      await _tap(t, 'Abrir Google');
      expect(api.calls.last, {
        'action': 'social',
        'provider': 'google',
        'tenant': 'local-shop',
        'login': 'owner',
      });
      expect(browser.last, api.redirect);
      await _fill(t, ['12345678']);
      await _tap(t, 'Entrar');
      expect(api.calls.last, {
        'register': false,
        'code': '12345678',
        'request': 'social-id',
      });
      expect(find.text('Elige una sucursal'), findsOneWidget);
    },
  );
}
