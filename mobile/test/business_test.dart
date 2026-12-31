import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/business.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
import 'package:point/invoice.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Store db;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    db = Store(
      await SharedPreferences.getInstance(),
      rows(jsonDecode(await rootBundle.loadString('assets/catalog.json'))),
    );
  });

  test(
    'Recepción atómica, cancelación, persistencia y separación por sucursal',
    () async {
      db.addSupplier('La Canasta', '5551234567');
      expect(() => db.addSupplier(' la canasta ', ''), throwsStateError);
      final first = db.find(1), second = db.find(2);
      final a = purchaseLine(first, 5, 1210), b = purchaseLine(second, 3, 1730);
      expect(() => db.placeOrder('La Canasta', [a, a]), throwsStateError);
      db.placeOrder('La Canasta', [a, b]);
      final order = db.orders.first;
      expect(first['stock'], 62);
      second['stock'] = 999999999;
      expect(() => db.closeOrder(order, receive: true), throwsStateError);
      expect(first['stock'], 62);
      second['stock'] = 4;
      db.closeOrder(order, receive: true);
      expect(() => db.closeOrder(order, receive: true), throwsStateError);
      expect(first['stock'], 67);
      expect(second['stock'], 7);
      expect(first['cost'], 1210);
      expect(db.shop['changes'], hasLength(2));
      db.closeOrder(db.orders.last, receive: false);
      expect(
        () => db.closeOrder(db.orders.last, receive: true),
        throwsStateError,
      );
      await db.save();
      final copy = Store(db.prefs, db.catalog);
      expect(copy.find(2)['cost'], 1730);
      expect(copy.orders.last['status'], 'Cancelado');
      expect(copy.suppliers.first['name'], 'La Canasta');
      copy.state['branch'] = 1;
      expect(copy.hasSupplier('La Canasta'), isFalse);
      expect(copy.orders.single['status'], 'Pendiente');
    },
  );

  test(
    'Ventas netas y utilidad respetan costo histórico, devolución y gastos',
    () async {
      final before = db.profit();
      db.add(db.find(1));
      db.add(db.find(1));
      final s = db.sell('Efectivo', 5000);
      db.find(1)['cost'] = 1880;
      db.addExpense('Renta', 'Comercio', 250);
      db.refund(s, {1: 1});
      final after = db.profit();
      expect(after.sales - before.sales, 2000);
      expect(after.costs - before.costs, 1400);
      expect(after.spent - before.spent, 250);
      expect(after.net - before.net, 350);
      expect(() => db.addExpense('Renta', '', -1), throwsStateError);
      await db.save();
      expect(Store(db.prefs, db.catalog).profit().net, after.net);
    },
  );

  test(
    'Conciliación resta el reembolso el día y en la caja que lo procesan',
    () async {
      db.demo[0].clear();
      db.add(db.find(1));
      db.add(db.find(1));
      final sale = db.sell(
        'Mixto',
        4400,
        payments: {'Efectivo': 500, 'NFC': 3500},
      );
      final yesterday = today().subtract(const Duration(hours: 12));
      sale['at'] = yesterday.millisecondsSinceEpoch;
      db.state['box'] = 1;
      db.shop['open'][1] = true;
      db.refund(sale, {1: 1});
      expect(db.expectedPayments(yesterday, 0)['Efectivo'], 500);
      expect(db.expectedPayments(yesterday, 0)['NFC'], 3500);
      expect(db.expectedPayments(today(), 0)['NFC'], 0);
      expect(db.expectedPayments(today(), 1)['NFC'], -1500);
      expect(db.expectedPayments(today(), null)['Efectivo'], -500);
      final actual = db.expectedPayments(today(), 1);
      actual['Efectivo'] = -300;
      db.reconcile(today(), 1, actual);
      db.refund(sale);
      await db.save();
      final copy = Store(db.prefs, db.catalog);
      expect(copy.reviews.single['box'], 1);
      expect(copy.reviews.single['actual']['Efectivo'], -300);
      expect(copy.reviews.single['expected']['NFC'], -1500);
      copy.state['branch'] = 1;
      expect(copy.reviews, isEmpty);
    },
  );

  Future<void> tap(WidgetTester t, Finder f, {bool above = false}) async {
    if (f.evaluate().isEmpty) {
      final list = find
          .descendant(
            of: find.byType(ListView),
            matching: find.byType(Scrollable),
          )
          .first;
      await t.scrollUntilVisible(f, above ? -300 : 300, scrollable: list);
    }
    await t.ensureVisible(f.last);
    await t.pumpAndSettle();
    await t.tap(f.last);
    await t.pumpAndSettle();
  }

  Future<void> open(
    WidgetTester t,
    String title, {
    Size size = const Size(360, 740),
  }) async {
    t.view.physicalSize = size;
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(Point(db));
    await t.pumpAndSettle();
    await tap(t, find.text('Más'));
    await tap(t, find.text(title));
  }

  testWidgets(
    'Proveedor, pedido y recepción en pantalla angosta sin alterar una venta',
    (t) async {
      db.add(db.find(2));
      await open(t, 'Compras y proveedores');
      await tap(t, find.text('Proveedores'));
      await tap(t, find.text('Nuevo proveedor'));
      await t.enterText(find.byType(TextFormField).first, 'La Canasta');
      await tap(t, find.text('Guardar proveedor'));
      await tap(t, find.byTooltip('Crear pedido con este proveedor').first);
      await tap(t, find.text('Leche entera 1 L'));
      await t.enterText(find.byType(TextFormField).first, '15');
      await t.enterText(find.byType(TextFormField).last, '16.20');
      await tap(t, find.text('Agregar al pedido'));
      await tap(t, find.textContaining('Guardar pedido'));
      expect(db.orders.first['supplier'], 'La Canasta');
      await tap(t, find.text('Pedido #1002'));
      await tap(t, find.text('Recibir pedido'));
      expect(db.find(2)['stock'], 19);
      expect(db.find(2)['cost'], 1620);
      expect(db.cart, {2: 1});
    },
  );

  testWidgets('Registro de gastos modifica la utilidad mostrada', (t) async {
    await open(t, 'Gastos y rentabilidad');
    final prior = db.profit().net;
    await tap(t, find.text('Nuevo gasto'));
    await t.enterText(find.byType(TextFormField).first, 'Combustible');
    await t.enterText(find.byType(TextFormField).last, '99,50');
    await tap(t, find.text('Guardar gasto'));
    expect(db.profit().net, prior - 9950);
    expect(find.text(money(prior - 9950)), findsOneWidget);
    await tap(t, find.text('Este mes'), above: true);
    expect(find.text(money(db.profit(month: true).net)), findsOneWidget);
  });

  testWidgets(
    'Revisión guarda diferencias por método sin compensarlas entre sí',
    (t) async {
      await open(t, 'Conciliación de pagos');
      await tap(t, find.text('Usar importes esperados'));
      final expected = db.expectedPayments(today(), null);
      await t.enterText(
        find.byKey(const Key('real-Efectivo')),
        ((expected['Efectivo']! - 100) / 100).toStringAsFixed(2),
      );
      await t.enterText(
        find.byKey(const Key('real-Tarjeta')),
        ((expected['Tarjeta']! + 100) / 100).toStringAsFixed(2),
      );
      await t.pumpAndSettle();
      expect(find.text('2 métodos con diferencias'), findsOneWidget);
      await tap(t, find.text('Guardar revisión'));
      expect(
        db.reviews.single['actual']['Efectivo'],
        expected['Efectivo']! - 100,
      );
      await tap(t, find.byTooltip('Día anterior'), above: true);
      expect(find.text('Usar importes esperados'), findsOneWidget);
    },
  );

  testWidgets(
    'Reporte demo identifica el abono pendiente y comparte su confirmación entre cajas',
    (t) async {
      await open(t, 'Conciliación de pagos', size: const Size(320, 568));
      final deposit = db.demoDeposit(today(), null)!;
      await tap(t, find.text('Importar reporte demo'));
      expect(find.text('Depósito pendiente'), findsOneWidget);
      final cash = db.expectedPayments(today(), null)['Efectivo']!;
      await t.enterText(
        find.byKey(const Key('real-Efectivo')),
        (cash / 100).toStringAsFixed(2),
      );
      await t.pumpAndSettle();
      await tap(t, find.text('Guardar revisión'));
      expect(db.reviews.first['reported'], deposit['id']);
      expect(db.reviews.first['settled'], false);
      await tap(t, find.text('Marcar como recibido'), above: true);
      await tap(t, find.text('Guardar revisión'));
      expect(db.reviews.first['settled'], true);
      final copy = Store(db.prefs, db.catalog);
      expect(copy.demoDeposit(today(), deposit['box'])?['settled'], true);
      expect(copy.demoDeposit(today(), 1 - deposit['box'] as int), isNull);
    },
  );

  testWidgets('Equipo, cambio de operador y auditoría en móvil pequeño', (
    t,
  ) async {
    await open(t, 'Equipo y permisos', size: const Size(320, 568));
    await tap(t, find.text('Nuevo empleado'));
    await t.enterText(find.byType(TextFormField), 'Camila');
    await t.testTextInput.receiveAction(TextInputAction.done);
    await t.pumpAndSettle();
    await tap(t, find.text('Guardar empleado'));
    expect(db.team.last['name'], 'Camila');
    await t.pageBack();
    await t.pumpAndSettle();
    await tap(t, find.text('Cambiar operador'), above: true);
    await tap(t, find.text('Camila'));
    expect(db.role, cashierRole);
    expect(find.text('Inventario'), findsNothing);
    expect(find.text('Modo propietario'), findsNothing);
    expect(
      find.text('Facturación'),
      posUrl.startsWith('https://') ? findsNothing : findsOneWidget,
    );
    await tap(t, find.text('Cambiar operador'));
    await tap(t, find.text('Ana Martínez'));
    await tap(t, find.text('Auditoría'));
    await t.enterText(find.byType(TextField).first, 'Alta');
    await t.pumpAndSettle();
    expect(find.text('Alta de empleado'), findsOneWidget);
  });

  testWidgets('Propietario autoriza un ticket sin cambiar de sucursal', (
    t,
  ) async {
    db.switchOperator(3);
    db.add(db.find(1));
    final sale = db.sell('Efectivo', 2000);
    db.requestRefund(sale);
    db.switchOperator(1);
    db.state['branch'] = 1;
    await open(t, 'Modo propietario', size: const Size(320, 568));
    await tap(t, find.text('Autorizar'));
    expect(db.approvals.first['status'], 'Aprobada');
    expect(db.branch, 1);
  });

  testWidgets(
    'Historial solo permite simular facturación en el perfil de demostración',
    (t) async {
      db.add(db.find(1));
      db.sell('Efectivo', 2000);
      t.view.physicalSize = const Size(320, 568);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      await tap(t, find.text('Historial'));
      await tap(t, find.textContaining('#9001'));
      if (posUrl.startsWith('https://')) {
        expect(find.text('Mostrar QR del ticket'), findsOneWidget);
        expect(find.text('Facturar ticket'), findsNothing);
        expect(db.invoices, isEmpty);
        return;
      }
      await tap(t, find.text('Facturar ticket'));
      await tap(t, find.text('Simular emisión'));
      expect(find.text('Compartir PDF'), findsOneWidget);
      expect(db.invoices.length, 1);
      await t.pageBack();
      await t.pumpAndSettle();
      await tap(t, find.text('Más'));
      await tap(t, find.text('Facturación'));
      await tap(t, find.text('Emitidas'));
      await tap(t, find.textContaining('DEMO-1-'));
      expect(find.text('Copia de la tienda'), findsOneWidget);
      expect(find.text('Simular emisión'), findsNothing);
    },
  );
}
