// Local integration check against the Rust development bridge, without a device.
import 'dart:io';

import 'package:point/wallet.dart';

Future<void> main() async {
  if (WalletApi.base != 'http://127.0.0.1:4303') {
    throw StateError('Usa -DPOINT_WALLET_URL=http://127.0.0.1:4303');
  }
  const api = WalletApi();
  final url = await api.signup();
  if (url != 'http://localhost:4303/#registro') {
    throw StateError('Enlace de Wallet inesperado.');
  }
  final route = await api.post('resolve', {
    'value': '55 1234 5678',
    'merchant': '0123456789abcdef0123456789abcdef-1',
  });
  if (route == null || route.length != 1 || route['token'] is! String) {
    throw StateError('La caja debe recibir solo una referencia.');
  }
  final balance = await api.post('balance', route);
  if (balance?['points'] is! int) {
    throw StateError('Saldo no válido.');
  }
  try {
    await api.post('demo', {});
  } on HttpException {
    stdout.writeln('OK · Registro, vínculo, saldo y separación de perfiles.');
    return;
  }
  throw StateError('La caja recibió una sesión de comprador.');
}
