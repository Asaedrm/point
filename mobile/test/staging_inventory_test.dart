// Explicit, read-only check of the inventory created by verify-inventory.cjs.
// Keep credentials out of the Flutter build and all logged assertions.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/store.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  if (!const bool.fromEnvironment('POINT_STAGING_INVENTORY')) return;
  TestWidgetsFlutterBinding.ensureInitialized();
  test('Flutter lee el inventario y las devoluciones del piloto web', () async {
    final previous = HttpOverrides.current;
    HttpOverrides.global = null;
    addTearDown(() => HttpOverrides.global = previous);
    SharedPreferences.setMockInitialValues({});
    final public = HttpClient();
    try {
      final req = await public.getUrl(
        Uri.parse('https://api.cobrario.com/readyz'),
      );
      req.followRedirects = false;
      final response = await req.close().timeout(const Duration(seconds: 10));
      expect(response.statusCode, 200);
      final state = jsonDecode(await utf8.decodeStream(response));
      expect(state['service'], 'point-api');
      expect(state['environment'], 'staging');
      expect(state['ready'], true);
    } finally {
      public.close(force: true);
    }
    final file = File('../.tools/point-staging/hosted/piloto-granel.json');
    final stat = await file.stat();
    expect(stat.mode & 63, 0);
    expect(
      await file.resolveSymbolicLinks(),
      file.absolute.uri.normalizePath().toFilePath(),
    );
    final account = jsonDecode(await file.readAsString());
    expect(account['tenant'] == 'piloto-granel', true);
    final api = await PosApi('https://api.cobrario.com').login(account);
    addTearDown(() async {
      await api.request('logout', {});
    });
    final profile = await api.request('me');
    expect(profile['scope']['tenant'], 'piloto-granel');
    final db = await PosSync.open(
      await SharedPreferences.getInstance(),
      api.select(profile['scope']['branch']),
      profile,
    );
    addTearDown(() => db.pos!.stop());
    RecordMap product(String name) =>
        db.products.singleWhere((p) => p['name'] == name);
    final rice = product('Arroz a granel');
    final oil = product('Aceite a granel');
    final bag = product('Bolsa sin código');
    expect(bag['code'], '');
    expect(db.lookup('') == null, true);
    expect(db.lookup(rice['code'])?['id'], rice['id']);
    expect(displayQty(rice, rice['stock']), '1.45 kg');
    expect(displayQty(oil, oil['stock']), '1.75 L');
    expect(db.quote(bag, 1)['total'], 400);
    expect(db.quote(rice, 375)['total'], 2996);
    expect(db.quote(oil, 250)['total'], 1200);
    final sale = db.history.singleWhere(
      (s) => s['lines'][0]['name'] == rice['name'],
    );
    expect(sale['lines'][0]['qty'], 375);
    expect(sale['lines'][0]['unit'], 'kg');
    expect(db.refunds(sale).length, 2);
    expect(db.credited(sale), 2996);
    expect(db.pos!.pending, 0);
  });
}
