import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/channels.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

RecordMap profile() => {
  'name': 'Laura',
  'scope': {
    'user': 'owner',
    'tenant': 'canales',
    'role': 'owner',
    'branch': 'north',
  },
  'branches': <RecordMap>[
    {'id': 'north', 'name': 'Norte'},
  ],
};

class _Channels extends PosApi {
  final posted = <String, RecordMap>{};
  _Channels()
    : super('https://point.example', branch: 'north', session: 'fixture');
  List<RecordMap> get availableProducts => [
    {
      'id': 1,
      'version': 2,
      'code': 'CAF-500',
      'name': 'Bolsa de café',
      'price': 12000,
      'cost': 6000,
      'stock': 8,
      'category': 'Abarrotes',
      'image': '',
      'min': 2,
    },
  ];
  RecordMap? ticket;
  bool interrupt = true;
  int sent = 0;
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path.startsWith('snapshot')) {
      return {
        'cursor': 7,
        'branch': <String, dynamic>{
          'name': 'Norte',
          'remoteId': 'north',
          'retail': true,
          'shared': false,
          'boxes': <RecordMap>[
            {'name': 'Caja', 'open': false},
          ],
          'products': availableProducts,
          'sales': <RecordMap>[],
          'lots': <RecordMap>[],
          'changes': <RecordMap>[],
          'promotions': <RecordMap>[],
          'operations': <String, dynamic>{},
        },
      };
    }
    if (path == 'channels-ml') return {'mode': null};
    if (path == 'channels-list') {
      if (data?['attempt'] != null) {
        return {'found': true, 'result': posted[data!['attempt']]};
      }
      if (data?['id'] != null) {
        return {'order': ticket, 'events': <RecordMap>[]};
      }
      return <String, dynamic>{
        'orders': <RecordMap>[?ticket],
        'today': '2030-06-11',
        'stock': <RecordMap>[],
        'summary': <RecordMap>[],
        'simulation': true,
      };
    }
    if (path == 'channels') {
      sent++;
      final input = data!;
      if (input['action'] == 'create') {
        final int gross = input['qty'] * input['price'];
        ticket = {
          ...input,
          'id': 17,
          'version': 1,
          'name': 'Bolsa de café',
          'state': 'Reservado',
          'net': gross,
          'gross': gross,
          'margin':
              gross -
              input['qty'] * input['cost'] -
              input['fee'] -
              input['shipping'],
          'returned': 0,
          'restocked': 0,
          'recoveredFee': 0,
          'extra': 0,
        };
      } else {
        ticket = {...ticket!, 'state': 'En ruta', 'version': 2};
      }
      final reply = {'id': 17, 'order': ticket};
      posted[input['requestId']] = reply;
      if (interrupt) {
        interrupt = false;
        throw const PosFailure(503);
      }
      return reply;
    }
    throw StateError('Petición inesperada a $path');
  }
}

void main() {
  testWidgets(
    'Entrega local recupera una respuesta perdida y muestra el margen neto en 360 px',
    (t) async {
      SharedPreferences.setMockInitialValues({});
      final api = _Channels();
      final db = await PosSync.open(
        await SharedPreferences.getInstance(),
        api,
        profile(),
      );
      t.view.physicalSize = const Size(360, 760);
      t.view.devicePixelRatio = 1;
      addTearDown(() {
        t.view.resetPhysicalSize();
        t.view.resetDevicePixelRatio();
      });
      Future<void> tap(String value) async {
        final target = find.text(value).last;
        await t.ensureVisible(target);
        await t.pumpAndSettle();
        await t.tap(target);
        await t.pumpAndSettle();
      }

      await t.pumpWidget(
        MaterialApp(
          theme: pointTheme(Brightness.light),
          home: ChannelsPage(db),
        ),
      );
      await t.pumpAndSettle();
      await tap('Nueva entrega');
      await tap('Producto');
      await tap('Bolsa de café · ${money(12000)}');
      final fields = find.byType(TextFormField);
      for (final row in {
        0: 'CENTRO-23',
        2: '16 a 18 h',
        3: 'Portal del centro',
        4: '2',
        5: '25',
        6: '5',
      }.entries) {
        final field = fields.at(row.key);
        await t.ensureVisible(field);
        await t.enterText(field, row.value);
        await t.pumpAndSettle();
      }
      await tap('Revisar');
      await tap('Confirmar');
      expect(api.sent, 1);
      expect(api.ticket?['margin'], 9000);
      expect(find.text(money(9000)), findsOneWidget);
      expect(find.textContaining('Portal del centro'), findsOneWidget);
      await tap('Confirmar salida');
      await tap('Confirmar');
      expect(api.sent, 2);
      expect(find.textContaining('En ruta'), findsOneWidget);
      expect(t.takeException(), isNull);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
}
