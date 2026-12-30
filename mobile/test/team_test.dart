import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:point/business.dart';
import 'package:point/invoice.dart';
import 'package:point/store.dart';
import 'package:point/team.dart';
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

  test('El equipo conserva al propietario y restringe la administración por perfil', () async {
    expect(db.actor, 'Ana Martínez');
    db.saveEmployee('Nueva cajera', cashierRole);
    final employee = db.team.last;
    db.saveEmployee(
      'Nueva cajera',
      managerRole,
      employee: employee,
      active: false,
    );
    expect(() => db.switchOperator(employee['id']), throwsStateError);
    expect(
      () => db.saveEmployee('Ana', cashierRole, employee: db.team.first),
      throwsStateError,
    );
    db.switchOperator(2);
    expect(db.canManage, isTrue);
    expect(() => db.saveEmployee('Otra', ownerRole), throwsStateError);
    db.switchOperator(3);
    expect(db.canManage, isFalse);
    expect(() => db.addExpense('Renta', 'Local', 1000), throwsStateError);
    expect(() => db.ownerOverview(), throwsStateError);
    db.add(db.find(1));
    expect(() => db.switchOperator(2), throwsStateError);
    db.sell('Efectivo', 2000);
    await db.save();
    final copy = Store(db.prefs, db.catalog);
    expect(copy.role, cashierRole);
    expect(copy.audit.first['actor'], 'Sofía Cruz');
    expect(copy.audit.first['box'], 'Caja 01');
    expect(copy.audit.first['shop'], 'Sucursal Centro');
  });

  test('Los permisos y los tickets de la demo se separan por vendedor en una caja compartida', () async {
    db.demo[0].clear();
    db.add(db.find(1));
    final first = db.sell('Efectivo', 2000);
    db.add(db.find(1));
    db.pauseSale();
    final ownerDraft = db.paused.single;
    db.saveEmployee(
      'Sofía Cruz',
      cashierRole,
      employee: db.team[2],
      permissions: ['sell', 'discounts', 'branchSales'],
    );
    db.switchOperator(3);
    expect(db.history, isEmpty);
    expect(db.paused, isEmpty);
    expect(db.can('orders'), isFalse);
    expect(db.can('discounts'), isTrue);
    expect(db.can('branchSales'), isFalse);
    expect(() => db.refund(first), throwsStateError);
    expect(() => db.discardPaused(ownerDraft), throwsStateError);
    db.add(db.find(1));
    db.setDiscount(1, 25);
    final mine = db.sell('Efectivo', 1500);
    db.add(db.find(1));
    db.pauseSale();
    expect(db.paused.single['sellerId'], 3);
    expect(db.history.single, mine);
    db.switchOperator(2);
    expect(db.history, hasLength(2));
    expect(db.paused, hasLength(2));
    db.switchOperator(1);
    db.saveEmployee(
      'Omar Luna',
      managerRole,
      employee: db.team[1],
      permissions: [],
    );
    db.switchOperator(2);
    expect(db.history, isEmpty);
    expect(db.paused, isEmpty);
    expect(() => db.add(db.find(1)), throwsStateError);
    await db.save();
    final copy = Store(db.prefs, db.catalog);
    expect(copy.can('branchSales'), isFalse);
    expect(copy.history, isEmpty);
    copy.switchOperator(3);
    expect(copy.history.single['total'], 1500);
    expect(copy.can('discounts'), isTrue);
  });

  test('La autorización de un solo uso se consume tras validar la devolución del mismo cajero y ticket', () async {
    db.switchOperator(3);
    db.add(db.find(1));
    db.add(db.find(1));
    final sale = db.sell('Efectivo', 4000);
    expect(() => db.refund(sale), throwsStateError);
    db.requestRefund(sale);
    db.requestRefund(sale);
    expect(db.approvals, hasLength(1));
    expect(() => db.decideRefund(db.approvals.first, true), throwsStateError);
    db.switchOperator(1);
    db.decideRefund(db.approvals.first, false);
    db.switchOperator(3);
    expect(db.canRefund(sale), isFalse);
    db.requestRefund(sale);
    db.switchOperator(1);
    db.state['branch'] = 1;
    final overview = db.ownerOverview();
    expect(overview.first['pending'], 1);
    expect(overview.last['pending'], 0);
    expect(db.branch, 1);
    db.decideRefund(db.approvals.first, true);
    db.switchOperator(3);
    expect(db.canRefund(sale), isFalse);
    db.state['branch'] = 0;
    expect(() => db.refund(sale, {1: 3}), throwsStateError);
    expect(db.canRefund(sale), isTrue);
    db.refund(sale, {1: 1});
    expect(db.approvals.first['status'], 'Aplicada');
    expect(() => db.refund(sale), throwsStateError);
    expect(db.find(1)['stock'], 61);
    await db.save();
    final copy = Store(db.prefs, db.catalog);
    expect(copy.canRefund(copy.history.first), isFalse);
  });

  test('La factura refleja cantidades netas y evita duplicados sin guardar identidad', () async {
    db.add(db.find(1));
    db.add(db.find(1));
    final sale = db.sell('Efectivo', 4000);
    db.refund(sale, {1: 1});
    db.switchOperator(3);
    expect(db.history, isEmpty);
    expect(() => db.issueInvoice(sale), throwsStateError);
    db.switchOperator(2);
    final invoice = db.issueInvoice(sale);
    expect(invoice['total'], 2000);
    expect(invoice['lines'].single['qty'], 1);
    expect(invoice['lines'].single['cost'], isNull);
    expect(() => db.issueInvoice(sale), throwsStateError);
    final doc = await invoicePdf(invoice, profile: demoProfiles.first);
    expect(ascii.decode(doc.take(4).toList()), '%PDF');
    expect((await invoicePdf(invoice)).length, greaterThan(1000));
    await db.save();
    final copy = Store(db.prefs, db.catalog);
    expect(copy.invoiceFor(copy.history.first)?['ticket'], sale['id']);
    for (final p in demoProfiles) {
      expect(jsonEncode(copy.state), isNot(contains(p.rfc)));
      expect(jsonEncode(copy.state), isNot(contains(p.name)));
    }
    copy.state['branch'] = 1;
    expect(copy.invoices, isEmpty);
  });

  test('Mermas afectan utilidad y los abonos afectan solo la caja y el día del movimiento', () {
    db.demo[0].clear();
    final start = db.profit().net;
    db.recordLoss(db.find(1), 2, 'Daño');
    expect(db.profit().net, start - 2800);
    db.add(db.find(1));
    final order = db.reserve(500, today());
    db.addAdvance(order, 300);
    expect(db.expectedPayments(today(), 0)['Efectivo'], 800);
    db.state['box'] = 1;
    db.shop['open'][1] = true;
    final sale = db.completeLayaway(order);
    expect(db.expectedPayments(today(), 0)['Efectivo'], 800);
    expect(db.expectedPayments(today(), 1)['Efectivo'], 1200);
    expect(db.expectedPayments(today(), null)['Efectivo'], 2000);
    db.refund(sale);
    expect(db.expectedPayments(today(), null)['Efectivo'], 0);
    db.add(db.find(1));
    db.cancelLayaway(db.reserve(500, today()));
    expect(db.expectedPayments(today(), null)['Efectivo'], 0);
  });
}
