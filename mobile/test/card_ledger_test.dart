import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/business_views.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

class _Ledger extends Server {
  final record = <String, dynamic>{
    'order': 'ORD12345678901000',
    'card': 2500,
    'total': 4000,
    'ticket': 99,
    'at': 1800000000000,
    'returned': 0,
    'box': 'Caja 01',
    'state': 'settled',
  };
  final calls = <String>[];
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'card-list') {
      return {
        'orders': <RecordMap>[
          {...record},
        ],
      };
    }
    if (path == 'card-settlement') {
      calls.add(path);
      expect(data!['fee'], 100);
      expect(data['net'], 2400);
      expect(data['ticket'], 99);
      record.addAll({...data, 'returnedAtMatch': 0, 'next': 7, 'due': 500});
      return {'ok': true};
    }
    if (path == 'terminal/refund') {
      calls.add(path);
      expect(data, {'id': 7});
      record.addAll({'next': null, 'due': null, 'returned': 500});
      return {'id': 7, 'confirmed': true};
    }
    if (path == 'terminal/recover') {
      calls.add(path);
      expect(data, {'order': 'ORD12345678901001', 'at': 1800000000000});
      record['order'] = data!['order'];
      return {'linked': true, 'order': record['order']};
    }
    return super.request(path, data);
  }
}

void main() {
  late _Ledger api;
  Future<void> open(WidgetTester t, {bool lost = false}) async {
    SharedPreferences.setMockInitialValues({});
    api = _Ledger();
    if (lost) {
      api.record.addAll({'state': 'pending', 'ticket': null, 'order': null});
    }
    final db = await PosSync.open(await SharedPreferences.getInstance(), api, {
      ...profile(),
      'card': 'sandbox',
    });
    t.view.physicalSize = const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(
      MaterialApp(theme: pointTheme(Brightness.light), home: PointLedger(db)),
    );
    await t.pumpAndSettle();
  }

  Future<void> tap(WidgetTester t, String label) async {
    final target = find.textContaining(label).last;
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
  }

  testWidgets(
    'Point a 320 px coteja la tarjeta y devuelve solo la parte autorizada',
    (t) async {
      await open(t);
      await tap(t, 'Sin cotejar');
      for (final pair in ['AB-123', '1', '24'].indexed) {
        await t.enterText(find.byType(TextField).at(pair.$1 + 1), pair.$2);
        await t.pumpAndSettle();
      }
      await tap(t, 'Confirmar cotejo');
      expect(find.text('Depósito cotejado.'), findsOneWidget);
      await tap(t, 'Reembolso pendiente');
      await tap(t, 'Reembolsar o consultar');
      expect(find.text('Reembolso confirmado en tarjeta.'), findsOneWidget);
      expect(api.calls, ['card-settlement', 'terminal/refund']);
    },
  );
  testWidgets(
    'Vincular con el folio del proveedor no dispara un POST de venta',
    (t) async {
      await open(t, lost: true);
      await tap(t, 'Por confirmar');
      await t.enterText(find.byType(TextField).last, 'ord12345678901001');
      await t.pumpAndSettle();
      await tap(t, 'Verificar y vincular');
      expect(find.textContaining('Orden vinculada.'), findsOneWidget);
      expect(api.calls, ['terminal/recover']);
    },
  );
}
