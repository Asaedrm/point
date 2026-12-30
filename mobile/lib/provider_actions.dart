import 'dart:math';

import 'store.dart';

const servicePrices = [10, 20, 30, 50, 100, 200, 300, 500];
const sampleReceiver = <String, String>{
  'rfc': 'AAA010101AAA',
  'name': 'PRUEBA TIENDA',
  'zip': '01000',
  'regime': '601',
  'usage': 'G03',
};

String providerStatus(RecordMap j) => switch (j['state']) {
  'accepted' when j['cancelledBy'] != null => 'Cancelado',
  'accepted' when j['cash'] > 0 && j['movement'] == null =>
    'Falta registrar efectivo',
  'accepted' when j['movement'] != null => 'Efectivo registrado',
  'accepted' => 'Aceptado',
  'rejected' => 'Rechazado',
  _ => 'Por confirmar',
};
String providerReceipt(RecordMap j) => [
  'Cobrario · Simulación sin valor fiscal',
  j['label'],
  'Operación #${j['id']}',
  DateTime.fromMillisecondsSinceEpoch(j['at']).toString().split('.').first,
  j['folio'] ?? 'Sin folio',
  providerStatus(j),
  'Importe ${money(j['amount'])}',
  if (j['cash'] > j['amount']) 'Comisión ${money(j['cash'] - j['amount'])}',
  if (j['cash'] > 0) 'Total ${money(j['cash'])}',
].join('\n');

String providerLink(PosApi api, String token) {
  if (!RegExp(r'^[a-f0-9]{64}$').hasMatch(token)) throw const PosFailure(502);
  final base = api.isStaging
      ? 'https://app.staging.cobrario.com'
      : api.isProduction
      ? 'https://app.cobrario.com'
      : api.origin.scheme == 'http'
      ? api.origin.replace(port: 4301).origin
      : throw const PosFailure(412);
  return '$base/#autofactura/$token';
}

int _amount(String value) =>
    RegExp(r'^\d{1,5}([.,]\d{1,2})?$').hasMatch(value.trim())
    ? asCents(value.trim())
    : -1;

RecordMap? serviceQuote(
  String action,
  String target,
  String value,
  String fee,
  String scenario,
) {
  final reference = target.trim().toUpperCase();
  final amount = _amount(value);
  if (amount < 1000 || amount > 1000000) return null;
  final data = <String, dynamic>{
    'action': action,
    'reference': reference,
    'amount': amount,
    'scenario': scenario,
  };
  switch (action) {
    case 'fund':
      final cost = _amount(fee);
      if (!RegExp(r'^[A-Z0-9-]{6,50}$').hasMatch(reference) ||
          cost < 0 ||
          cost > amount) {
        return null;
      }
      return {...data, 'fee': cost};
    case 'topup':
      if (!RegExp(r'^550000\d{4}$').hasMatch(reference) ||
          !servicePrices.contains(amount / 100)) {
        return null;
      }
    case 'bill':
      if (!RegExp(r'^PRUEBA-[A-Z0-9-]{3,43}$').hasMatch(reference)) return null;
    default:
      return null;
  }
  return {
    ...data,
    'cash': amount + (action == 'bill' ? 500 : 0),
    'confirmed': true,
  };
}

typedef ProviderRequest = Future<RecordMap> Function(
  String path,
  RecordMap body,
);

/// Only an opaque key survives a network failure. No fiscal fields or phone
/// numbers enter the regular outbox. Never repeat an ambiguous submission.
class ProviderCommands {
  final ProviderRequest request;
  ProviderCommands(this.request);
  String? _pending;
  Future<RecordMap?> recover() async {
    final key = _pending;
    if (key == null) return null;
    final result = await request('providers-list', {'attempt': key});
    if (result['found'] is! bool) throw const PosFailure(502);
    _pending = null;
    return result['item'];
  }

  Future<RecordMap> submit(RecordMap data) async {
    if (_pending != null) {
      throw StateError('Actualiza antes de repetir la operación.');
    }
    final random = Random.secure();
    final key = List.generate(
      16,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    final journal = ![
      'link',
      'revoke',
      'lookup',
      'collect',
    ].contains(data['action']);
    try {
      final out = await request('providers', {...data, 'requestId': key});
      if (journal && out['item']?['id'] is! int) throw const PosFailure(502);
      return out;
    } on PosFailure catch (e) {
      if (!journal || e.status < 500) rethrow;
      _pending = key;
      final item = await recover();
      if (item == null) {
        throw StateError(
          'No se confirmó la solicitud. Consulta el historial antes de continuar.',
        );
      }
      return {'item': item, 'recovered': true};
    }
  }
}
