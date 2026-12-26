import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _AuthServer extends PosApi {
  _AuthServer({String url = 'https://point.example'}) : super(url);

  RecordMap config = {'verification': true, 'google': true, 'apple': true};
  String redirect =
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=fake';
  final calls = <RecordMap>[];

  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'me') {
      return {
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
      'send' => {'challenge': 'pending', 'local': true},
      'link' || 'reset' => {'ok': true},
      'social' => {'request': 'social-id', 'url': redirect},
      _ => throw StateError('unexpected'),
    };
  }

  @override
  Future<PosApi> login(RecordMap data, {bool register = false}) async {
    calls.add({'register': register, ...data});
    return this;
  }
}

Future<void> _show(WidgetTester t, _AuthServer api) async {
  SharedPreferences.setMockInitialValues({});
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
  const email = 'owner@example.org',
      phone = '55 1234 5678',
      pw = 'Clave de pruebas 12345';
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
  testWidgets('No se habilita alta de prueba en canales HTTPS', (t) async {
    final api = _AuthServer()..config = {'legacy': true};
    await _show(t, api);
    expect(find.text('Registrar un negocio'), findsNothing);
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
