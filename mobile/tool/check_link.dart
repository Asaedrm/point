// Runs against the opt-in Rust integration test, without a camera or UI.
import 'dart:convert';
import 'dart:io';

import 'package:point/reader_link.dart';

Future<void> main() async {
  final raw = await stdin
      .transform(utf8.decoder)
      .transform(const LineSplitter())
      .first;
  final fields = raw.split(':');
  for (final index in [4, 5]) {
    final changed = [...fields];
    changed[index] =
        (fields[index][0] == '0' ? '1' : '0') + fields[index].substring(1);
    try {
      final connection = await ReaderLink.connect(
        PairCode.parse(changed.join(':'))!,
      );
      connection.close();
      throw StateError('Unexpected connection');
    } on IOException {
      continue;
    }
  }
  final connection = await ReaderLink.connect(PairCode.parse(raw)!);
  if (connection.checkout != 'Centro · Caja 01') {
    throw StateError('Unexpected checkout');
  }
  for (final code in ['7501000000012', '7501000000012', '999']) {
    final result = await connection.scan(code);
    if (result['ok'] != (code != '999')) throw StateError('Invalid reply');
  }
  final cart = await connection.ticket();
  final edited = await connection.remove(cart['version'], {
    1: cart['lines'][0]['qty'],
  });
  if (edited['quantity'] != 0) throw StateError('Unexpected items');
  connection.close();
}
