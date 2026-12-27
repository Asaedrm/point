// Invoked by the opt-in Tauri LAN integration test. Never print a pairing code.
import 'dart:convert';
import 'dart:io';

import 'package:point/lan_link.dart';
import 'package:point/reader_link.dart';

void check(bool ok, String label) {
  if (!ok) throw StateError('Invalid $label');
}

Future<void> main() async {
  final raw = await stdin
      .transform(utf8.decoder)
      .transform(const LineSplitter())
      .first;
  final code = PairCode.parseLan(raw)!;
  final link = await LanLink.connect(code, tenant: 't', branch: 'b');
  try {
    check(
      link.session == 'abcd' * 8 &&
          link.branchName == 'Centro' &&
          link.box == 'Caja 01',
      'hello',
    );
    final state = await link.request({'type': 'state', 'version': -1});
    final item = state['products'][0];
    check(
      state['ok'] &&
          item['id'] == 1 &&
          item['stock'] == 1 &&
          item['price'] == 1000,
      'catalog',
    );
    final sale = {
      'type': 'sale',
      'requestId': 'a' * 32,
      'received': 1200,
      'lines': [
        {'id': 1, 'qty': 1, 'price': 1000},
      ],
    };
    final paid = await link.request(sale);
    check(
      paid['ok'] &&
          paid['sale']['requestId'] == sale['requestId'] &&
          paid['sale']['total'] == 1000,
      'cash payment',
    );
    final replay = await link.request(sale);
    check(
      replay['ok'] && replay['sale']['ref'] == paid['sale']['ref'],
      'idempotent replay',
    );
    final rejected = await link.request({...sale, 'requestId': 'b' * 32});
    check(rejected['ok'] == false, 'out-of-stock request');
  } finally {
    link.close();
  }
}
