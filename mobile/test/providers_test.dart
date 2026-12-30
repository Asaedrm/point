import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/store.dart';
import 'package:point/provider_actions.dart';
import 'package:point/providers.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

class ProviderServer extends Server {
  ProviderServer() {
    availableProducts = [];
  }
  final jobs = <RecordMap>[];
  final sent = <RecordMap>[];
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path.startsWith('snapshot')) {
      final reply = await super.request(path, data);
      reply['branch']['providers'] = true;
      return reply;
    }
    if (path == 'providers-list') {
      if (data?['download'] != null) {
        return {'xml': '<Simulacion valorFiscal="NO"/>'};
      }
      if (data?['ticket'] != null) {
        return {
          'ticket': 7,
          'credit': true,
          'amount': 8000,
          'active': 1,
          'jobs': jobs,
          'tasks': <RecordMap>[
            {
              'action': 'installment',
              'amount': 2000,
              'label': 'Abono',
              'parent': 1,
              'event': 37,
              'at': 100,
            },
            {
              'action': 'refund',
              'amount': 1000,
              'label': 'Devolución',
              'parent': 1,
              'event': 1,
              'at': 101,
            },
          ],
          'review': [],
        };
      }
      if (data?['attempt'] != null) return {'found': true, 'item': jobs.last};
      return {'enabled': true, 'owner': true, 'jobs': jobs};
    }
    if (path == 'providers') {
      final d = data!;
      sent.add(d);
      final action = d['action'];
      final item = <String, dynamic>{
        'id': jobs.length + 1,
        'at': 100,
        'action': action,
        'label': action == 'topup' ? 'Recarga de prueba' : 'Abono',
        'cash': d['cash'] ?? 0,
        'amount': d['amount'] ?? 2000,
        'state': 'accepted',
        'folio': 'PRUEBA-000123',
        'ticket': d['ticket'],
      };
      jobs.add(item);
      if (action == 'topup') throw const PosFailure(503);
      return {'item': item};
    }
    return super.request(path, data);
  }
}

void main() {
  test('Cierre de pruebas y separación de enlaces', () {
    expect(serviceQuote('topup', '5500000000', '30', '0', 'ok')?['cash'], 3000);
    expect(serviceQuote('topup', '5512345678', '30', '0', 'ok'), isNull);
    expect(serviceQuote('topup', '5500000000', '31', '0', 'ok'), isNull);
    expect(
      serviceQuote('bill', 'PRUEBA-123', '100.56', '0', 'ok')?['cash'],
      10556,
    );
    expect(serviceQuote('bill', 'PRUEBA-123', '100.566', '0', 'ok'), isNull);
    expect(serviceQuote('fund', 'SALDO-01', '100', '200', 'ok'), isNull);
    final token = 'a' * 64;
    expect(
      providerLink(PosApi(PosApi.stagingOrigin), token),
      'https://app.staging.cobrario.com/#autofactura/$token',
    );
    expect(
      providerLink(PosApi('http://localhost:4303'), token),
      'http://localhost:4301/#autofactura/$token',
    );
    expect(
      () => providerLink(PosApi('https://example.invalid'), token),
      throwsA(isA<PosFailure>()),
    );
  });
  test('No reenvía un cargo durante un corte de red', () async {
    var sends = 0, queries = 0;
    final client = ProviderCommands((path, data) async {
      if (path == 'providers') {
        sends++;
        throw const PosFailure(503);
      }
      expect(data.keys, ['attempt']);
      if (++queries == 1) throw const PosFailure(503);
      return {
        'found': true,
        'item': <String, dynamic>{'id': 1},
      };
    });
    await expectLater(
      client.submit({'action': 'bill'}),
      throwsA(isA<PosFailure>()),
    );
    await expectLater(client.submit({'action': 'bill'}), throwsStateError);
    expect((await client.recover())?['id'], 1);
    expect(sends, 1);
  });
  for (final services in [true, false]) {
    testWidgets(
      services
          ? 'Recarga de prueba con respuesta perdida a 320 px'
          : 'Ticket fiado con abono, devolución y XML a 320 px',
      (t) async {
        SharedPreferences.setMockInitialValues({});
        final prefs = await SharedPreferences.getInstance();
        final api = ProviderServer();
        final db = await PosSync.open(prefs, api, profile());
        expect(db.shop['providers'], isTrue);
        t.view.physicalSize = const Size(320, 750);
        t.view.devicePixelRatio = 1;
        addTearDown(() {
          t.view.resetPhysicalSize();
          t.view.resetDevicePixelRatio();
        });
        Future<void> tap(String text) async {
          final target = find.text(text).last;
          await t.ensureVisible(target);
          await t.pumpAndSettle();
          await t.tap(target);
          await t.pumpAndSettle();
        }

        await t.pumpWidget(
          MaterialApp(
            theme: pointTheme(Brightness.light),
            home: ProviderDesk(
              db,
              initialTicket: services ? null : 7,
              services: services,
            ),
          ),
        );
        await t.pumpAndSettle();
        if (services) {
          await tap('Recarga celular');
          await t.enterText(find.byType(TextFormField).first, '5500001234');
          await t.pumpAndSettle();
          await tap('Revisar operación');
          await tap('Confirmar simulación');
          expect(api.sent, hasLength(1));
          expect(api.sent.first['cash'], 5000);
          expect(find.textContaining('Falta registrar efectivo'), findsWidgets);
          expect(
            prefs.getKeys().any(
              (k) => prefs.get(k).toString().contains('5500001234'),
            ),
            isFalse,
          );
        } else {
          expect(find.text('Generar nota de devolución'), findsOneWidget);
          await tap('Documentar pago');
          expect(api.sent.single['event'], 37);
          expect(api.sent.single['parent'], 1);
          expect(api.sent.single.containsKey('amount'), isFalse);
          await t.scrollUntilVisible(
            find.text('Ver XML'),
            180,
            scrollable: find.byType(Scrollable).first,
          );
          await tap('Ver XML');
          expect(find.textContaining('XML de prueba'), findsOneWidget);
        }
        expect(t.takeException(), isNull);
        await db.pos?.stop();
      },
    );
  }
}
