import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/business.dart';
import 'package:point/growth.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:point/wallet.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Market extends WalletApi {
  final calls = <RecordMap>[];
  bool offline = false;
  @override
  Future<RecordMap?> post(String path, RecordMap body) async {
    if (offline) throw StateError('Sin conexión');
    calls.add({'path': path, ...body});
    final id = 'abcd1234' * 4;
    if (path == 'publish') {
      return {'code': id, 'url': 'http://localhost:4203/#tienda/$id'};
    }
    if (path == 'orders') {
      return {
        'orders': [
          for (final n in [1, 1, 2])
            <String, dynamic>{
              'id': n == 1 ? id : 'aaaa1234' * 4,
              'at': DateTime.now().millisecondsSinceEpoch,
              'channel': shopChannel,
              'status': n == 1 ? 'Nuevo' : 'Cancelado',
              'private': 'unwanted',
              'lines': [
                <String, dynamic>{
                  'id': 1,
                  'name': 'Refresco Cola 600 ml',
                  'price': 2000,
                  'qty': 1,
                  'other': 'unwanted',
                },
              ],
            },
        ],
      };
    }
    return {'ok': true};
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Store db;
  late _Market api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    api = _Market();
    db = Store(
      await SharedPreferences.getInstance(),
      rows(jsonDecode(await rootBundle.loadString('assets/catalog.json'))),
      walletApi: api,
    );
  });

  test('El catálogo conserva la selección y espera autorización para productos nuevos', () {
    db.configureStore('Mercado', 'Mostrador', true, {2});
    final fresh = <String, dynamic>{
      ...db.find(1),
      'id': 99999,
      'name': 'Nuevo',
    };
    db.products.add(fresh);
    expect(db.excludedProducts, containsAll([2, 99999]));
    expect(db.catalogForOrder(shopChannel), isNot(contains(fresh)));
    db.configureStore('Mercado', 'Mostrador', true, {2});
    expect(db.catalogForOrder(shopChannel), contains(fresh));
  });

  test('Publicar comparte solo las fichas visibles e importar no duplica ni guarda datos del comprador', () async {
    db.configureStore('Mercado', 'Mostrador 1', true, {2});
    db.createPromotion(db.find(1), 10, 2, today(), afterDays(1));
    final url = await db.publishStore();
    expect(url, contains('#tienda/'));
    final payload = api.calls.first['store'];
    final items = rows(payload['products']);
    expect(items.any((p) => p['id'] == 2), false);
    expect(items.first['offers'].single['percent'], 10);
    expect(items.first.containsKey('cost'), false);
    expect(items.first.containsKey('code'), false);
    expect(await db.receiveOrders(), 1);
    expect(await db.receiveOrders(), 0);
    expect(db.pickups.length, 1);
    expect(jsonEncode(db.pickups), isNot(contains('unwanted')));
    final order = db.pickups.single;
    expect(pickupCode(order), 'ABCD1234');
    db.changePickup(order, 'En preparación');
    api.offline = true;
    await expectLater(db.sendPickupState(order), throwsStateError);
    expect(order['pending'], true);
    api.offline = false;
    await db.sendPickupState(order);
    expect(order.containsKey('pending'), false);
    expect(api.calls.last['status'], 'En preparación');
    db.configureStore('Mercado', 'Mostrador 1', false, {2});
    expect(() => db.placePickup(shopChannel, {1: 1}), throwsStateError);
    await db.publishStore();
    expect(api.calls.last['store']['open'], false);
    expect(api.calls.last['store']['products'], isEmpty);
    await db.save();
    final copy = Store(db.prefs, db.catalog, walletApi: api);
    expect(await copy.receiveOrders(), 0);
    expect(copy.pickups.single['status'], 'En preparación');
    copy.state['branch'] = 1;
    expect(copy.pickups, isEmpty);
  });

  test(
    'Escáner verifica composición, reserva y liberación de un pedido en línea',
    () {
      final order = db.placePickup(shopChannel, {1: 2, 2: 1});
      final p = db.find(1), counter = PickupCounter(order);
      db.changePickup(order, 'En preparación');
      expect(db.available(p), p['stock'] - 2);
      db.changePickup(order, 'Listo');
      expect(() => db.changePickup(order, 'Entregado'), throwsStateError);
      expect(() => counter.scan(db, db.find(3)['code']), throwsStateError);
      counter.scan(db, p['code']);
      expect(
        () => db.changePickup(order, 'Entregado', counter: counter),
        throwsStateError,
      );
      counter.scan(db, p['code']);
      expect(() => counter.scan(db, p['code']), throwsStateError);
      counter.scan(db, db.find(2)['code']);
      expect(counter.complete, isTrue);
      db.changePickup(order, 'Entregado', counter: counter);
      expect(p['pickupHeld'], 0);
      final another = db.placePickup(shopChannel, {1: 1});
      db.changePickup(another, 'En preparación');
      db.changePickup(another, cancelled);
      expect(p['pickupHeld'], 0);
    },
  );

  test('Pedido revalida existencias y precio, cobra una vez sin afectar carrito ni Wallet', () {
    db.add(db.find(3));
    db.chooseWallet({'token': 'carrito'});
    final order = db.placePickup(messageChannel, {1: 2});
    expect(db.find(1)['stock'], 62);
    expect(() => db.changePickup(order, 'Listo'), throwsStateError);
    db.changePickup(order, 'En preparación');
    db.changePickup(order, 'Listo');
    db.find(1)['price'] = 2350;
    expect(() => db.changePickup(order, 'Entregado'), throwsStateError);
    db.updatePickup(order);
    expect(order['total'], 4700);
    db.find(1)['stock'] = 1;
    expect(() => db.changePickup(order, 'Entregado'), throwsStateError);
    db.find(1)['stock'] = 10;
    final sale = db.changePickup(order, 'Entregado')!;
    expect(sale['method'], 'Efectivo');
    expect(sale['total'], 4700);
    expect(sale['wallet'], isNull);
    expect(db.wallet?['token'], 'carrito');
    expect(db.cart, {3: 1});
    expect(db.find(1)['stock'], 8);
    expect(() => db.changePickup(order, 'Entregado'), throwsStateError);
    expect(db.shop['sales'].length, 1);
  });

  test(
    'Cajero atiende pedidos pero no administra tienda ni accede a proyecciones',
    () {
      db.switchOperator(3);
      final order = db.placePickup(messageChannel, {1: 2});
      db.changePickup(order, cancelled);
      expect(db.shop['sales'], isEmpty);
      expect(db.find(1)['stock'], 62);
      expect(() => db.askBusiness('Ventas'), throwsStateError);
      expect(() => db.forecast(7), throwsStateError);
      expect(
        () => db.configureStore('Test', 'Tienda', true, {}),
        throwsStateError,
      );
      expect(() => db.publication(), throwsStateError);
    },
  );

  test('Proyecta solo ventas netas de catorce días, descuenta pendientes y excluye stock caducado', () {
    db.demo[0].clear();
    db.cart[1] = 30;
    final ticket = db.sell('Efectivo', 60000);
    db.refund(ticket, {1: 3});
    db.add(db.find(1));
    final old = db.sell('Efectivo', 2000);
    old['at'] = afterDays(-14).millisecondsSinceEpoch;
    db.find(1)['stock'] = 5;
    db.assignLot(db.find(1), 'X1', 3, afterDays(-1));
    db.placeOrder(db.suppliers.first['name'], [
      purchaseLine(db.find(1), 4, 1400),
    ]);
    Forecast first(int days) => db.forecast(days).firstWhere((f) => f.id == 1);
    expect(first(7).sold, 27);
    expect(first(7).stock, 2);
    expect(first(7).pending, 4);
    expect(first(7).suggested, 8);
    expect(first(14).suggested, 21);
    expect(first(30).suggested, 52);
    expect(db.askBusiness('¿Cuánto vendí hoy?').title, contains(money(54000)));
    expect(
      db.askBusiness('¿Qué comprar para 7 días?').title,
      contains('8 unidades'),
    );
    expect(
      db.askBusiness('Stock de Refresco Cola 600 ml').detail,
      contains('Disponibles · 2'),
    );
    expect(
      db.askBusiness('¿Cuánto gané este mes?').title,
      contains(money(db.profit(month: true).net)),
    );
    expect(db.askBusiness('¿Clima de mañana?').action, isNull);
    expect(
      db.askBusiness('¿Qué se vendió más hoy?').detail,
      contains('27 uds.'),
    );
    expect(db.askBusiness('¿Cuánto gané ayer?').title, contains(money(0)));
    expect(db.askBusiness('¿Cuánto tengo por cobrar?').action, 'Apartados');
    expect(
      db.askBusiness('¿Qué sucursal vende más?').action,
      'Modo propietario',
    );
    db.switchOperator(2);
    expect(db.askBusiness('¿Qué sucursal vende más?').action, isNull);
  });

  Future<void> tap(WidgetTester t, Finder finder) async {
    if (finder.evaluate().isEmpty) {
      await t.scrollUntilVisible(
        finder,
        250,
        scrollable: find.byType(Scrollable).first,
      );
    }
    await t.ensureVisible(finder.last);
    await t.pumpAndSettle();
    await t.tap(finder.last);
    await t.pumpAndSettle();
  }

  Future<void> open(WidgetTester t, String title) async {
    t.view.physicalSize = const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await tap(t, find.text('Más'));
    await tap(t, find.text(title));
  }

  testWidgets('Tienda a 320 px permite comprar y entregar en la sucursal', (
    t,
  ) async {
    await open(t, shopChannel);
    await tap(t, find.text('Vista del comprador'));
    await tap(t, find.byTooltip('Agregar Refresco Cola 600 ml'));
    await tap(t, find.textContaining('Ver pedido ('));
    await tap(t, find.text('Simular compra'));
    await tap(t, find.text('Ver pedidos'));
    final order = db.pickups.single;
    for (final action in [
      'Preparar pedido',
      'Marcar como listo',
      'Cobrar y entregar',
    ]) {
      await tap(t, find.text(pickupCode(order)));
      if (action == 'Cobrar y entregar') {
        final field = find.byKey(const ValueKey('pickup-code'));
        await t.ensureVisible(field);
        await t.enterText(field, db.find(1)['code']);
        await t.testTextInput.receiveAction(TextInputAction.done);
        await t.pumpAndSettle();
        expect(
          find.text('Pedido verificado. Ya puedes cobrar.'),
          findsOneWidget,
        );
      }
      await tap(t, find.text(action));
    }
    expect(order['status'], 'Entregado');
    expect(db.find(1)['stock'], 61);
  });

  testWidgets('Simulador de WhatsApp solo en demo y sin reservar stock', (
    t,
  ) async {
    await open(t, pickupTitle);
    if (posUrl.startsWith('https://')) {
      expect(find.text('Abiertos'), findsOneWidget);
      expect(find.text('Simular mensaje'), findsNothing);
      expect(db.pickups, isEmpty);
      return;
    }
    await tap(t, find.text('Simular mensaje'));
    await tap(t, find.textContaining('Ver pedido ('));
    await tap(t, find.text('Registrar pedido'));
    expect(db.pickups.single['channel'], messageChannel);
    expect(db.find(1)['stock'], 62);
    expect(db.pickups.single['lines'].length, 2);
  });

  testWidgets(
    'Desde el asistente se puede revisar y crear una sola compra pendiente',
    (t) async {
      final prior = db.orders.length;
      await open(t, 'Asistente de negocio');
      await tap(t, find.text('¿Qué comprar para 7 días?'));
      await tap(t, find.text('Abrir Reabastecimiento'));
      await tap(t, find.textContaining('Revisar compra ·'));
      await tap(t, find.text('Crear pedido de compra'));
      expect(db.orders.length, prior + 1);
      expect(db.orders.first['status'], 'Pendiente');
      expect(db.forecast(7).every((f) => f.suggested == 0), true);
    },
  );

  test('Canjes del periodo reducen la utilidad una sola vez y el asistente los incluye', () {
    final before = db.profit();
    db.redemptions.add({'at': today().millisecondsSinceEpoch, 'cost': 3500});
    db.redemptions.add({
      'at': afterDays(-1).millisecondsSinceEpoch,
      'cost': 1200,
    });
    final after = db.profit();
    expect(after.net, before.net - 3500);
    expect(after.rewardsCost, 3500);
    expect(after.shrinkage, before.shrinkage);
    expect(
      db.askBusiness('¿Cuál es el costo de canjes?').detail,
      contains(money(3500)),
    );
  });
}
