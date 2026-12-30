import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/store.dart';
import 'package:point/subscription.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

class _Api extends Server {
  bool commercial = true;
  bool cancelled = false;
  bool loseActivation = true;
  bool loseCancellation = true;
  int refunded = 0;
  final activations = <RecordMap>[];
  final cancellations = <RecordMap>[];
  static const end = 1900000000000;
  RecordMap get state => {
    'plan': commercial && refunded == 0 ? 'Plus' : 'Esencial',
    'sandbox': !commercial,
    'commercial': commercial,
    'cancelAtEnd': cancelled,
    if (commercial) ...{
      if (refunded == 0) ...{
        'until': end,
        'paidThrough': end,
        'throughId': 31,
        if (cancelled) 'nextPlan': 'Esencial',
      },
      'lastPayment': {
        'plan': 'Plus',
        'gross': 14900,
        'rateVersion': 1,
        'refunded': refunded,
        'day': '2030-02-14',
        'starts': 1897344000000,
        'until': end,
      },
    },
    'plans': [
      {'name': 'Esencial', 'price': 0, 'days': 30},
      {'name': 'Pro', 'price': 7900, 'days': 90, 'rateVersion': 2},
      {'name': 'Plus', 'price': 14900, 'days': 365, 'rateVersion': 1},
    ],
  };
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path == 'subscription') return state;
    if (path == 'subscription/cancel') {
      cancellations.add(data!);
      cancelled = true;
      if (loseCancellation) {
        loseCancellation = false;
        throw const PosFailure(503);
      }
      return state;
    }
    if (path == 'subscription/quote') {
      return {
        ...data!,
        'price': 7900,
        'rateVersion': 2,
        'due': 1000,
        'months': 1,
        'until': end,
      };
    }
    if (path == 'subscription/activate') {
      activations.add(data!);
      if (loseActivation) {
        loseActivation = false;
        throw const PosFailure(503);
      }
      return state;
    }
    return super.request(path, data);
  }
}

void main() {
  late _Api api;
  late SharedPreferences prefs;
  setUp(() async {
    api = _Api();
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
  });
  Future<void> open(WidgetTester t) async {
    t.view.physicalSize = const Size(360, 740);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final db = await PosSync.open(prefs, api, profile());
    await t.pumpWidget(MaterialApp(home: SubscriptionPage(db)));
    await t.pumpAndSettle();
  }

  Future<void> tap(WidgetTester t, String text) async {
    final f = find.text(text).last;
    await t.ensureVisible(f);
    await t.pumpAndSettle();
    await t.tap(f);
    await t.pumpAndSettle();
  }

  testWidgets(
    'Cancelación conserva la fecha pagada y el ID tras una respuesta perdida',
    (t) async {
      await open(t);
      expect(find.textContaining('Tarifa v1'), findsOneWidget);
      expect(find.text('Elegir Pro'), findsNothing);
      for (var i = 0; i < 2; i++) {
        await tap(t, 'Volver a Esencial');
        await tap(t, 'Volver a Esencial');
      }
      expect(api.cancellations, hasLength(2));
      expect(api.cancellations.first, api.cancellations.last);
      expect(api.cancellations.first['throughId'], 31);
      expect(api.cancellations.first['untilMs'], _Api.end);
      expect(
        find.textContaining('Cambio a Esencial registrado'),
        findsOneWidget,
      );
      expect(find.text('Plan Plus'), findsOneWidget);
      expect(find.text('Volver a Esencial'), findsNothing);
    },
  );
  testWidgets('Reembolso y vencimiento conservan acceso a saldos y abonos', (
    t,
  ) async {
    api.refunded = 100;
    await open(t);
    expect(find.textContaining('Reembolso acumulado'), findsOneWidget);
    expect(find.textContaining('registrar abonos'), findsOneWidget);
    expect(find.text('Plan Esencial'), findsOneWidget);
    expect(find.text('Volver a Esencial'), findsNothing);
  });
  testWidgets(
    'Reabrir la app conserva la cotización de prueba sin guardar el cupón',
    (t) async {
      api.commercial = false;
      await open(t);
      await tap(t, 'Elegir Pro');
      await t.enterText(find.byType(TextField), 'CUPON-SOLO-PRUEBA');
      await tap(t, 'Revisar total');
      await tap(t, 'Confirmar simulación');
      final key = prefs.getKeys().singleWhere(
        (k) => k.startsWith('point.trial.'),
      );
      expect(prefs.getString(key), isNot(contains('CUPON-SOLO-PRUEBA')));
      await t.pumpWidget(const SizedBox.shrink());
      await open(t);
      await t.enterText(find.byType(TextField), 'INCORRECTO');
      await tap(t, 'Reintentar confirmación');
      expect(api.activations, hasLength(1));
      await t.enterText(find.byType(TextField), 'cupon-solo-prueba');
      await tap(t, 'Reintentar confirmación');
      expect(api.activations, hasLength(2));
      expect(api.activations.first, api.activations.last);
      expect(api.activations.singleOrNull, isNull);
      expect(api.activations.first['rateVersion'], 2);
      expect(prefs.containsKey(key), isFalse);
    },
  );
}
