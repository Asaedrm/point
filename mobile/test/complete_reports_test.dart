import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/business.dart';
import 'package:point/growth.dart';
import 'package:point/main.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'pos_test.dart' show Server, profile;

class _Reports extends Server {
  bool wrong = false;
  final RecordMap item = {
    'id': 1,
    'name': 'Pan',
    'category': 'Alimentos',
    'price': 100,
    'stock': 2,
    'cost': 40,
    'image': '',
    'min': 1,
    'code': 'PAN',
    'version': 1,
  };
  _Reports() {
    availableProducts = [item];
  }
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (path.startsWith('forecast?days=')) {
      final days = int.parse(Uri.parse(path).queryParameters['days']!);
      final demand = (501 * days + 13) ~/ 14;
      return {
        'days': days,
        'items': [
          {
            ...item,
            'sold': 501,
            'demand': demand,
            'pending': 7,
            'suggested': demand - (wrong ? 8 : 9),
          },
        ],
      };
    }
    if (path == 'overview') {
      return {
        'total': wrong ? 50100 : 54000,
        'week': 54000,
        'month': 54000,
        'count': 502,
        'open': 1,
        'branches': [
          for (final id in ['north', 'south'])
            <String, dynamic>{
              'id': id,
              'name': id == 'north' ? 'Norte' : 'Sur',
              'count': id == 'north' ? 501 : 1,
              for (final field in ['total', 'week', 'month'])
                field: id == 'north' ? 50100 : 3900,
              'open': id == 'north' ? 1 : 0,
              'expired': 0,
              'expiring': 0,
              'low': 0,
              'due': 0,
            },
        ],
      };
    }
    return super.request(path, data);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late _Reports api;
  late Store db;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    api = _Reports();
    db = await PosSync.open(
      await SharedPreferences.getInstance(),
      api,
      profile(),
    );
  });
  test('Pronóstico completo descuenta stock y compras pendientes de los 501 artículos vendidos', () async {
    expect((await db.fullForecast(7)).single.suggested, 242);
    expect((await db.fullForecast(14)).single.suggested, 492);
    api.wrong = true;
    await expectLater(db.fullForecast(14), throwsA(isA<PosFailure>()));
  });
  test(
    'El consolidado exige que coincidan transacciones e importes por sucursal',
    () async {
      expect((await db.fullOwnerOverview()).length, 2);
      api.wrong = true;
      await expectLater(db.fullOwnerOverview(), throwsA(isA<PosFailure>()));
    },
  );
  testWidgets(
    'Modo propietario muestra todas las sucursales verificadas a 360 px',
    (t) async {
      t.view.physicalSize = const Size(360, 740);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      await t.pumpWidget(Point(db));
      await t.pumpAndSettle();
      await t.tap(find.text('Más'));
      await t.pumpAndSettle();
      await t.tap(find.text('Modo propietario'));
      await t.pumpAndSettle();
      expect(find.textContaining('502 ventas · 2 sucursales'), findsOneWidget);
      expect(find.text(money(54000)), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );
}
