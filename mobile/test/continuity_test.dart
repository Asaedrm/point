import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart' hide fail;
import 'package:material_ui/material_ui.dart';
import 'package:point/credit_views.dart';
import 'package:point/external_payments.dart';
import 'package:point/point_sheet.dart';
import 'package:point/sales.dart';
import 'package:point/sheets.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:point/till.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

const _customer = <String, dynamic>{
  'id': 12,
  'name': 'Cliente privada',
  'version': 3,
  'balance': 2000,
  'overdue': 0,
  'reserved': 100,
  'limit': 5000,
  'blocked': false,
  'linked': true,
  'consent': false,
};

class _Api extends Server {
  _Api() {
    availableProducts = [
      {
        'id': 7,
        'name': 'Pan',
        'price': 1000,
        'stock': 10,
        'category': 'Básicos',
        'code': '007',
        'version': 1,
        'min': 2,
        'image': '',
      },
    ];
  }
  bool loseReply = false, refuse = false, allowedNotice = false;
  bool visibleInWallet = false;
  int attempts = 0;
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path.startsWith('snapshot')) {
      final reply = await super.request(path, data);
      reply['branch']['continuity'] = true;
      reply['branch']['shared'] = false;
      return reply;
    }
    if (path == 'credit-list') {
      final header = {'enabled': true, 'today': '2026-12-30'};
      if (data?['id'] == null) {
        return {
          ...header,
          'balance': 2000,
          'overdue': 0,
          'chargedToday': 0,
          'paidToday': 0,
          'accounts': [_customer],
        };
      }
      return {
        ...header,
        'account': <String, dynamic>{..._customer, 'consent': allowedNotice},
        'debts': [
          <String, dynamic>{
            'ticket': -1,
            'due': '2027-01-03',
            'original': 2000,
            'outstanding': 2000,
          },
        ],
        'events': [],
        'cases': allowedNotice
            ? []
            : [
                <String, dynamic>{
                  'id': 10,
                  'ticket': -1,
                  'at': 1723050400000,
                  'question': '¿Cuándo se abrió?',
                  'visibleInWallet': visibleInWallet,
                  'answer': null,
                },
              ],
        'canRemind': allowedNotice,
        'reminderReason': 'Aclaración abierta.',
        'startHour': 9,
        'endHour': 19,
      };
    }
    final now = DateTime.now().millisecondsSinceEpoch;
    if (path == 'continuity-list') {
      if (data?['attempt'] != null) {
        attempts++;
        final result = posted[data!['attempt']];
        return {'found': result != null, 'result': ?result};
      }
      if (data?['rows'] != null) {
        return {
          'valid': true,
          'count': 2,
          'errors': [],
          'tickets': [10, 11],
          'total': 16850,
        };
      }
      return {
        'external': [
          for (final (index, payment) in readStatement(
            statementTemplate,
          ).items.indexed)
            <String, dynamic>{
              ...payment,
              'ticket': 10 + index,
              'at': now,
              'box': 'Caja A',
              'matchedAt': posted.values.any((v) => v['action'] == 'match')
                  ? now
                  : null,
              'refunded': 0,
            },
        ],
        'reservations': [],
        'now': now,
        'canReconcile': true,
      };
    }
    if (path != 'continuity' && path != 'sales') {
      return super.request(path, data);
    }
    final body = data!;
    writes.add({'path': path, 'data': body});
    if (refuse) throw const PosFailure(409);
    final reply = posted.putIfAbsent(body['requestId'], () {
      if (path == 'continuity') {
        final action = body['action'];
        return {
          'id': 42,
          'at': now,
          'action': action,
          'now': now,
          if (action == 'match') ...{'total': 16850, 'count': 2},
          if (action == 'reserve')
            'reservation': <String, dynamic>{
              'id': 42,
              'box': body['box'],
              'shiftId': body['shiftId'],
              'amount': body['amount'],
              'remaining': body['amount'],
              'due': body['due'],
              'account': body['account'],
              'name': _customer['name'],
              'mine': true,
              'next': 1,
              'expires': now + 4 * 3600000,
            },
        };
      }
      final credit = body['credit'];
      final method = credit == null
          ? (body['payments'] as Map).keys.single
          : 'Fiado';
      return {
        ...body,
        'at': now,
        'method': method,
        'id': 300 + posted.length,
        'total': 1000,
        if (credit != null)
          'credit': <String, dynamic>{
            'original': 1000,
            'outstanding': 1000,
            'id': credit['id'],
            'due': credit['due'],
            'provisional': provisionalFolio(RecordMap.from(credit)),
          }
        else
          'external': <String, dynamic>{...body['external'], 'method': method},
      };
    });
    if (loseReply) {
      loseReply = false;
      throw const PosFailure(503);
    }
    return reply;
  }
}

void main() {
  late _Api api;
  late SharedPreferences prefs;
  late Store db;
  late PosSync pos;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    api = _Api();
    db = await PosSync.open(prefs, api, profile());
    pos = db.pos!;
  });
  Future<RecordMap> reserve() => pos.continuityChange({
    'action': 'reserve',
    'account': 12,
    'version': 3,
    'amount': 2500,
    'due': '2027-01-04',
  });

  test('CSV respeta ceros, pesos y alias y señala errores por fila sin datos bancarios', () {
    final data = readStatement(
      '\uFEFFimporte;medio;referencia\r\n12,50;SPEI;00004\r\n9;Terminal;A/B-1',
    );
    expect(data.valid, true);
    expect(data.items.first, {
      'amount': 1250,
      'method': 'Transferencia',
      'reference': '00004',
    });
    expect(data.items.last['method'], 'Tarjeta');
    expect(
      readStatement(
        '$statementTemplate\nTarjeta;t;2\nTarjeta,t-123456,10\nSPEI,abc,0',
      ).errors.map((e) => e['row']),
      [3, 4, 5],
    );
    expect(
      () => readStatement('medio,referencia,importe,nombre\nTarjeta,0009,1,A'),
      throwsFormatException,
    );
    expect(
      () => readStatement(statementTemplate + '\nTarjeta,003,1' * 499),
      throwsFormatException,
    );
  });
  test('El cliente limita gestión y conciliación según permisos', () async {
    final cashier = (await PosSync.open(prefs, api, profile('cashier'))).pos!;
    await expectLater(cashier.continuityList(statement: []), throwsStateError);
    for (final action in [
      'reserve',
      'release',
      'consent',
      'match',
      'dispute',
      'resolve',
      'remind',
    ]) {
      await expectLater(
        cashier.continuityChange({'action': action}),
        throwsStateError,
      );
    }
    expect(api.writes, isEmpty);
    expect(creditBlock(_customer, 2901), isNotNull);
  });
  test('Pago externo siempre verificado, total, sin pago integrado y recuperable con la misma referencia', () async {
    db.add(db.products.single);
    await expectLater(
      pos.externalSale('Tarjeta', 'T-002', verified: false),
      throwsStateError,
    );
    await expectLater(
      pos.externalSale('Tarjeta', 'ok', verified: true),
      throwsStateError,
    );
    expect(api.writes, isEmpty);
    api.loseReply = true;
    await expectLater(
      pos.externalSale('Tarjeta', 'T-002', verified: true),
      throwsA(isA<PosFailure>()),
    );
    final body = api.writes.single['data'];
    expect(body['paymentRef'], isNull);
    expect(body['payments'], {'Tarjeta': 1000});
    expect(pos.counterDraft, isNotNull);
    final reopened = (await PosSync.open(prefs, api, profile())).pos!;
    expect((await reopened.recoverCounter())['external']['verified'], true);
    expect(reopened.pending, 0);
    expect(api.writes, hasLength(1));
    expect(api.attempts, 1);
  });
  test('El cupo caduca, limita el saldo y evita exportar clave, personas o saldos de terceros', () async {
    await reserve();
    final cap = pos.preparedCredit.single;
    final device = api.writes.single['data']['device'] as String;
    expect(
      pos.unavailableCredit(cap, 1, clock: cap['clock'] - 1),
      contains('hora'),
    );
    expect(
      pos.unavailableCredit(cap, 1, clock: cap['clock'] + 4 * 3600000),
      contains('vencido'),
    );
    expect(pos.unavailableCredit(cap, 2501), contains('no cubre'));
    db.add(db.products.single);
    expect((await pos.spendPrepared(42))['provisional'], 'R42-1');
    expect(jsonEncode(pos.queue), isNot(contains(device)));
    expect(prefs.getString(pos.key), isNot(contains(device)));
    expect(prefs.getString(pos.key), isNot(contains('Cliente privada')));
    expect(pos.preparedCredit.single['remaining'], 1500);
    expect(db.products.single['stock'], 9);
    expect(api.writes, hasLength(1));
  });
  test('Respuesta perdida y rechazo conservan folio, inventario y cupo sin descartes ni doble venta', () async {
    await reserve();
    for (var i = 0; i < 2; i++) {
      db.add(db.products.single);
      await pos.spendPrepared(42);
    }
    api.refuse = true;
    await pos.sync();
    expect(pos.pending, 2);
    expect(pos.rejected, false);
    expect(pos.error, contains('R42-1'));
    expect(pos.preparedCredit.single['remaining'], 500);
    expect(db.products.single['stock'], 8);
    api.refuse = false;
    api.loseReply = true;
    await pos.sync();
    expect(pos.pending, 2);
    await pos.sync();
    expect(pos.pending, 0, reason: pos.error);
    expect(api.posted, hasLength(3));
    expect(api.writes.skip(1).map((e) => e['data']['credit']['seq']), [
      1,
      1,
      2,
    ]);
  });
  test('El aviso usa un enlace privado sin identificador y recupera solo el comprobante', () async {
    final msg = await noticeText(db, _customer, 'Saldo por revisar');
    expect(msg, 'Saldo por revisar\nhttps://point.example/#fiado');
    expect(
      await noticeText(db, {'linked': false}, 'Sin vínculo'),
      'Sin vínculo',
    );
    api.loseReply = true;
    await expectLater(
      pos.continuityChange({
        'action': 'remind',
        'account': 12,
        'version': 3,
        'message': 'Saldo por revisar',
      }),
      throwsA(isA<PosFailure>()),
    );
    expect(prefs.getString(pos.key), isNot(contains('Saldo por revisar')));
    expect((await pos.recoverContinuity())['id'], 42);
    expect(api.writes, hasLength(1));
  });
  Future<void> reopen() async {
    db = await PosSync.open(prefs, api, profile());
    pos = db.pos!;
  }

  const screenshots = bool.fromEnvironment('POINT_CAPTURE_CONTINUITY');
  final boundary = GlobalKey();
  Future<void> capture(WidgetTester t, String name) async {
    if (!screenshots) return;
    await t.runAsync(() async {
      final layer =
          boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final image = await layer.toImage(pixelRatio: 2);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      final out = File('build/marketing/$name.png');
      out.parent.createSync(recursive: true);
      out.writeAsBytesSync(bytes!.buffer.asUint8List());
      image.dispose();
    });
  }

  Future<void> open(WidgetTester t, Widget home) async {
    if (screenshots) {
      await t.runAsync(() async {
        final sdk = Platform.environment['FLUTTER_ROOT'] ?? '../.tools/flutter';
        for (final row in {
          'Roboto': [
            'Roboto-Regular.ttf',
            'Roboto-Medium.ttf',
            'Roboto-Bold.ttf',
          ],
          'MaterialIcons': ['MaterialIcons-Regular.otf'],
        }.entries) {
          final loader = FontLoader(row.key);
          for (final font in row.value) {
            final data = File('$sdk/bin/cache/artifacts/material_fonts/$font')
                .readAsBytesSync();
            loader.addFont(Future.value(ByteData.sublistView(data)));
          }
          await loader.load();
        }
      });
    }
    t.view.physicalSize = screenshots
        ? const Size(390, 844)
        : const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(() {
      t.view.resetPhysicalSize();
      t.view.resetDevicePixelRatio();
    });
    await t.pumpWidget(
      RepaintBoundary(
        key: boundary,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: pointTheme(Brightness.light),
          home: home,
        ),
      ),
    );
    await t.pumpAndSettle();
  }

  Future<void> tap(WidgetTester t, String label) async {
    final target = find.text(label).last;
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
  }

  Future<void> checkout(WidgetTester t) async {
    db.add(db.products.single);
    if (screenshots) {
      await db.setQuickDesk(true);
      await open(
        t,
        Scaffold(
          body: Builder(
            builder: (ctx) => SaleDesk(
              Till(db, null),
              link: () {},
              checkout: (till) =>
                  showPointSheet<RecordMap>(ctx, builder: (_) => Payment(till)),
              save: () {},
              selectBox: () {},
              onReturn: (_) {},
            ),
          ),
        ),
      );
      await tap(t, 'Cobrar');
      return;
    }
    await open(
      t,
      Scaffold(
        body: Builder(
          builder: (ctx) => TextButton(
            onPressed: () => showPointSheet<RecordMap>(
              ctx,
              builder: (_) => Payment(Till(db, null)),
            ),
            child: const Text('Iniciar cobro'),
          ),
        ),
      ),
    );
    await tap(t, 'Iniciar cobro');
  }

  testWidgets(
    'Exacto limpia el aviso de efectivo antes de volver al pago externo',
    (t) async {
      await reopen();
      await checkout(t);
      await t.enterText(find.byKey(const ValueKey('Efectivo-Efectivo')), '4');
      await t.pumpAndSettle();
      await tap(t, 'Transferencia o terminal externa');
      final warning = find.textContaining('Borra el efectivo recibido');
      expect(warning, findsOneWidget);
      await tap(t, 'Exacto');
      expect(warning, findsNothing);
      expect(api.writes, isEmpty);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'El pago externo requiere marcar verificación después de escribir la referencia',
    (t) async {
      await reopen();
      await checkout(t);
      await tap(t, 'Transferencia o terminal externa');
      await t.enterText(find.byType(TextFormField).last, 'SPEI-0001');
      await t.pumpAndSettle();
      expect(api.writes, isEmpty);
      final checkbox = find.byType(CheckboxListTile).last;
      await t.ensureVisible(checkbox);
      await t.tap(checkbox);
      await t.pumpAndSettle();
      await capture(t, 'pago-externo');
      await tap(t, 'Registrar pago externo');
      expect(find.text('Pago externo registrado'), findsOneWidget);
      await tap(t, 'Listo');
      expect(api.writes.single['data']['payments'], {'Transferencia': 1000});
      expect(db.cart, isEmpty);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'Cupo reservado desde cobro entrega comprobante provisional sin anticipo',
    (t) async {
      await reopen();
      await reserve();
      await checkout(t);
      await tap(t, 'Usar cupo sin conexión');
      await capture(t, 'cupo-offline');
      await tap(t, 'Fiar ${money(1000)}');
      await tap(t, 'Confirmar venta provisional');
      expect(find.textContaining('R42-1'), findsWidgets);
      await tap(t, 'Listo');
      expect(pos.pending, 1);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'Aclaraciones suspenden el aviso y la autorización exige confirmación expresa',
    (t) async {
      await reopen();
      await open(t, CreditBook(db));
      await tap(t, 'Cliente privada · #12');
      expect(find.text('Recordar pago'), findsNothing);
      expect(find.text('Aclaración abierta.'), findsOneWidget);
      await tap(t, 'Registrar permiso del cliente');
      final btn = find.widgetWithText(FilledButton, 'Guardar autorización');
      expect(t.widget<FilledButton>(btn).onPressed, isNull);
      final checkbox = find.byType(CheckboxListTile).last;
      await t.ensureVisible(checkbox);
      await t.tap(checkbox);
      await t.pumpAndSettle();
      await tap(t, 'Guardar autorización');
      expect(api.writes.single['data']['enabled'], true);
      expect(t.takeException(), isNull);
    },
  );
  for (final linked in [false, true]) {
    testWidgets('Folio #10 se contesta en ${linked ? 'Wallet' : 'tienda'}', (
      t,
    ) async {
      await reopen();
      api.visibleInWallet = linked;
      await open(t, CreditBook(db));
      await tap(t, 'Cliente privada · #12');
      final folio = find.textContaining('Folio #10');
      expect(folio, findsOneWidget);
      await t.ensureVisible(folio);
      await t.pumpAndSettle();
      await t.tap(folio);
      await t.pumpAndSettle();
      expect(
        find.textContaining(
          linked
              ? 'se verá en la Wallet'
              : 'Entrega la respuesta en el mostrador',
        ),
        findsOneWidget,
      );
      expect(api.writes, isEmpty);
      expect(t.takeException(), isNull);
    });
  }
  testWidgets(
    'Compartir abre el selector solo después de editar y confirmar el recordatorio',
    (t) async {
      await reopen();
      api.allowedNotice = true;
      final shares = <String>[];
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      const channel = MethodChannel('point/share');
      messenger.setMockMethodCallHandler(channel, (call) async {
        shares.add(call.arguments as String);
        return true;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      await open(t, CreditBook(db));
      await tap(t, 'Cliente privada · #12');
      await tap(t, 'Recordar pago');
      await t.enterText(
        find.byType(TextFormField).last,
        'Revisa tu saldo en Wallet, por favor.',
      );
      await t.pumpAndSettle();
      expect(api.writes, isEmpty);
      expect(shares, isEmpty);
      await tap(t, 'Preparar y compartir');
      expect(
        api.writes.single['data']['message'],
        'Revisa tu saldo en Wallet, por favor.',
      );
      expect(
        shares.single,
        'Revisa tu saldo en Wallet, por favor.\nhttps://point.example/#fiado',
      );
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'Conciliación separa vista previa y confirmación en móvil angosto',
    (t) async {
      await reopen();
      await open(t, ExternalPayments(db));
      await tap(t, 'Pegar extracto');
      await t.enterText(find.byType(TextFormField).last, statementTemplate);
      await tap(t, 'Comparar con ventas');
      expect(api.writes, isEmpty);
      expect(find.textContaining('Ticket #10'), findsWidgets);
      await capture(t, 'conciliar-extracto');
      await tap(t, 'Conciliar referencias');
      await tap(t, 'Confirmar conciliación');
      expect(api.writes.single['data']['action'], 'match');
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'Cerrar Fiado no impide confirmar una reserva tras una desconexión',
    (t) async {
      await reopen();
      api.loseReply = true;
      await expectLater(reserve(), throwsA(isA<PosFailure>()));
      await pos.stop();
      await reopen();
      bool done = false;
      await open(t, ContinuityRecovery(db, done: () => done = true));
      await tap(t, 'Verificar y reintentar');
      expect(done, true);
      expect(api.writes, hasLength(1));
      expect(pos.continuityDraft, isNull);
      expect(pos.preparedCredit.single['id'], 42);
      expect(t.takeException(), isNull);
    },
  );
}
