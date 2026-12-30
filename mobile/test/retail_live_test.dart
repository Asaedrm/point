import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/business.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  if (!const bool.fromEnvironment('POINT_POS_E2E')) return;
  test(
    'Abarrotes · paquete, mayoreo, reembolso, depósito y recepción parcial',
    () async {
      final previous = HttpOverrides.current;
      HttpOverrides.global = null;
      addTearDown(() => HttpOverrides.global = previous);
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      const port = int.fromEnvironment(
        'POINT_POS_TEST_PORT',
        defaultValue: 4303,
      );
      final password = newOrderId();
      final session = await PosApi('http://127.0.0.1:$port').login({
        'tenant': 'retail-${newOrderId()}',
        'login': 'tienda',
        'password': password,
        'name': 'Tienda',
        'branchName': 'Pueblo',
      }, register: true);
      final profile = await session.request('me');
      final api = session.select(profile['scope']['branch']);
      var db = await PosSync.open(prefs, api, profile);
      var pos = db.pos!;
      expect(db.hasRetail, true);
      db.toggleTill(0);
      db.editProduct(null, {
        'code': '0314',
        'name': 'Refresco',
        'price': 1100,
        'cost': 650,
        'category': 'Bebidas',
        'stock': 24,
        'min': 16,
      });
      await db.save();
      await pos.refresh();
      expect(db.open, true);
      final int product = db.products.single['id'];
      RecordMap current() => db.find(product);
      Future<void> config(int deposit) async {
        await pos.stockChange('retail', {
          'action': 'configure',
          'id': product,
          'version': current()['version'],
          'retail': {
            'deposit': deposit,
            'minMargin': 10,
            'wholesaleQty': 8,
            'wholesalePrice': 950,
            'packs': [
              {
                'code': 'SIX-001',
                'name': 'Paquete de seis',
                'size': 6,
                'price': 5003,
              },
            ],
            'plu': '',
          },
        });
      }

      await config(0);
      db.addPack(current(), db.findPack('SIX-001')!.pack);
      db.add(current());
      db.add(current());
      expect(total(db.lines), 6903);
      await pos.persist();
      await pos.stop();
      db = await PosSync.open(prefs, api, profile);
      pos = db.pos!;
      expect(db.lines.single['pack']['count'], 1);
      expect(total(db.lines), 6903);
      final receipt = await pos.retailCash(7000);
      expect(receipt['total'], 6903);
      expect(current()['stock'], 16);
      expect(db.packs, isEmpty);
      var credited = 0;
      for (final qty in [2, 1, 5]) {
        final sale = db.lookupReceipt(receipt['ref'])!;
        credited += db.refund(sale, {product: qty})['total'] as int;
        if (qty == 2) expect(credited, 1900);
        await db.save();
        await pos.refresh();
        expect(pos.pending, 0, reason: pos.error);
        expect(db.credited(db.lookupReceipt(receipt['ref'])!), credited);
      }
      expect(credited, 6903);
      expect(current()['stock'], 24);
      await config(300);
      for (int i = 0; i < 3; i++) {
        db.add(current());
      }
      final sale = await pos.retailCash(
        4000,
        containers: [
          {'id': product, 'returned': 1, 'paid': 1, 'deposit': 300},
        ],
      );
      expect(sale['total'], 3300);
      expect(sale['depositTotal'], 300);
      expect(sale['received'], 3700);
      final ledger = await pos.stockList('retail', {'ref': sale['ref']});
      expect(ledger['liability'], 300);
      expect(ledger['pending'], 1);
      final row = rows(ledger['containers']).single;
      final payload = {
        'action': 'return',
        'ref': row['ref'],
        'id': product,
        'version': row['version'],
        'paid': 1,
        'pending': 1,
      };
      await pos.counterChange({'action': 'shared', 'enabled': true});
      await expectLater(
        pos.stockChange('retail', payload),
        throwsA(isA<PosFailure>().having((e) => e.status, 'status', 403)),
      );
      await pos.revalidate(password);
      final back = await pos.stockChange('retail', payload);
      expect(back['refund'], 300);
      expect((await pos.stockList('retail'))['liability'], 0);
      expect((await pos.cashList())['summary']['sold'], 3300);
      expect((await pos.cashList())['summary']['incoming'], 300);
      expect((await pos.cashList())['summary']['outgoing'], 300);
      await pos.revalidate(password);
      await pos.counterChange({'action': 'shared', 'enabled': false});
      db.addSupplier('Surtidora de prueba', '');
      await db.save();
      await pos.refresh();
      final created = await pos.stockChange('supply', {
        'action': 'create',
        'supplierId': db.suppliers.single['id'],
        'lines': [
          {'id': product, 'qty': 10, 'cost': 650},
        ],
      });
      final order = created['id'];
      final due = (await pos.stockList('supply'))['today'];
      final received = await pos.stockChange('supply', {
        'action': 'receive',
        'id': order,
        'version': created['order']['version'],
        'invoice': 'A-012',
        'paid': 1000,
        'method': 'Externo',
        'due': due,
        'lines': [
          {'id': product, 'qty': 8, 'cost': 710},
        ],
      });
      expect(current()['stock'], 29);
      expect(current()['cost'], 710);
      expect(received['order']['balance'], 4680);
      expect(received['order']['lines'][0]['pending'], 2);
      expect((await pos.stockList('supply'))['payable'], 4680);
      final closed = await pos.stockChange('supply', {
        'action': 'cancel',
        'id': order,
        'version': received['order']['version'],
        'note': 'No llegaron dos piezas.',
      });
      expect(closed['order']['balance'], 4680);
      final settled = await pos.stockChange('supply', {
        'action': 'pay',
        'id': order,
        'version': closed['order']['version'],
        'amount': 4680,
        'method': 'Externo',
      });
      expect(settled['order']['balance'], 0);
      final plan = await pos.stockList('supply', {'budget': 10000, 'days': 7});
      expect(plan['spent'] + plan['remaining'], 10000);
    },
  );
}
