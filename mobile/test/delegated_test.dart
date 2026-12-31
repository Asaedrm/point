import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/point_sheet.dart';
import 'package:point/sales.dart';
import 'package:point/sheets.dart';
import 'package:point/store.dart';
import 'package:point/theme.dart';
import 'package:point/till.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

const _link = <String, dynamic>{
  'token': 'delegate-private-one-use',
  'delegated': 'purchase',
};
const _code = 'PW1AAAAAAAAAAAAAAAAAAAA';

class _Delegate extends Server {
  _Delegate() {
    availableProducts = [
      {
        'id': 1,
        'version': 1,
        'name': 'Pan integral',
        'code': '040',
        'stock': 4,
        'min': 1,
        'price': 2300,
        'cost': 1000,
        'category': 'Pan',
        'image': '',
      },
    ];
  }
  int submitted = 0;
  bool stale = false, lose = false, notSent = false;
  RecordMap? receipt;
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path.startsWith('snapshot')) {
      final result = await super.request(path, data);
      result['branch']['retail'] = true;
      result['branch']['continuity'] = true;
      result['branch']['shared'] = false;
      return result;
    }
    if (path == 'resolve') return _link;
    if (path == 'retail-list') {
      expect(data!['attempt'], isNotEmpty);
      return {'found': receipt != null, 'result': ?receipt};
    }
    if (path == 'sales') {
      submitted++;
      expect(data!['walletToken'], _link['token']);
      if (stale) throw const PosFailure(409);
      if (notSent) throw const PosFailure(503);
      receipt = {
        ...await super.request(path, data),
        'walletLinked': true,
        'method': 'Efectivo',
        'at': 1798652400000,
      };
      if (lose) throw const PosFailure(503);
      return receipt!;
    }
    return super.request(path, data);
  }
}

void main() {
  late SharedPreferences prefs;
  late Store db;
  late _Delegate api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    api = _Delegate();
    db = await PosSync.open(prefs, api, profile());
  });
  void prepare() {
    db.add(db.find(1));
    db.chooseWallet(_link);
  }

  test(
    'Autorización revocada mantiene el ticket y nunca pasa a la cola',
    () async {
      prepare();
      api.stale = true;
      expect(() => db.sell('Efectivo', 2300), throwsStateError);
      expect(() => db.pauseSale(), throwsStateError);
      await expectLater(db.pos!.delegatedCash(2300), throwsStateError);
      expect(db.wallet, isNull);
      expect(db.cart[1], 1);
      expect(db.pos!.queue, isEmpty);
      expect(db.pos!.counterDraft, isNull);
      expect(db.find(1)['stock'], 4);
    },
  );
  test(
    'No guarda el QR ni el token y recupera la compra en línea una sola vez',
    () async {
      prepare();
      api.lose = true;
      await expectLater(
        db.pos!.delegatedCash(2500),
        throwsA(isA<PosFailure>()),
      );
      expect(db.pos!.queue, isEmpty);
      final saved = jsonEncode([for (final k in prefs.getKeys()) prefs.get(k)]);
      expect(saved, isNot(contains(_link['token'])));
      final reboot = await PosSync.open(prefs, api, profile());
      expect(reboot.wallet, isNull);
      final receipt = await reboot.pos!.recoverCounter();
      expect(receipt['walletLinked'], true);
      expect(receipt['total'], 2300);
      expect(api.submitted, 1);
      expect(reboot.cart, isEmpty);
    },
  );
  test('Una venta sin confirmar requiere un QR nuevo', () async {
    prepare();
    api.notSent = true;
    await expectLater(db.pos!.delegatedCash(2300), throwsA(isA<PosFailure>()));
    await expectLater(db.pos!.recoverCounter(), throwsStateError);
    expect(api.submitted, 1);
    expect(db.wallet, isNull);
    expect(db.cart[1], 1);
    expect(db.pos!.counterDraft, isNull);
  });
  testWidgets(
    'Al rechazar el QR no ofrece cobrar sin autorización en la misma hoja',
    (t) async {
      api.stale = true;
      db = await PosSync.open(prefs, api, profile());
      prepare();
      await t.pumpWidget(
        MaterialApp(
          theme: pointTheme(Brightness.light),
          home: Scaffold(body: Payment(Till(db, null))),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.text('Confirmar cobro').last);
      await t.pumpAndSettle();
      expect(api.submitted, 1);
      expect(find.text('Confirmar cobro'), findsNothing);
      expect(find.text('Volver al ticket'), findsOneWidget);
      expect(db.cart[1], 1);
      expect(t.takeException(), isNull);
    },
  );
  testWidgets(
    'La caja estrecha reconoce el QR autorizado y solo cobra en efectivo',
    (t) async {
      db = await PosSync.open(prefs, api, profile());
      await db.setQuickDesk(true);
      t.view.physicalSize = const Size(320, 568);
      t.view.devicePixelRatio = 1;
      addTearDown(() {
        t.view.resetPhysicalSize();
        t.view.resetDevicePixelRatio();
      });
      await t.pumpWidget(
        MaterialApp(
          theme: pointTheme(Brightness.light),
          home: Scaffold(
            body: Builder(
              builder: (ctx) => SaleDesk(
                Till(db, null),
                link: () {},
                checkout: (till) => showPointSheet<RecordMap>(
                  ctx,
                  builder: (_) => Payment(till),
                ),
                save: () {},
                selectBox: () {},
                onReturn: (_) {},
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      for (final raw in ['040', _code]) {
        await t.enterText(find.byType(TextField).first, raw);
        await t.testTextInput.receiveAction(TextInputAction.search);
        await t.pumpAndSettle();
      }
      expect(db.delegatedBuyer, true);
      expect(find.text('Compra autorizada'), findsOneWidget);
      await t.tap(find.text('Cobrar').last);
      await t.pumpAndSettle();
      expect(find.text('Transferencia o terminal externa'), findsNothing);
      expect(find.text('Apartar'), findsNothing);
      expect(find.text('Vender fiado'), findsNothing);
      await t.tap(find.text('Confirmar cobro').last);
      await t.pumpAndSettle();
      expect(
        find.text('Venta confirmada'),
        findsOneWidget,
        reason:
            "${api.submitted} solicitudes · ${t.widgetList<Text>(find.byType(Text)).map((e) => e.data)}",
      );
      await t.tap(find.text('Listo').last);
      await t.pumpAndSettle();
      expect(api.submitted, 1);
      expect(t.takeException(), isNull);
    },
  );
}
