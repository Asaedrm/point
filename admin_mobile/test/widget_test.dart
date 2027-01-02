import 'package:admin/api.dart';
import 'package:admin/main.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

class FakeApi implements AdminApi {
  bool admin = true, enabled = false, read = false, configured = true;
  bool enrollment = false, badPassword = false;
  final attempts = <Data>[];
  int logouts = 0, profiles = 0;
  Data? reply;
  final now = DateTime.now().millisecondsSinceEpoch;
  @override
  void close() {}
  @override
  Future<Data> call(String path, [Object? body]) async {
    switch (path) {
      case 'login':
        final credentials = body as Data;
        attempts.add(credentials);
        if (badPassword) throw const Failure(401);
        if (!enrollment) {
          if (!credentials.containsKey('otp')) {
            return {'twoFactorRequired': true};
          }
          if (credentials['otp'] != '123456') throw const Failure(401);
        }
        return {
          'expires': now + 3600000,
          'scope': {'role': 'owner'},
          'enrollmentRequired': enrollment,
        };
      case 'me':
        profiles++;
        return {'twoFactor': true, 'superAdmin': admin};
      case 'platform/alerts':
        return {
          'now': now,
          'blocked': 1,
          'conflicts': 2,
          'clients': {if (configured) 'android': <String, dynamic>{}},
          'destination': enabled
              ? {'platform': 'android', 'expires': now + 86400000}
              : null,
          'rows': [
            for (final (kind, count, minutes) in [
              ('blocked', 1, 0),
              ('business', 14, 4),
              ('inventory', 37, 11),
              ('trialPlus', 3, 16),
              ('install', 51, 20),
            ])
              {
                'kind': kind,
                'total': count,
                'day': now ~/ 86400000,
                'at': now - minutes * 60000,
                'seen': read ? count : 0,
              },
          ],
        };
      case 'platform/alerts-device':
        enabled = (body as Data)['action'] == 'enable';
        return {};
      case 'platform/alerts-read':
        read = true;
        return {};
      case 'support/cases':
        return {
          'rows': [
            {
              'id': 'id',
              'subject': 'Caso de prueba',
              'channel': 'wallet',
              'created': now,
              'priority': 'blocked',
            },
          ],
        };
      case 'support/thread':
        return {
          'case': {'subject': 'Caso de prueba', 'state': 'open', 'version': 1},
          'messages': [
            {'sender': 'wallet', 'at': now, 'message': 'Mi ticket no aparece'},
          ],
        };
      case 'support/reply':
        reply = body as Data;
        return {};
      case 'logout':
        logouts++;
        return {};
      default:
        throw StateError(path);
    }
  }
}

class FakePush extends Push {
  bool permitted = false;
  int calls = 0;
  @override
  String get platform => 'android';
  @override
  Future<void> connect(Data config, void Function(bool) receive) async {}
  @override
  Future<String?> register() async {
    calls++;
    return permitted ? 'a' * 22 : null;
  }
}

Future<void> credentials(
  WidgetTester tester,
  FakeApi api,
  FakePush push,
) async {
  tester.view.physicalSize = const Size(375, 812);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    AdminApp(apiFactory: () => api, pushFactory: () => push),
  );
  await tester.pumpAndSettle();
  expect(find.text('Código del autenticador'), findsNothing);
  expect(find.byType(TextField), findsNWidgets(3));
  const fields = ['plataforma', 'titular', 'contraseña'];
  for (int i = 0; i < fields.length; i++) {
    await tester.enterText(find.byType(TextField).at(i), fields[i]);
  }
  await tap(tester, 'Continuar');
  expect(api.attempts.single.containsKey('otp'), isFalse);
}

Future<void> signIn(WidgetTester tester, FakeApi api, FakePush push) async {
  await credentials(tester, api, push);
  expect(find.text('Código del autenticador'), findsOneWidget);
  expect(find.byType(TextField), findsOneWidget);
  expect(api.profiles, 0);
  await tester.enterText(find.byType(TextField), '123456');
  await tap(tester, 'Entrar a Admin');
  expect(api.attempts.last, {...api.attempts.first, 'otp': '123456'});
}

Future<void> tap(WidgetTester tester, String text) async {
  final button = find.text(text).first;
  await tester.ensureVisible(button);
  await tester.pumpAndSettle();
  await tester.tap(button);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('Una contraseña incorrecta no abre la verificación', (
    tester,
  ) async {
    final api = FakeApi()..badPassword = true;
    await credentials(tester, api, FakePush());
    expect(find.textContaining('Revisa tu identificador'), findsOneWidget);
    expect(find.text('Código del autenticador'), findsNothing);
    expect(api.profiles, 0);
  });
  testWidgets(
    'El primer acceso explica el alta web y cierra la sesión limitada',
    (tester) async {
      final api = FakeApi()..enrollment = true;
      await credentials(tester, api, FakePush());
      expect(
        find.textContaining('Primero configura el autenticador'),
        findsOneWidget,
      );
      expect(find.text('Código del autenticador'), findsNothing);
      expect(api.profiles, 0);
      expect(api.logouts, 1);
    },
  );
  testWidgets('El segundo paso permite reintentar sin mostrar la contraseña', (
    tester,
  ) async {
    final api = FakeApi();
    await credentials(tester, api, FakePush());
    expect(find.text('Contraseña'), findsNothing);
    await tester.enterText(find.byType(TextField), '123');
    await tap(tester, 'Entrar a Admin');
    expect(api.attempts, hasLength(1));
    await tester.enterText(find.byType(TextField), '000000');
    await tap(tester, 'Entrar a Admin');
    expect(find.textContaining('Código incorrecto'), findsOneWidget);
    expect(
      tester.widget<TextField>(find.byType(TextField)).controller!.text,
      isEmpty,
    );
    expect(api.profiles, 0);
    await tester.enterText(find.byType(TextField), '123456');
    await tap(tester, 'Entrar a Admin');
    expect(find.text('Actividad'), findsOneWidget);
    expect(api.profiles, 1);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('Al volver del autenticador se borra la contraseña', (
    tester,
  ) async {
    final api = FakeApi();
    await credentials(tester, api, FakePush());
    await tap(tester, 'Volver al inicio de sesión');
    expect(find.text('Código del autenticador'), findsNothing);
    expect(
      tester.widget<TextField>(find.byType(TextField).last).controller!.text,
      isEmpty,
    );
    expect(api.profiles, 0);
  });
  testWidgets('La verificación caduca después de dos minutos', (tester) async {
    await credentials(tester, FakeApi(), FakePush());
    await tester.pump(const Duration(minutes: 2));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('El tiempo de verificación terminó'),
      findsOneWidget,
    );
    expect(find.text('Código del autenticador'), findsNothing);
  });
  testWidgets('Rechaza perfiles sin acceso y no solicita permisos', (
    tester,
  ) async {
    final push = FakePush();
    final api = FakeApi()..admin = false;
    await signIn(tester, api, push);
    expect(api.logouts, 1);
    expect(find.text('Actividad'), findsNothing);
    expect(find.textContaining('Revisa tu cuenta'), findsOneWidget);
    expect(push.calls, 0);
  });
  testWidgets('Filtra, marca avisos y muestra el catálogo sin Firebase', (
    tester,
  ) async {
    final api = FakeApi()..configured = false;
    await signIn(tester, api, FakePush());
    expect(find.text('1 bloqueo abierto'), findsOneWidget);
    await tap(tester, 'Inventario');
    expect(find.text('Negocios nuevos'), findsNothing);
    await tap(tester, 'Aportes al catálogo global');
    expect(find.textContaining('2 códigos'), findsOneWidget);
    expect(api.read, true);
    await tester.tapAt(const Offset(20, 50));
    await tester.pumpAndSettle();
    await tap(tester, 'Sin leer');
    expect(find.text('Estás al día'), findsOneWidget);
    await tap(tester, 'Avisos');
    expect(find.textContaining('Falta configurar'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('Push requiere consentimiento y permite cancelar el destino', (
    tester,
  ) async {
    final push = FakePush();
    final api = FakeApi();
    await signIn(tester, api, push);
    await tap(tester, 'Avisos');
    expect(push.calls, 0);
    await tap(tester, 'Activar en este teléfono');
    expect(find.textContaining('Permite los avisos'), findsOneWidget);
    expect(api.enabled, false);
    push.permitted = true;
    await tap(tester, 'Activar en este teléfono');
    expect(api.enabled, true);
    await tap(tester, 'Desactivar avisos de la cuenta');
    expect(api.enabled, false);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('Un bloqueo abre el hilo y permite responder', (tester) async {
    final api = FakeApi();
    await signIn(tester, api, FakePush());
    await tap(tester, '1 bloqueo abierto');
    await tap(tester, 'Caso de prueba');
    expect(find.text('Mi ticket no aparece'), findsOneWidget);
    await tester.enterText(
      find.byType(TextField),
      '¿Puedes actualizar el historial?',
    );
    await tap(tester, 'Responder y dejar en espera');
    expect(api.reply?['version'], 1);
    expect(api.reply?['state'], 'waiting');
    await tester.tap(find.byTooltip('Cerrar sesión'));
    await tester.pumpAndSettle();
    expect(find.text('Iniciar sesión'), findsOneWidget);
  });
}
