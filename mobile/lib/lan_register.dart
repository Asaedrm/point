import 'dart:convert';

import 'lan_link.dart';
import 'store.dart';
import 'team.dart';

/// Only the desktop owns inventory, prices and receipts for a local shift.
/// This journal is never part of the regular POS outbox.
class LanRegister {
  final Store db;
  final LanChannel channel;
  final String key;
  final cart = <int, int>{};
  final products = <int, RecordMap>{};
  final history = <RecordMap>[];
  int version = -1;
  RecordMap? pending;
  String? pendingSession;
  bool _working = false;
  bool get working => _working;
  bool get sameShift => pendingSession == channel.session;
  bool get available =>
      cart.isNotEmpty &&
      cart.entries.every((e) => e.value <= (products[e.key]?['stock'] ?? 0));

  static String storageKey(PosSync pos) => 'point.lan.v1.${pos.key}';
  static RecordMap? outstanding(PosSync pos) {
    final raw = pos.prefs.getString(storageKey(pos));
    if (raw == null || raw.startsWith('{"pending":null,')) return null;
    return jsonDecode(raw)['pending'];
  }

  static bool unresolved(PosSync pos) => outstanding(pos) != null;

  // The cloud has closed the shift. An unconfirmed payment must be checked
  // against the host's tickets by the operator, never silently sent again.
  static Future<void> reconcileClosed(Store db, String requestId) async {
    check(db);
    final pos = db.pos!;
    if (db.shop['lanActive'] == true ||
        pos.failure != null ||
        pos.error != null ||
        outstanding(pos)?['requestId'] != requestId) {
      throw StateError('Actualiza el turno con internet antes de conciliar.');
    }
    if (!await db.prefs.remove(storageKey(pos))) {
      throw StateError('No se pudo guardar la conciliación.');
    }
  }

  static void check(Store db) {
    final pos = db.pos;
    if (pos == null ||
        !db.can('sell') ||
        pos.locked ||
        !pos.canRetry ||
        pos.pending != 0 ||
        pos.syncing ||
        pos.refreshing ||
        db.cart.isNotEmpty ||
        db.wallet != null) {
      throw StateError(
        'Termina o pausa tu venta y sincroniza los cambios antes de vincular.',
      );
    }
  }

  LanRegister(this.db, this.channel) : key = storageKey(db.pos!) {
    check(db);
    final raw = db.prefs.getString(key);
    if (raw != null) {
      final saved = jsonDecode(raw);
      pending = saved['pending'];
      pendingSession = saved['session'];
      if (sameShift) history.addAll(rows(saved['history']));
    }
  }

  Future<void> start() async {
    check(db);
    // A stale server snapshot must not silently re-enable an independent till.
    db.shop['lanActive'] = true;
    db.state['dirty'] = true;
    if (!await db.pos!.persist()) {
      throw StateError('No se pudo guardar el turno.');
    }
    await poll();
  }

  static int unitPrice(RecordMap item, int units) {
    int price = item['price'];
    for (final t in rows(item['tiers'] ?? [])) {
      if (t['min'] <= units && t['price'] < price) price = t['price'];
    }
    return price;
  }

  int get amount => cart.entries.fold(
    0,
    (sum, e) => sum + e.value * unitPrice(products[e.key]!, e.value),
  );

  void change(int id, int qty) {
    if (pending != null || qty < 0) return;
    if (!cart.containsKey(id) && cart.length >= 200) {
      throw StateError('Máximo 200 productos por ticket.');
    }
    if (qty == 0) {
      cart.remove(id);
    } else if (qty <= products[id]!['stock'] || qty < (cart[id] ?? 0)) {
      cart[id] = qty;
    } else {
      throw StateError('No hay más unidades disponibles.');
    }
  }

  void _apply(RecordMap reply) {
    if (reply['products'] != null) {
      final fresh = <int, RecordMap>{};
      final metadata = {for (final item in db.products) item['id']: item};
      for (final p in rows(reply['products'])) {
        if (p['id'] is! int ||
            p['name'] is! String ||
            p['code'] is! String ||
            p['stock'] is! int ||
            p['stock'] < 0 ||
            p['price'] is! int ||
            p['price'] < 1 ||
            fresh.containsKey(p['id'])) {
          throw const FormatException();
        }
        for (final tier in rows(p['tiers'] ?? [])) {
          if (tier['min'] is! int ||
              tier['min'] < 1 ||
              tier['price'] is! int ||
              tier['price'] < 1) {
            throw const FormatException();
          }
        }
        // Thresholds and thumbnails are display hints. Never substitute
        // prices, quantities or discounts from the server snapshot.
        final existing = metadata[p['id']];
        fresh[p['id']] = {
          ...p,
          'min': existing?['min'] ?? 0,
          'image': existing?['image'] ?? '',
        };
      }
      for (final id in cart.keys) {
        fresh.putIfAbsent(id, () => {...products[id]!, 'stock': 0});
      }
      products
        ..clear()
        ..addAll(fresh);
      version = reply['version'];
    }
  }

  Future<bool> poll() async {
    if (_working) return false;
    check(db);
    _working = true;
    try {
      final reply = await channel.request({
        'type': 'state',
        'version': version,
      });
      if (reply['ok'] != true) {
        throw StateError(reply['message'] ?? 'Turno no disponible.');
      }
      _apply(reply);
      return reply['products'] != null;
    } finally {
      _working = false;
    }
  }

  Future<void> _save(RecordMap? request, List<RecordMap> receipts) async {
    final payload = jsonEncode({
      'pending': request,
      'session': channel.session,
      'history': receipts,
    });
    try {
      if (await db.prefs.setString(key, payload)) return;
    } catch (_) {
      // The preferences cache is updated before the platform write finishes.
    }
    await db.prefs.reload();
    throw StateError(
      'No se pudo guardar el ticket. Revisa el espacio disponible.',
    );
  }

  Future<RecordMap> pay(int received) async {
    check(db);
    if (_working || pending != null || !available || received < amount) {
      throw StateError(
        'Revisa tu ticket, las existencias y el efectivo recibido.',
      );
    }
    final request = <String, dynamic>{
      'type': 'sale',
      'requestId': newOrderId(),
      'received': received,
      'lines': [
        for (final e in cart.entries)
          <String, dynamic>{
            'id': e.key,
            'qty': e.value,
            'price': unitPrice(products[e.key]!, e.value),
          },
      ],
    };
    _working = true;
    try {
      // Do not send if persistence failed. A restart can safely replay this ID.
      await _save(request, history);
      pendingSession = channel.session;
      pending = request;
      return await _commit(replay: false);
    } finally {
      _working = false;
    }
  }

  Future<RecordMap> retry() async {
    check(db);
    if (_working || pending == null || !sameShift) {
      throw StateError(
        'Vuelve a vincular el turno original para verificar esta venta.',
      );
    }
    _working = true;
    try {
      return await _commit(replay: true);
    } finally {
      _working = false;
    }
  }

  Future<RecordMap> _commit({required bool replay}) async {
    check(db);
    final request = pending!;
    final response = await channel.request(request);
    if (response['ok'] == false) {
      // A denial after losing an earlier acknowledgement does not prove the
      // original ticket failed. Keep the journal until we know it is settled.
      if (replay) {
        throw StateError(
          'No se pudo confirmar el cobro anterior. Revisa su ticket en la computadora.',
        );
      }
      await _save(null, history);
      pending = null;
      _apply(response);
      throw StateError(response['message'] ?? 'La caja rechazó la venta.');
    }
    final sale = response['sale'];
    final total = rows(request['lines'])
        .fold<int>(0, (sum, l) => sum + (l['qty'] * l['price'] as int));
    if (response['ok'] != true ||
        sale is! RecordMap ||
        sale['requestId'] != request['requestId'] ||
        sale['total'] != total ||
        sale['received'] != request['received'] ||
        sale['box'] != channel.box ||
        sale['ref'] is! String ||
        sale['at'] is! int ||
        sale['lines'] is! List) {
      throw const FormatException('Confirmación incompleta');
    }
    final requested = {
      for (final item in rows(request['lines'])) item['id']: item,
    };
    for (final item in rows(sale['lines'])) {
      final match = requested.remove(item['id']);
      if (match == null ||
          match['qty'] != item['qty'] ||
          match['price'] != item['price'] ||
          item['name'] is! String) {
        throw const FormatException('Los productos del ticket no coinciden');
      }
    }
    if (requested.isNotEmpty) {
      throw const FormatException('Faltan productos en el ticket');
    }
    final recent = [sale, ...history.take(24)];
    await _save(null, recent);
    pending = null;
    cart.clear();
    history
      ..clear()
      ..addAll(recent);
    _apply(response);
    return sale;
  }

  // Explicit manual reconciliation only, after reviewing a closed shift.
  Future<void> reconciled() async {
    if (_working || sameShift || pending == null) return;
    await _save(null, history);
    pending = null;
  }
}
