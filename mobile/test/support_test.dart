import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/business_views.dart';
import 'package:point/store.dart';
import 'package:point/support.dart';
import 'package:point/support_views.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

const _id = 'aaaabbbbccccdddd1111222233334444';
const _at = 1800012345000;
const _subject = 'Ayuda con el lector';
const _body = 'Se desconectó al leer la primera etiqueta.';
const _reply = 'Reinicié el lector y ya funciona.';

class _Api extends Server {
  final calls = <RecordMap>[];
  final failures = <String, int>{};
  final ticket = <String, dynamic>{
    'id': _id,
    'tenant': 'acme',
    'branchId': 'north',
    'branch': 'Norte',
    'channel': 'merchant',
    'version': 2,
    'state': 'waiting',
    'priority': 'normal',
    'unread': true,
    'updated': _at,
    'category': 'labels',
    'subject': _subject,
  };
  bool older = false, more = false, empty = false, disabled = false;
  String sender = 'support';
  String? replied;

  List<RecordMap> sent(String path) =>
      calls.where((r) => r['path'] == path).toList();

  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (!path.startsWith('support/')) return super.request(path, data);
    final action = path.split('/').last;
    calls.add({'path': action, ...data!});
    final failure = failures.remove(action);
    if (failure != null) throw PosFailure(failure);
    switch (action) {
      case 'cases':
        return {
          'rows': [
            if (!empty) {...ticket},
          ],
          'unread': ticket['unread'] ? 1 : 0,
          'more': more && data['offset'] == 0,
          if (disabled) 'creationDisabled': true,
        };
      case 'thread':
        final first = data['before'] == 0;
        if (first) ticket['unread'] = false;
        return {
          'case': {...ticket},
          'messages': <RecordMap>[
            if (!first || !older)
              {'seq': 1, 'sender': 'merchant', 'at': _at, 'message': _body},
            if (first)
              {
                'seq': 2,
                'sender': sender,
                'at': _at,
                'message': 'Reinicia el lector.',
              },
            if (first && replied != null)
              {'seq': 3, 'sender': 'merchant', 'at': _at, 'message': replied},
          ],
          'more': older && first,
          'unread': 0,
        };
      case 'create':
        empty = false;
        ticket['subject'] = data['subject'];
        ticket['priority'] = data['priority'];
        return {'id': _id};
      case 'reply':
        replied = data['message'];
        ticket['state'] = 'open';
        ticket['version']++;
        return {'id': _id};
      default:
        throw StateError('Solicitud inesperada');
    }
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late SharedPreferences prefs;
  late _Api api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    api = _Api();
  });

  Future<Store> open([String role = 'cashier']) =>
      PosSync.open(prefs, api, profile(role));

  Future<String> create(SupportDesk desk, String branch) => desk.create(
    branchId: branch,
    category: 'labels',
    subject: _subject,
    message: _body,
    blocked: true,
  );

  test(
    'El personal solo puede usar su sucursal y rechaza datos ajenos o internos',
    () async {
      final denied = throwsA(
        isA<PosFailure>().having((e) => e.status, 'HTTP', 403),
      );
      final db = await open('manager');
      db.pos!.profile['branches'] = profile()['branches'];
      final desk = SupportDesk(db.pos!);
      expect(desk.branches, {'north': 'Norte'});
      await expectLater(create(desk, 'south'), denied);
      expect(api.calls, isEmpty);
      final valid = {...api.ticket};
      for (final invalid in [
        {'branchId': 'south'},
        {'tenant': 'otro'},
        {'channel': 'wallet'},
        {'routing': {}},
      ]) {
        api.ticket.addAll(invalid);
        await expectLater(desk.inbox(), denied);
        await expectLater(desk.thread(_id), denied);
        api.ticket
          ..clear()
          ..addAll(valid);
      }
      api.sender = 'internal';
      await expectLater(desk.thread(_id), denied);
      expect(db.pos!.pending, 0);
      expect(jsonEncode(db.state), isNot(contains(_body)));
    },
  );

  test('El propietario elige sucursal y un envío incierto reutiliza el identificador', () async {
    final db = await open('owner');
    final desk = SupportDesk(db.pos!);
    expect(desk.branches, {'north': 'Norte', 'south': 'Sur'});
    api.failures['create'] = 503;
    await expectLater(create(desk, 'south'), throwsA(isA<PosFailure>()));
    expect(await create(desk, 'south'), _id);
    expect(api.calls[0], api.calls[1]);
    expect(api.calls.first, {
      'path': 'create',
      'branch': 'south',
      'category': 'labels',
      'subject': _subject,
      'message': _body,
      'priority': 'blocked',
      'requestId': matches(RegExp(r'^[a-f0-9]{32}$')),
    });
    await create(desk, 'south');
    expect(api.calls.last['requestId'], isNot(api.calls.first['requestId']));
    expect(db.pos!.pending, 0);
    expect(prefs.getString(db.pos!.key), isNot(contains(_body)));
  });

  test(
    'La validación evita tarjetas, claves, límites y caracteres de control',
    () {
      for (final secret in ['0000-0000 0000-0', 'a' * 40, 'una\tclave']) {
        expect(supportText(secret, 2, 100), isNotNull);
      }
      expect(supportText(' hola ', 8, 1600), isNotNull);
      expect(supportText('💡' * 100, 4, 100), isNull);
      expect(supportText('💡' * 101, 4, 100), isNotNull);
      expect(supportText('Un detalle\notro detalle', 8, 1600), isNull);
    },
  );

  Future<void> tap(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pumpAndSettle();
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  Future<Store> launch(
    WidgetTester tester, {
    String role = 'cashier',
    Future<void> Function()? revoked,
  }) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final db = await open(role);
    await tester.pumpWidget(
      MaterialApp(
        theme: pointTheme(Brightness.dark),
        home: Scaffold(
          body: BusinessMenu(db, save: () {}, onRevoked: revoked),
        ),
      ),
    );
    await tap(tester, find.text('Casos de soporte'));
    return db;
  }

  testWidgets(
    'Búsqueda, paginación, lectura y respuestas anteriores en teléfono estrecho',
    (t) async {
      api.more = api.older = true;
      await launch(t);
      expect(find.text('Mis casos'), findsOneWidget);
      expect(find.text('1 caso sin leer'), findsOneWidget);
      await t.enterText(find.byType(TextField), 'lector');
      await tap(t, find.text('En espera de respuesta').first);
      await tap(t, find.text('Siguiente'));
      expect(api.calls.last, {
        'path': 'cases',
        'state': 'waiting',
        'search': 'lector',
        'offset': 25,
      });
      await tap(t, find.text(_subject));
      expect(find.text('Reinicia el lector.'), findsOneWidget);
      expect(find.text(_body), findsNothing);
      await tap(t, find.text('Ver mensajes anteriores'));
      expect(api.calls.last, {
        'path': 'thread',
        'channel': 'merchant',
        'id': _id,
        'before': 2,
      });
      expect(find.text(_body), findsOneWidget);
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
      expect(find.text('Mis casos'), findsOneWidget);
      expect(find.text('1 caso sin leer'), findsNothing);
      expect(t.takeException(), isNull);
    },
  );

  testWidgets('Un alta confirmada no se repite si falla la lectura posterior', (
    t,
  ) async {
    api.empty = true;
    api.failures['cases'] = 503;
    final db = await launch(t, role: 'owner');
    expect(find.textContaining('Comprueba tu conexión'), findsOneWidget);
    await tap(t, find.text('Reintentar'));
    expect(find.text('Aún no hay casos.'), findsOneWidget);
    await tap(t, find.text('Nuevo caso'));
    await tap(t, find.text('Norte'));
    await tap(t, find.text('Sur').last);
    await tap(t, find.byType(SwitchListTile));
    await t.enterText(find.byType(TextFormField).first, _subject);
    await t.enterText(find.byType(TextFormField).last, '0000-0000-0000-0000');
    await tap(t, find.text('Enviar caso'));
    expect(api.sent('create'), isEmpty);
    await t.enterText(find.byType(TextFormField).last, _body);
    api.failures['thread'] = 503;
    await tap(t, find.text('Enviar caso'));
    expect(api.sent('create').single['branch'], 'south');
    expect(api.sent('create').single['priority'], 'blocked');
    expect(find.textContaining('Se guardó el mensaje.'), findsOneWidget);
    await tap(t, find.text('Reintentar'));
    expect(find.text('Operación bloqueada'), findsOneWidget);
    expect(api.sent('create'), hasLength(1));
    expect(db.pos!.pending, 0);
    expect(t.takeException(), isNull);
  });

  testWidgets(
    'Un conflicto conserva el mensaje y obliga a revisar la versión antes de reabrir',
    (t) async {
      await launch(t);
      await tap(t, find.text(_subject));
      await t.enterText(find.byType(TextFormField), _reply);
      api.failures['reply'] = 409;
      await tap(t, find.text('Enviar respuesta'));
      expect(find.textContaining('El caso cambió'), findsOneWidget);
      expect(find.text(_reply), findsOneWidget);
      expect(
        t.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNull,
      );
      api.ticket.addAll({'version': 3, 'state': 'resolved'});
      await tap(t, find.byTooltip('Actualizar'));
      api.failures['reply'] = 503;
      await tap(t, find.text('Reabrir y responder'));
      expect(find.textContaining('No se confirmó el envío'), findsOneWidget);
      await tap(t, find.text('Reabrir y responder'));
      final calls = api.sent('reply');
      expect(calls[1], calls[2]);
      expect(calls.last, {
        'path': 'reply',
        'id': _id,
        'channel': 'merchant',
        'version': 3,
        'state': 'open',
        'internal': false,
        'message': _reply,
        'requestId': isA<String>(),
      });
      expect(find.text(_reply), findsOneWidget);
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'En una tablet se puede seguir un caso durante una pausa de altas y conservar un borrador',
    (t) async {
      api.disabled = true;
      await launch(t);
      t.view.physicalSize = const Size(1024, 768);
      await t.pumpAndSettle();
      expect(find.text('Nuevo caso'), findsNothing);
      await tap(t, find.text(_subject));
      await t.enterText(find.byType(TextFormField), _reply);
      api.failures['reply'] = 429;
      await tap(t, find.text('Enviar respuesta'));
      expect(find.textContaining('Espera un minuto'), findsOneWidget);
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
      await tap(t, find.text('Seguir escribiendo'));
      expect(find.text(_reply), findsOneWidget);
      await tap(t, find.byType(BackButton));
      await tap(t, find.text('Descartar'));
      await tap(t, find.text(_subject));
      expect(find.text(_reply), findsNothing);
      expect(api.sent('reply'), hasLength(1));
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'La sesión revocada descarta la conversación y vuelve a la caja',
    (t) async {
      int closed = 0;
      await launch(
        t,
        revoked: () async {
          closed++;
        },
      );
      await tap(t, find.text(_subject));
      api.failures['thread'] = 401;
      await tap(t, find.byTooltip('Actualizar'));
      expect(closed, 1);
      expect(find.byType(SupportPage), findsNothing);
      expect(find.text(_body), findsNothing);
    },
  );
}
