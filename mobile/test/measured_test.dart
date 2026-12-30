import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/business.dart';
import 'package:point/measured_amount.dart';
import 'package:point/store.dart';
import 'package:point/till.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const rice = <String, dynamic>{
    'name': 'Arroz',
    'category': 'Granos',
    'stock': 1250,
    'min': 250,
    'price': 7990,
    'cost': 3500,
    'unit': 'kg',
    'code': '',
  };
  late Store db;
  late Server api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    api = Server();
    db = await PosSync.open(
      await SharedPreferences.getInstance(),
      api,
      profile(),
    );
    db.toggleTill(0);
  });
  tearDown(() async {
    await db.pos!.stop();
  });

  test('Sin código se elige por ID. Los códigos internos tienen dígito verificador', () {
    db.editProduct(null, rice);
    db.editProduct(null, {...rice, 'name': 'Trigo'});
    expect(db.products.length, 2);
    expect(db.lookup(''), isNull);
    expect(db.lookup(' '), isNull);
    final barcode = internalBarcode(db.allProducts);
    expect(barcode, matches(RegExp(r'^2\d{12}$')));
    var sum = 0;
    for (var i = 0; i < barcode.length; i++) {
      sum += int.parse(barcode[i]) * (i.isEven ? 1 : 3);
    }
    expect(sum % 10, 0);
    final item = db.products.last;
    db.editProduct(item, {...item, 'code': barcode});
    expect(db.lookup(barcode), same(item));
    expect(
      () => db.editProduct(null, {...rice, 'code': barcode}),
      throwsStateError,
    );
    expect(
      () => db.editProduct(item, {...item, 'unit': 'L'}),
      throwsStateError,
    );
  });
  test(
    'El ticket, la cola y las devoluciones usan cantidades enteras y centavos',
    () async {
      db.editProduct(null, rice);
      final p = db.products.single;
      expect(parseQty(p, '0,375'), 375);
      expect(parseQty(p, '1.2345'), isNull);
      expect(parseQty(p, '1000'), isNull);
      expect(parseQty({}, '0.1'), isNull);
      expect(displayQty(p, 375), '0.375 kg');
      expect(compareQty(p, 375, {}, 1), lessThan(0));
      expect(compareQty(p, 1250, {}, 1), greaterThan(0));
      expect(() => db.add(p), throwsStateError);
      expect(() => db.setMeasuredQuantity(p, 0), throwsStateError);
      expect(() => db.setMeasuredQuantity(p, 1251), throwsStateError);
      db.setMeasuredQuantity(p, 375);
      expect(Till(db, null).count, 1);
      expect(total(db.lines), 2996);
      final sale = db.sell('Efectivo', 3000);
      expect(p['stock'], 875);
      expect(sale['total'], 2996);
      expect(sale['lines'][0]['unit'], 'kg');
      final first = db.refund(sale, {p['id']: 125});
      final second = db.refund(sale, {p['id']: 250});
      expect(first['total'] + second['total'], 2996);
      expect(p['stock'], 1250);
      await db.save();
      await db.pos!.sync();
      expect(db.pos!.pending, 0);
      final writes = api.writes;
      expect(writes[1]['data']['unit'], 'kg');
      expect(writes[2]['data']['lines'][0], {
        'id': 41,
        'unit': 'kg',
        'qty': 375,
        'price': 7990,
      });
      expect(writes.last['data']['lines'][0], {
        'id': 41,
        'unit': 'kg',
        'qty': 250,
      });
    },
  );
  test('Dos devoluciones conservan el centavo impar y el costo por litro', () {
    db.editProduct(null, {...rice, 'unit': 'L', 'price': 2999, 'cost': 1001});
    final p = db.products.first;
    expect(purchaseLine(p, 1500, 1001)['total'], 1502);
    db.setMeasuredQuantity(p, 1000);
    final sale = db.sell('Efectivo', 2999);
    expect(db.refund(sale, {p['id']: 500})['total'], 1499);
    expect(db.refund(sale, {p['id']: 500})['total'], 1500);
    expect(db.returned(sale), isTrue);
  });
  testWidgets('La cantidad se valida antes de agregar al ticket', (t) async {
    int? entered;
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () async {
                entered = await measuredAmount(
                  context,
                  rice,
                  maximum: 1250,
                  initial: 0,
                  amount: (n) => lineAmount(rice, n, 7990),
                  confirm: 'Agregar al ticket',
                );
              },
              child: const Text('Pesar'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('Pesar'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextFormField), '1.251');
    await t.pump();
    expect(t.widget<FilledButton>(find.byType(FilledButton)).onPressed, isNull);
    await t.enterText(find.byType(TextFormField), '0,375');
    await t.pump();
    expect(find.textContaining('29.96'), findsOneWidget);
    await t.tap(find.text('Agregar al ticket'));
    await t.pumpAndSettle();
    expect(entered, 375);
  });
}
