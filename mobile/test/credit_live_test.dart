// Run only against the isolated development bridge from tests/bulk-e2e.ts.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/business.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  if (!const bool.fromEnvironment('POINT_POS_E2E')) return;
  test(
    'Fiado conectado · venta, abono, reverso, condonación y devolución',
    () async {
      final overrides = HttpOverrides.current;
      HttpOverrides.global = null;
      addTearDown(() => HttpOverrides.global = overrides);
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      const port = int.fromEnvironment(
        'POINT_POS_TEST_PORT',
        defaultValue: 4303,
      );
      final session = await PosApi('http://127.0.0.1:$port').login({
        'tenant': 'ffi-${newOrderId()}',
        'login': 'tienda',
        'password': newOrderId(),
        'name': 'Tienda',
        'branchName': 'Pueblo',
      }, register: true);
      final profile = await session.request('me');
      final db = await PosSync.open(
        prefs,
        session.select(profile['scope']['branch']),
        profile,
      );
      final pos = db.pos!;
      db.toggleTill(0);
      db.editProduct(null, {
        'code': '750012345',
        'name': 'Pan',
        'price': 1000,
        'cost': 500,
        'category': 'Básicos',
        'stock': 30,
        'min': 2,
      });
      await db.save();
      await pos.refresh();
      final item = db.products.single;
      final int id = item['id'];
      final initial = await pos.creditAccounts();
      expect(initial['enabled'], false);
      final String date = initial['today'];
      await pos.manageCredit({'action': 'enable', 'enabled': true});
      final created = await pos.manageCredit({
        'action': 'create',
        'name': 'Prueba',
        'limit': 5000,
      });
      final key = created['id'];
      Future<RecordMap> account() async =>
          (await pos.creditAccounts(key))['account'];
      Future<int> cash() async =>
          (await db.reviewPayments(null, null)).expected['Efectivo']!;
      final issued = await pos.manageCredit({
        'action': 'invite',
        'id': key,
        'version': created['account']['version'],
      });
      expect(issued['code'], hasLength(12));
      final pending = await account();
      expect(pending['invitePending'], isTrue);
      await pos.manageCredit({
        'action': 'unlink',
        'id': key,
        'version': pending['version'],
      });
      expect((await account())['invitePending'], isFalse);
      for (var i = 0; i < 3; i++) {
        db.add(item);
      }
      final ticket = await pos.sellOnCredit(await account(), date, 500);
      expect(ticket['method'], 'Fiado');
      expect(outstanding(ticket), 2500);
      expect(db.products.single['stock'], 27);
      expect(await cash(), 500);
      expect(
        (await db.salesDashboard()).payments.singleWhere(
          (p) => p['method'] == 'Fiado',
        )['value'],
        2500,
      );
      final paid = await pos.payCredit(
        await account(),
        1000,
        ticket: ticket['id'],
      );
      expect(await cash(), 1500);
      expect(outstanding(db.history.single), 1500);
      final report = await pos.creditAccounts();
      expect(report['aging']['current'], 1500);
      expect(report['aging']['week'], 0);
      expect(rows(report['breakdown']).single['paid'], 1000);
      expect(rows(report['breakdown']).single['charged'], 2500);
      expect(rows(report['accounts']).single['lastPayment'], isA<int>());
      await pos.reverseCredit(
        await account(),
        rows(paid['events']).single,
        reversalReasons.first,
      );
      expect(await cash(), 500);
      await pos.manageCredit({'action': 'enable', 'enabled': false});
      await pos.payCredit(await account(), 1000);
      expect(await cash(), 1500);
      final due = posDate(DateTime.parse(date).add(const Duration(days: 3)));
      await pos.manageCredit({
        'action': 'reschedule',
        'id': key,
        'version': (await account())['version'],
        'ticket': ticket['id'],
        'due': due,
        'note': 'Nuevo plazo',
      });
      expect(db.history.single['credit']['due'], due);
      await pos.manageCredit({
        'action': 'adjust',
        'id': key,
        'version': (await account())['version'],
        'ticket': ticket['id'],
        'amount': 300,
        'note': 'Ajuste',
      });
      expect(outstanding(db.history.single), 1200);
      expect(waived(db.history.single), 300);
      final partial = await pos.returnCredit(db.history.single, {id: 2});
      expect(partial['refund']['creditReduction'], 1500);
      expect(partial['refund']['waivedReduction'], 300);
      expect(partial['refund']['payments']['Efectivo'], 500);
      expect(await cash(), 1000);
      expect((await account())['balance'], 0);
      await pos.returnCredit(db.history.single, {id: 1});
      expect(await cash(), 0);
      expect(db.returned(db.history.single), isTrue);
      expect(db.products.single['stock'], 30);
      expect(pos.pending, 0);
      expect(prefs.getString(pos.key), isNot(contains(issued['code'])));
      await pos.manageCredit({'action': 'enable', 'enabled': true});
      db.add(db.products.single);
      await pos.sellOnCredit(await account(), date, 0);
      expect(await cash(), 0);
      expect(outstanding(db.history.first), 1000);
      await pos.returnCredit(db.history.first, {id: 1});
      expect(await cash(), 0);
      expect((await account())['balance'], 0);
      final ticketCount = db.history.length;
      final imported = await pos.manageCredit({
        'action': 'create',
        'name': 'Cuenta previa',
        'limit': 3000,
        'opening': {'amount': 1200, 'due': date, 'note': 'Saldo de libreta'},
      });
      final page = await pos.creditAccounts(imported['id']);
      expect(rows(page['events']).single['kind'], 'Apertura');
      final int previous = rows(page['debts']).single['ticket'];
      expect(previous, lessThan(0));
      expect(await cash(), 0);
      final abono = await pos.payCredit(page['account'], 700, ticket: previous);
      expect(abono['account']['balance'], 500);
      expect(await cash(), 700);
      expect(db.history, hasLength(ticketCount));
      expect(db.products.single['stock'], 30);
      final forgiven = await pos.manageCredit({
        'action': 'adjust',
        'id': imported['id'],
        'version': abono['account']['version'],
        'ticket': previous,
        'amount': 500,
        'note': 'Cierre de libreta',
      });
      expect(forgiven['account']['balance'], 0);
      expect(await cash(), 700);
      expect(prefs.getString(pos.key), isNot(contains('Cuenta previa')));

      for (var i = 0; i < 2; i++) {
        db.add(db.products.single);
        await pos.sellOnCredit(await account(), date, 0);
      }
      final split = await pos.payCredit(await account(), 1500);
      final remaining = rows(split['events']).map((e) => e['id']).toSet();
      expect(remaining, hasLength(2));
      expect(await cash(), 2200);
      for (var i = 0; i < 2; i++) {
        final data = await pos.creditAccounts(key);
        final number = data['reversible'];
        expect(remaining.remove(number), isTrue);
        final part = rows(data['events']).singleWhere((e) => e['id'] == number);
        await pos.reverseCredit(data['account'], part, reversalReasons.last);
      }
      expect((await pos.creditAccounts(key))['reversible'], isNull);
      expect(await cash(), 700);
      expect((await account())['balance'], 2000);
    },
  );
}
