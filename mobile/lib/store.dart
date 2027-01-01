import 'dart:async';
import 'dart:io';

import 'package:crypto/crypto.dart';

import 'dart:math' show pow, Random;
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:intl/intl.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'wallet.dart';
import 'biometrics.dart';
import 'categories.dart';
import 'catalog_search.dart' show commercialGtin;
import 'product_limits.dart';
import 'team.dart';
import 'lan_register.dart' show LanRegister;

part 'retail.dart';
part 'retail_stock.dart';
part 'measurements.dart';
part 'benefits.dart';
part 'pos.dart';
part 'pos_live.dart';
part 'pos_snapshot.dart';
part 'credit.dart';
part 'counter.dart';
part 'delegated.dart';
part 'continuity.dart';

typedef RecordMap = Map<String, dynamic>;
const methods = ['Efectivo', 'Tarjeta', 'Transferencia', 'NFC'];

// Applied amounts exclude change. Older tickets and demo fixtures predate splits.
Map<String, int> paymentsOf(RecordMap entry, {String? fallback}) =>
    entry['payments'] == null
    ? {entry['method'] ?? fallback: entry['total']}
    : Map<String, int>.from(entry['payments']);

String paymentSummary(Map<String, int> payments) =>
    payments.entries.map((e) => '${e.key} ${money(e.value)}').join(' · ');

// Always draw cash first. Repeated partial refunds only use the balance left
// on each tender, even when the ticket is reopened on another register.
Map<String, int> _allocate(Map<String, int> funds, int cents) {
  final result = <String, int>{};
  for (final method in methods) {
    final available = funds[method] ?? 0;
    final take = available < cents ? available : cents;
    if (take > 0) result[method] = take;
    cents -= take;
  }
  if (cents != 0) throw StateError('Revisa el saldo del ticket');
  return result;
}

Map<String, int> _subtract(Map<String, int> funds, Map<String, int> used) => {
  for (final e in funds.entries)
    if (e.value > (used[e.key] ?? 0)) e.key: e.value - (used[e.key] ?? 0),
};
final _currency = NumberFormat.currency(
  locale: 'es_MX',
  symbol: r'$',
  decimalDigits: 2,
);
String money(num cents) => _currency.format(cents / 100);
String settlement(int difference) => difference > 0
    ? 'A cobrar'
    : difference < 0
    ? 'A devolver'
    : 'Sin diferencia';
int asCents(String input) =>
    ((double.tryParse(input.replaceAll(',', '.')) ?? 0) * 100).round();
DateTime today([DateTime? now]) {
  final d = now ?? DateTime.now();
  return DateTime(d.year, d.month, d.day);
}

List<RecordMap> rows(dynamic list) => (list as List).cast<RecordMap>();
int total(Iterable<RecordMap> list) =>
    list.fold(0, (a, b) => a + (b['total'] as int));
RecordMap line(RecordMap p, int qty) => {
  'id': p['id'],
  'name': p['name'],
  'price': p['price'],
  for (final key in [
    'unit',
    'regularPrice',
    'manualDiscount',
    'promotion',
    'warrantyDays',
    'warrantyTerms',
  ])
    if (p[key] != null) key: p[key],
  if (p['cost'] != null) 'cost': p['cost'],
  'qty': qty,
  'total': lineAmount(p, qty, p['price']),
};

// Mirrors the seeded sales in the web app. Only changes to the fixture are saved.
List<RecordMap> fixtures(List<RecordMap> catalog, DateTime anchor, int shop) {
  final result = <RecordMap>[];
  var seed = 44 + shop;
  double random() => (seed = seed * 16807 % 2147483647) / 2147483647;
  const counts = [94, 75, 63, 90, 52, 61, 34, 67, 49, 35, 59, 31, 42, 22];
  for (var ago = 0; ago < 63; ago++) {
    final start = DateTime(
      anchor.year,
      anchor.month,
      anchor.day - ago,
    ).millisecondsSinceEpoch;
    final count =
        ((ago < counts.length ? counts[ago] : 35 + random() * 40) *
                (shop == 0 ? 1 : .62))
            .round();
    for (var i = 0; i < count; i++) {
      final factor = random();
      final first = catalog[(pow(factor, 1.95) * catalog.length).floor()];
      final lines = [line(first, 1 + (random() * 4).floor())];
      final other = catalog[(random() * catalog.length).floor()];
      if (other != first && random() < .7) {
        lines.add(line(other, 1 + (random() * 3).floor()));
      }
      final m = random(),
          end = ago > 0 ? start + 21 * 3600000 : anchor.millisecondsSinceEpoch;
      result.add({
        'id': 9000 - ago * 120 - i,
        'at': (end - (end - start) * .62 * (i + 1) / count).round(),
        'lines': lines,
        'total': total(lines),
        'method':
            methods[m < .54
                ? 0
                : m < .84
                ? 1
                : 2],
        'box': i % 3 == 0 ? 1 : 0,
      });
    }
  }
  return result;
}

String phoneKey(String raw) {
  raw = raw.trim();
  if (!RegExp(r'^\+?[\d() .-]+$').hasMatch(raw)) return '';
  final digits = raw.replaceAll(RegExp(r'\D'), '');
  if (!raw.startsWith('+') && digits.length == 10) return '52$digits';
  if (RegExp(r'^52\d{10}$').hasMatch(digits) ||
      (raw.startsWith('+') &&
          !digits.startsWith('52') &&
          RegExp(r'^[1-9]\d{7,14}$').hasMatch(digits))) {
    return digits;
  }
  return '';
}

String? _barcodeAlias(String code) => RegExp(r'^0[0-9]{12}$').hasMatch(code)
    ? code.substring(1)
    : RegExp(r'^[0-9]{12}$').hasMatch(code)
    ? '0$code'
    : null;

RecordMap? lookupProduct(Iterable<RecordMap> products, String code) {
  if (code.trim().isEmpty) return null;
  final other = _barcodeAlias(code);
  return products.where((p) => p['code'] == code).firstOrNull ??
      (other == null
          ? null
          : products.where((p) => p['code'] == other).firstOrNull);
}

class Store {
  final SharedPreferences prefs;
  final List<RecordMap> catalog;
  late final RecordMap state;
  late final List<List<RecordMap>> demo;
  static const key = 'point.v1';
  final cart = <int, int>{};
  final discounts = <int, int>{};
  final packs = <int, RecordMap>{};
  final walletUpdates = ValueNotifier(0);
  final WalletApi walletApi;
  final PosSync? pos;
  RecordMap? wallet;
  Store._remote(this.prefs, PosSync remote, RecordMap snapshot)
    : catalog = const [],
      walletApi = remote.api,
      pos = remote {
    state = snapshot;
    demo = [[]];
  }

  int nextId(int demoId) => pos?.localId() ?? demoId;
  void send(String path, RecordMap body, {int? local, String result = 'id'}) =>
      pos?.record(path, body, local: local, result: result);

  Future<String> merchantId() async {
    if (pos != null) throw const PosFailure(403);
    const storage = 'point.wallet.shop';
    final location = branch;
    var id = prefs.getString(storage);
    if (id == null) {
      id = _randomId();
      await prefs.setString(storage, id);
    }
    return '$id-$location';
  }

  Future<RecordMap?> resolveWallet(String value) async => walletApi.post(
    'resolve',
    {'value': value, if (pos == null) 'merchant': await merchantId()},
  );

  bool get delegatedBuyer => wallet?['delegated'] == 'purchase';
  void chooseWallet(RecordMap? link) {
    if (link?['delegated'] == 'gift') {
      throw StateError('Usa un QR de canje en Recompensas.');
    }
    wallet = link == null
        ? null
        : {'token': link['token'], 'delegated': ?link['delegated']};
    walletUpdates.value++;
  }

  bool _syncing = false;
  bool _redeeming = false;
  // A sale revision is cleared only after that exact version reaches Wallet.
  Future<void> syncWallet() async {
    if (pos != null || _syncing) return;
    _syncing = true;
    try {
      for (final shop in rows(state['shops'])) {
        for (final s in rows(shop['sales']).toList()) {
          final revision = s['walletPending'];
          if (revision == null) continue;
          final id = s['id'].toString();
          final returned = (shop['returns'] as List).contains(s['id']);
          final events = rows(shop['refunds']?[id] ?? []);
          final credited = returned ? s['total'] : total(events);
          final returnedQty = <int, int>{};
          for (final event in events) {
            for (final item in rows(event['lines'])) {
              returnedQty[item['id']] =
                  (returnedQty[item['id']] ?? 0) + (item['qty'] as int);
            }
          }
          final result = await walletApi.post('deliver', {
            'token': s['wallet']['token'],
            'ticket': {
              'ref': shop['references'][id],
              'shop': shop['name'],
              'box': 'Caja 0${s['box'] + 1}',
              for (final field in [
                'id',
                'at',
                'method',
                'payments',
                'received',
                'allowance',
                'exchangeOf',
                'deposit',
                'layawayId',
                'rewardStep',
              ])
                if (s[field] != null) field: s[field],
              'lines': [
                for (final l in rows(s['lines']))
                  {
                    for (final field in [
                      'name',
                      'qty',
                      'price',
                      'unit',
                      'regularPrice',
                      'warrantyDays',
                      'warrantyTerms',
                    ])
                      if (l[field] != null) field: l[field],
                    'activeQty': returned
                        ? 0
                        : l['qty'] - (returnedQty[l['id']] ?? 0),
                  },
              ],
              'credited': credited,
              'returned': returned,
            },
          });
          if (result?['ok'] == true && s['walletPending'] == revision) {
            s.remove('walletPending');
            await prefs.setString(key, jsonEncode(state));
          }
        }
      }
    } catch (_) {
      // The pending revision persists across restarts and retries.
    } finally {
      _syncing = false;
    }
  }

  Store(this.prefs, this.catalog, {this.walletApi = const WalletApi()})
    : pos = null {
    final raw = prefs.getString(key);
    state = raw != null
        ? jsonDecode(raw)
        : {
            'anchor': DateTime.now().millisecondsSinceEpoch,
            'branch': 0,
            'box': 0,
            'shops': List.generate(
              2,
              (i) => <String, dynamic>{
                'name': i == 0 ? 'Sucursal Centro' : 'Sucursal Norte',
                'items': catalog
                    .map(
                      (p) => <String, dynamic>{
                        ...p,
                        'stock': i == 0
                            ? p['stock']
                            : (p['stock'] * .65).floor(),
                      },
                    )
                    .toList(),
                'open': [true, false],
                'sales': <RecordMap>[],
                'returns': <int>[],
                'changes': <RecordMap>[],
              },
            ),
          };
    // Strip details left in old local sales, keeping the order, returns and delivery token.
    state.remove('clients');
    for (final shop in rows(state['shops'])) {
      // Freeze the last known cost for receipts created before line costs
      // were recorded, so a later supplier delivery cannot rewrite margins.
      final costs = {
        for (final p in [...catalog, ...rows(shop['items'])])
          p['id']: p['cost'],
      };
      for (final sale in rows(shop['sales'])) {
        for (final item in rows(sale['lines'])) {
          item['cost'] ??= costs[item['id']] ?? 0;
        }
        for (final key in [
          'customer',
          'customerId',
          'client',
          'phone',
          'printedName',
        ]) {
          sale.remove(key);
        }
        if (sale['wallet'] != null) {
          sale['wallet'] = {'token': sale['wallet']['token']};
        }
      }
    }
    demo = List.generate(
      2,
      (i) => fixtures(
        catalog,
        DateTime.fromMillisecondsSinceEpoch(state['anchor']),
        i,
      ),
    );
  }
  Future<bool> save() async {
    if (pos != null) return pos!.save();
    final ok = await prefs.setString(key, jsonEncode(state));
    if (ok) unawaited(syncWallet());
    return ok;
  }

  int get branch => state['branch'];
  int get box => state['box'];
  RecordMap get shop => state['shops'][branch];
  String tillAt(int index) => shop['tills']?[index] ?? 'Caja 0${index + 1}';
  String get till => tillAt(box);
  // A till name can be reopened by another device. Persist the opening ID
  // at the time of the operation, never infer it when replaying the outbox.
  String requireShift() {
    final id = shop['shifts']?[till];
    if (!open || id is! String || id.isEmpty) {
      throw StateError(
        'Actualiza la caja para verificar el turno antes de continuar.',
      );
    }
    return id;
  }

  void createTill(String raw) {
    requirePermission('tills');
    final name = raw.trim();
    final tills = shop['tills'] as List;
    if (name.isEmpty ||
        name.length > 100 ||
        tills.contains(name) ||
        cart.isNotEmpty) {
      throw StateError('Elige un nombre de caja único.');
    }
    send('tills', {'action': 'create', 'box': name});
    tills.add(name);
    shop['open'].add(false);
    state['box'] = tills.length - 1;
  }

  void transfer(RecordMap product, String destination, int qty) {
    requireOwner();
    if ((product['code'] ?? '').isEmpty) {
      throw StateError('Asigna un código antes del traspaso.');
    }
    if (pos == null ||
        !products.contains(product) ||
        destination == pos!.api.branch ||
        !rows(pos!.profile['branches']).any((b) => b['id'] == destination) ||
        qty < 1 ||
        qty > product['stock'] - tracked(product) ||
        qty > available(product) - (cart[product['id']] ?? 0)) {
      throw StateError(
        'Revisa la sucursal y las unidades sin lote disponibles.',
      );
    }
    send('transfers', {
      'id': product['id'],
      'destination': destination,
      'qty': qty,
    });
    change(product, -qty, 'Traspaso');
    logAction(
      'Traspaso',
      "${product['name']} · ${displayQty(product, qty, pieces: true)}",
    );
  }

  void toggleTill(int cents) {
    requirePermission('tills');
    if (cents < 0 || cart.isNotEmpty) {
      throw StateError('Revisa el importe o el ticket actual.');
    }
    final id = pos == null
        ? null
        : open
        ? requireShift()
        : _randomId();
    send('tills', {
      'action': open ? 'close' : 'open',
      'box': till,
      'shiftId': ?id,
      'amount': cents,
    });
    if (id != null) {
      final shifts = shop['shifts'] ??= <String, dynamic>{};
      if (open) {
        shifts.remove(till);
      } else {
        shifts[till] = id;
      }
    }
    shop['open'][box] = !open;
    if (!open) {
      for (final r in approvals.where(
        (r) =>
            r['box'] == till && ['Pendiente', 'Aprobada'].contains(r['status']),
      )) {
        r['status'] = 'Vencida';
      }
    }
    logAction(open ? 'Apertura de caja' : 'Cierre de caja', till);
  }

  bool get open => shop['open'][box];
  List<RecordMap> get products => rows(shop['items']);
  List<RecordMap> get low =>
      products.where((p) => available(p) <= p['min']).toList()
        ..sort((a, b) => compareQty(a, available(a), b, available(b)));
  List<RecordMap> get history => [
    if (can('branchSales')) ...[
      ...rows(shop['sales']),
      ...demo[branch],
    ] else
      ...rows(shop['sales']).where((sale) => sale['sellerId'] == sellerId),
  ];
  bool returned(RecordMap s) => shop['returns'].contains(s['id']);
  Iterable<RecordMap> get allProducts =>
      products.followedBy(rows(shop['archived'] ?? []));
  RecordMap? lookup(String code) => lookupProduct(products, code);

  RecordMap find(int id) => products.firstWhere(
    (p) => p['id'] == id,
    orElse: () => rows(shop['archived'] ?? []).firstWhere((p) => p['id'] == id),
  );
  RecordMap cartLine(RecordMap product, int quantity, {int? percent}) {
    final item = retailLine(product, quantity, quote(product, quantity));
    final int discount = percent ?? discounts[product['id']] ?? 0;
    if (discount == 0) return item;
    if (!can('discounts')) throw StateError('Descuento no autorizado.');
    if (discount < 1 || discount > 99) {
      throw StateError('Usa un porcentaje entre 1 y 99.');
    }
    final int rounded = (item['price'] * (100 - discount) + 50) ~/ 100;
    final price = rounded > 0 ? rounded : 1;
    return {
      ...item,
      'regularPrice': product['price'],
      'price': price,
      'manualDiscount': discount,
      'total': lineAmount(item, quantity, price),
    };
  }

  void setDiscount(int id, int percent) {
    requirePermission('sell');
    requirePermission('discounts');
    if (pos?.terminalDraft != null || cart[id] == null) {
      throw StateError('No se puede modificar este ticket.');
    }
    final item = cartLine(find(id), cart[id]!, percent: percent);
    if (percent > 0 && packs.containsKey(id)) {
      throw StateError(
        'Quita el paquete antes de aplicar un descuento manual.',
      );
    }
    final floor = priceFloor(find(id), item['price']);
    if (percent > 0 && floor != null) throw StateError(floor);
    if (item['total'] < 1) throw StateError('El importe mínimo es un centavo.');
    if (percent == 0) {
      discounts.remove(id);
    } else {
      discounts[id] = percent;
    }
  }

  List<RecordMap> get lines =>
      cart.entries.map((e) => cartLine(find(e.key), e.value)).toList();
  void editProduct(
    RecordMap? existing,
    RecordMap data, {
    bool shareCatalog = false,
  }) {
    pos?.requireActive();
    final creating = existing == null;
    if (creating) requirePermission('prices');
    if (data['name'] is String && data['name'].length > productNameLimit) {
      throw StateError('El nombre admite hasta $productNameLimit caracteres.');
    }
    if (!creating &&
        (existing['archived'] == true || !products.contains(existing))) {
      throw StateError('El inventario cambió. Vuelve a abrir el producto.');
    }
    if (creating ||
        data.containsKey('category') &&
            data['category'] != existing['category']) {
      data = {
        ...data,
        'category': CategoryCatalog(
          products,
          suggestions: false,
        ).resolve(data['category'] ?? ''),
      };
    }
    final unit = data['unit'];
    if (![null, 'kg', 'L'].contains(unit) ||
        existing != null && existing['unit'] != unit) {
      throw StateError('La unidad de venta no se puede cambiar.');
    }
    final code = (data['code'] as String? ?? '').trim();
    if (lookupProduct(
          allProducts.where((p) => p['id'] != existing?['id']),
          code,
        ) !=
        null) {
      throw StateError('Este código ya está registrado.');
    }
    final p =
        existing ??
        <String, dynamic>{
          'id': nextId(
            allProducts.fold<int>(
                  0,
                  (max, p) => p['id'] > max ? p['id'] : max,
                ) +
                1,
          ),
          'image': '',
          'stock': 0,
        };
    final int stock = data['stock'];
    final int delta = stock - p['stock'] as int;
    final updates = <String, dynamic>{
      if (creating || code != (p['code'] ?? '')) 'code': code,
      if (data.containsKey('category') && data['category'] != p['category'])
        'category': data['category'],
      for (final k in ['name', 'unit', 'price', 'cost', 'min'])
        if (data[k] != p[k]) k: data[k],
    };
    if (creating && !can('finance') && updates['cost'] == 0) {
      updates.remove('cost');
    }
    if (updates.isNotEmpty) requirePermission('prices');
    if (updates.containsKey('cost')) requirePermission('finance');
    if (delta != 0) requirePermission('inventory');
    if ((measured(data) || pos != null) &&
        (stock > 999999 || data['min'] > 999999)) {
      throw StateError('La cantidad excede el máximo.');
    }
    if (stock < tracked(p)) throw StateError('Stock insuficiente');
    p.addAll(updates);
    if (creating) products.insert(0, p);
    if (pos != null) {
      if (creating) {
        // Consent belongs to this create request, never to the product or future edits.
        send('products', {
          ...updates,
          'stock': stock,
          if (shareCatalog && unit == null && commercialGtin(code))
            'shareCatalog': true,
        }, local: p['id']);
        p['version'] = 1;
      } else {
        if (updates.isNotEmpty) {
          send('products', {
            'id': p['id'],
            'version': p['version'],
            ...updates,
          });
          p['version']++;
        }
        if (delta != 0) {
          send('stock', {
            'id': p['id'],
            'version': p['version'],
            'action': delta > 0 ? 'in' : 'out',
            'qty': delta.abs(),
            'reason': 'Conteo',
          });
        }
      }
    }
    if (delta != 0) change(p, delta, creating ? 'Stock inicial' : 'Conteo');
    logAction(
      creating ? 'Alta de producto' : 'Edición de producto',
      "${p['name']} · ${money(p['price'])}${perUnit(p)} · ${displayQty(p, p['stock'], pieces: true)}",
    );
  }

  void change(RecordMap p, int delta, String reason) {
    if (p['stock'] + delta < tracked(p)) {
      throw StateError('Stock insuficiente');
    }
    p['stock'] += delta;
    if (pos != null) p['version']++;
    shop['changes'].insert(0, <String, dynamic>{
      'sellerId': sellerId,
      'name': p['name'],
      'delta': delta,
      'unit': ?p['unit'],
      'reason': reason,
      'at': DateTime.now().millisecondsSinceEpoch,
    });
  }

  void checkLineCount(int count) {
    if (count > maxTicketLines) {
      throw StateError(
        'Máximo $maxTicketLines productos distintos por ticket. Divide la venta antes de cobrar.',
      );
    }
  }

  void setMeasuredQuantity(RecordMap p, int qty) {
    requirePermission('sell');
    if (!products.contains(p) ||
        !measured(p) ||
        qty <= 0 ||
        qty > 999999 ||
        qty > available(p)) {
      throw StateError('Revisa la cantidad y las existencias.');
    }
    if (cartLine(p, qty)['total'] < 1) {
      throw StateError('El importe mínimo es un centavo.');
    }
    if (!cart.containsKey(p['id'])) checkLineCount(cart.length + 1);
    cart[p['id']] = qty;
  }

  bool add(RecordMap p) {
    requirePermission('sell');
    if (measured(p)) throw StateError('Indica el peso o volumen.');
    final id = p['id'], qty = cart[id] ?? 0;
    if (qty >= available(p)) return false;
    if (qty == 0) checkLineCount(cart.length + 1);
    cart[id] = qty + 1;
    return true;
  }

  List<RecordMap> get _paused => rows(shop['paused'] ??= <RecordMap>[]);
  List<RecordMap> get paused =>
      can('branchSales') ? _paused : _paused.where(canSeeSale).toList();

  void discardPaused(RecordMap draft) {
    requirePermission('sell');
    if (!paused.contains(draft)) {
      throw StateError('Venta en pausa no disponible.');
    }
    send('paused', {'action': 'discard', 'id': draft['id']});
    _paused.remove(draft);
  }

  int pauseSale() {
    requirePermission('sell');
    checkBasicTicket();
    if (cart.isEmpty) throw StateError('El ticket está vacío');
    checkLineCount(cart.length);
    final int id = nextId((shop['pausedCounter'] ?? 0) + 1);
    final items = lines;
    _paused.insert(0, <String, dynamic>{
      'sellerId': sellerId,
      'id': id,
      'at': DateTime.now().millisecondsSinceEpoch,
      'box': till,
      'lines': items,
      'total': total(items),
      if (wallet != null) 'wallet': {'token': wallet!['token']},
    });
    send('paused', {
      'action': 'hold',
      'box': till,
      'lines': posLines(items),
      if (wallet != null) 'walletToken': wallet!['token'],
    }, local: id);
    shop['pausedCounter'] = id;
    logAction('Venta pausada', 'P$id · ${money(total(items))}');
    chooseWallet(null);
    discounts.clear();
    cart.clear();
    return id;
  }

  // A paused order never reserves units. Check quantities and prices again
  // before removing it from the queue. Never replace another shopper's cart.
  List<RecordMap> refreshedLines(RecordMap draft) {
    if (!paused.contains(draft)) {
      throw StateError('Venta en pausa no disponible');
    }
    final items = <RecordMap>[];
    for (final item in rows(draft['lines'])) {
      final product = products.where((p) => p['id'] == item['id']).firstOrNull;
      if (product == null) continue;
      final usable = available(product);
      if (usable <= 0) continue;
      final int discount = can('discounts') ? item['manualDiscount'] ?? 0 : 0;
      items.add(
        cartLine(
          product,
          item['qty'] > usable ? usable : item['qty'],
          percent: discount,
        ),
      );
    }
    return items;
  }

  bool draftChanged(RecordMap draft, List<RecordMap> items) {
    final original = rows(draft['lines']);
    return original.length != items.length ||
        items.indexed.any(
          (e) =>
              e.$2['qty'] != original[e.$1]['qty'] ||
              e.$2['price'] != original[e.$1]['price'],
        );
  }

  void resumeSale(RecordMap draft, {bool acceptChanges = false}) {
    requirePermission('sell');
    if (cart.isNotEmpty || wallet != null) {
      throw StateError('Pausa el ticket actual o quita la Wallet vinculada.');
    }
    final items = refreshedLines(draft);
    if (items.isEmpty) throw StateError('Sin existencias para esta venta.');
    checkLineCount(items.length);
    if (!acceptChanges && draftChanged(draft, items)) {
      throw StateError('Confirma precios y cantidades antes de retomar.');
    }
    for (final item in items) {
      cart[item['id']] = item['qty'];
      if (item['manualDiscount'] case final int value) {
        discounts[item['id']] = value;
      }
    }
    chooseWallet(
      draft['wallet'] ??
          (pos != null && draft['walletLinked'] == true
              ? {'token': 'paused:${draft['id']}'}
              : null),
    );
    send('paused', {'action': 'resume', 'id': draft['id']});
    _paused.remove(draft);
    logAction('Venta retomada', "P${draft['id']} · ${money(total(items))}");
  }

  // Run before starting a terminal charge as well as before changing stock.
  void checkCheckout(
    Map<String, int> applied,
    int received, {
    String? paymentRef,
  }) {
    checkLineCount(cart.length);
    if (pos == null) return;
    pos!.requireActive();
    checkPosBody({
      'requestId': '0' * 32,
      'ref': '0' * 35,
      'box': till,
      'shiftId': requireShift(),
      'lines': posLines(lines),
      'payments': applied,
      'paymentRef': ?paymentRef,
      'received': received,
      if (wallet != null) 'walletToken': wallet!['token'],
    });
  }

  RecordMap sell(
    String method,
    int received, {
    Map<String, int>? payments,
    String? paymentRef,
  }) {
    requirePermission('sell');
    checkBasicTicket();
    if (hasRetail) verifyRetail();
    if (sharedRegister && discounts.isNotEmpty) {
      throw StateError('Confirma el descuento con internet antes de cobrar.');
    }
    if (pos?.counterDraft != null || pos?._creditBusy == true) {
      throw StateError('Confirma el movimiento anterior antes de cobrar.');
    }
    if (pos?.creditDraft != null) {
      throw StateError('Confirma el movimiento de fiado antes de cobrar.');
    }
    final pending = pos?.terminalDraft;
    final items = lines;
    final applied = payments ?? {method: total(items)};
    if (pos?.recoveryIssue case final issue?) throw StateError(issue);
    if (pending != null &&
        (pending['order'] == null ||
            paymentRef != "MP-${pending['order']}" ||
            pending['amount'] != total(lines) ||
            jsonEncode(pending['lines']) != jsonEncode(pos!.terminalLines) ||
            pending['state'] != 'approved' ||
            (pending['card'] ?? pending['amount']) != applied['Tarjeta'] ||
            (pending['box'] != null &&
                (pending['box'] != till ||
                    pending['shiftId'] != requireShift())) ||
            applied.keys.any((k) => k != 'Tarjeta' && k != 'Efectivo'))) {
      throw StateError('Consulta el cobro pendiente antes de volver a cobrar.');
    }
    if (paymentRef != null &&
        history.any((sale) => sale['paymentRef'] == paymentRef)) {
      throw StateError('Esta orden ya tiene un ticket. Sincroniza la caja.');
    }
    if (method != (applied.length > 1 ? 'Mixto' : applied.keys.firstOrNull)) {
      throw StateError('Revisa las formas de pago');
    }
    checkCheckout(applied, received, paymentRef: paymentRef);
    final ticket = _post(items, applied, received, terminal: pending != null);
    if (paymentRef != null) ticket['paymentRef'] = paymentRef;
    logAction(
      'Venta',
      "#${ticket['id']} · $method · ${money(ticket['total'])}",
    );
    send('sales', {
      'ref': reference(ticket),
      'box': till,
      'lines': posLines(items),
      'payments': applied,
      'paymentRef': ?paymentRef,
      'received': received,
      if (wallet != null) 'walletToken': wallet!['token'],
    }, local: ticket['id']);
    _linkDelivery(ticket, wallet);
    if (pending != null) state.remove('terminalDraft');
    chooseWallet(null);
    discounts.clear();
    cart.clear();
    return ticket;
  }

  void _linkDelivery(RecordMap ticket, RecordMap? link) {
    if (link == null) return;
    if (pos != null) {
      ticket['walletLinked'] = true;
      if (rewards['enabled']) ticket['rewardStep'] = rewards['step'];
      return;
    }
    ticket['wallet'] = {'token': link['token']};
    ticket['walletPending'] = 1;
    if (rewards['enabled']) ticket['rewardStep'] = rewards['step'];
  }

  // A remote order has its own contents and optional delivery route, independent
  // of the in-progress counter sale. Recheck every line before touching stock.
  RecordMap sellOrder(List<RecordMap> items, {RecordMap? delivery}) {
    requirePermission('sell');
    final seen = <int>{};
    final lines = <RecordMap>[];
    for (final proposed in items) {
      final id = proposed['id'], qty = proposed['qty'];
      if (id is! int || !seen.add(id) || qty is! int || qty < 1) {
        throw StateError('Revisa los productos y cantidades del pedido.');
      }
      final p = find(id);
      final current = quote(p, qty);
      if (current['unit'] != proposed['unit'] ||
          current['price'] != proposed['price'] ||
          qty > available(p)) {
        throw StateError('Revisa los precios y existencias del pedido.');
      }
      lines.add(current);
    }
    final amount = total(lines);
    final sale = _post(lines, {'Efectivo': amount}, amount);
    _linkDelivery(sale, delivery);
    return sale;
  }

  RecordMap _post(
    List<RecordMap> items,
    Map<String, int> applied,
    int received, {
    RecordMap? reservation,
    bool terminal = false,
  }) {
    pos?.requireActive();
    if (pos != null) requireShift();
    checkLineCount(items.length);
    if (shop['lanActive'] == true) {
      throw StateError('Vincula la caja local para registrar esta venta.');
    }
    final amount = total(items);
    if (!open ||
        items.isEmpty ||
        received < amount ||
        (received > amount && !applied.containsKey('Efectivo')) ||
        applied.entries.any((e) => !methods.contains(e.key) || e.value <= 0) ||
        applied.values.fold<int>(0, (sum, n) => sum + n) != amount ||
        items.any(
          (l) =>
              l['qty'] <= 0 ||
              l['total'] < 1 ||
              l['unit'] != find(l['id'])['unit'] ||
              l['total'] != lineAmount(l, l['qty'], l['price']) ||
              (reservation == null &&
                  l['qty'] >
                      available(find(l['id'])) +
                          (terminal
                              ? find(l['id'])['ownTerminalHeld'] as int? ?? 0
                              : 0)),
        )) {
      throw StateError('Revisa la caja, el pago y las existencias');
    }
    final id = nextId(9001 + (shop['sales'] as List).length);
    final ticket = <String, dynamic>{
      'id': id,
      'sellerId': sellerId,
      'at': DateTime.now().millisecondsSinceEpoch,
      'lines': items,
      'method': applied.length > 1 ? 'Mixto' : applied.keys.single,
      'payments': Map<String, int>.of(applied),
      'total': amount,
      'received': received,
      'box': box,
      if (reservation != null) ...{
        'deposit': reservation['paid'],
        'layawayId': reservation['id'],
      },
    };
    final ref = reference(ticket);
    if (pos != null) ticket['ref'] = ref;
    if (reservation == null) {
      for (final l in items) {
        if (terminal) {
          final p = find(l['id']);
          final int held = p['ownTerminalHeld'] ?? 0;
          if (held > 0) {
            p['pickupHeld'] -= held;
            p['terminalHeld'] -= held;
            p['ownTerminalHeld'] = 0;
          }
        }
        _consume(l, 'Venta #$id');
      }
    }
    shop['sales'].insert(0, ticket);
    return ticket;
  }

  RecordMap exchange(RecordMap sale, Map<int, int> picked, Map<int, int> next) {
    requirePermission('sell');
    if (retailTicket(sale) ||
        sale['paymentRef']?.toString().startsWith('MP-') == true) {
      throw StateError('Devuelve la mercancía y registra una venta nueva.');
    }
    if (isExternalSale(sale)) {
      throw StateError(
        'Devuelve el importe por el banco o la terminal externa.',
      );
    }
    final items = <RecordMap>[];
    for (final e in next.entries) {
      final p = find(e.key);
      if (e.value < 1 || e.value > available(p)) {
        throw StateError('Stock insuficiente');
      }
      final replacement = quote(p, e.value);
      if (replacement['total'] < 1) {
        throw StateError('El importe mínimo es un centavo.');
      }
      items.add(replacement);
    }
    if (items.isEmpty) throw StateError('Escanea un producto nuevo');
    checkLineCount(items.length);
    final expectedCredited = credited(sale);
    final event = refund(sale, picked, true);
    final price = total(items);
    final delta = price - (event['total'] as int);
    final applied = paymentsOf(event);
    final tender = sale['method'] == 'Mixto' ? 'Efectivo' : sale['method'];
    if (delta > 0) applied[tender] = (applied[tender] ?? 0) + delta;
    final ticket = _post(
      items,
      delta < 0 ? _subtract(applied, _allocate(applied, -delta)) : applied,
      price,
    );
    _linkDelivery(ticket, sale['wallet']);
    ticket['exchangeOf'] = sale['id'];
    ticket['allowance'] = event['total'];
    event['replacement'] = ticket['id'];
    event['difference'] = delta;
    send(
      'refunds',
      {
        'ref': reference(sale),
        'expectedCredited': expectedCredited,
        'box': till,
        'lines': posLines(rows(event['lines']), price: false),
        'replacement': posLines(items),
        'replacementRef': reference(ticket),
      },
      local: ticket['id'],
      result: 'replacement',
    );
    logAction(
      'Cambio',
      "#${sale['id']} → #${ticket['id']} · ${settlement(delta)} ${money(delta.abs())}",
    );
    if (delta != 0) {
      event['settlement'] = delta > 0
          ? {tender: delta}
          : _allocate(applied, -delta);
    }
    return event;
  }

  String reference(RecordMap s) {
    if (pos != null && s['ref'] != null) return s['ref'];
    final refs = shop['references'] ??= <String, dynamic>{};
    final random = Random.secure();
    return refs[s['id'].toString()] ??=
        'PT1${List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join().toUpperCase()}';
  }

  RecordMap? lookupReceipt(String code) {
    final refs = shop['references'] as Map?;
    final key = refs?.entries
        .where((e) => e.value == code.trim().toUpperCase())
        .firstOrNull
        ?.key;
    if (key == null) return null;
    return history.where((s) => s['id'].toString() == key).firstOrNull;
  }

  List<RecordMap> refunds(RecordMap s) =>
      rows(shop['refunds']?[s['id'].toString()] ?? []);
  int credited(RecordMap s) => returned(s) ? s['total'] : total(refunds(s));
  Map<String, int> netPayments(RecordMap sale) {
    if (returned(sale)) return {};
    var balance = paymentsOf(sale);
    for (final event in refunds(sale)) {
      balance = _subtract(balance, paymentsOf(event, fallback: sale['method']));
    }
    return balance;
  }

  Map<String, int> refundPayments(RecordMap sale, int cents) =>
      _allocate(netPayments(sale), cents);

  int remaining(RecordMap s, RecordMap l) {
    if (returned(s)) return 0;
    int count = l['qty'];
    for (final event in refunds(s)) {
      for (final item in rows(event['lines'])) {
        if (item['id'] == l['id']) count -= item['qty'] as int;
      }
    }
    return count;
  }

  RecordMap netSale(RecordMap s) {
    if (refunds(s).isEmpty) return s;
    final adjusted = [
      for (final l in rows(s['lines']))
        if (remaining(s, l) > 0) line(l, remaining(s, l)),
    ];
    return {...s, 'lines': adjusted, 'total': total(adjusted)};
  }

  RecordMap refund(
    RecordMap s, [
    Map<int, int>? quantities,
    bool replacing = false,
  ]) {
    if (isCreditSale(s)) {
      throw StateError(
        'La devolución del fiado requiere confirmación en línea.',
      );
    }
    if (!open || returned(s)) {
      throw StateError('Caja cerrada o ticket devuelto');
    }
    if (!history.contains(s)) {
      throw StateError('La venta no pertenece a esta sucursal');
    }
    final selected = <RecordMap>[];
    final returnedBefore = <int, int>{};
    var complete = true;
    for (final l in rows(s['lines'])) {
      final left = remaining(s, l);
      final n = quantities == null ? left : quantities[l['id']] ?? 0;
      if (n != left) complete = false;
      if (n == 0 && quantities?.containsKey(l['id']) != true) continue;
      if (n <= 0 ||
          n > left ||
          ![
            ...products,
            ...rows(shop['archived'] ?? []),
          ].any((p) => p['id'] == l['id'])) {
        throw StateError('Cantidad no disponible para devolver');
      }
      final credit = refundAmount(l, left, n);
      if (credit < 1 || left > n && lineAmount(l, left - n, l['price']) < 1) {
        throw StateError('Ajusta la cantidad o devuelve el saldo completo.');
      }
      selected.add({...line(l, n), 'total': credit});
      returnedBefore[l['id']] = l['qty'] - left;
    }
    if (selected.isEmpty ||
        quantities != null && selected.length != quantities.length) {
      throw StateError('Selecciona productos del ticket');
    }
    if (pos != null) requireShift();
    checkLineCount(selected.length);
    final event = <String, dynamic>{
      'at': DateTime.now().millisecondsSinceEpoch,
      'box': till,
      'lines': selected,
      'total': total(selected),
      'payments': refundPayments(s, total(selected)),
    };
    final expectedCredited = credited(s);
    consumeRefund(s);
    final logs = shop['refunds'] ??= <String, dynamic>{};
    (logs[s['id'].toString()] ??= <RecordMap>[]).add(event);
    if (s['wallet'] != null) {
      s['walletPending'] = logs[s['id'].toString()].length + 1;
    }
    if (complete) shop['returns'].add(s['id']);
    if (!replacing) {
      send('refunds', {
        'ref': reference(s),
        'expectedCredited': expectedCredited,
        'box': till,
        'lines': posLines(selected, price: false),
      });
      logAction('Devolución', "#${s['id']} · ${money(event['total'])}");
    }
    for (final l in selected) {
      final original = rows(s['lines']).firstWhere((x) => x['id'] == l['id']);
      final claim = activeClaim(s, original);
      if (claim != null && remaining(s, original) == 0) {
        claim['status'] = 'Devuelto';
        claim['closed'] = event['at'];
        logAction('Garantía cerrada', "G${claim['id']} · Producto devuelto");
      }
      _restore(
        original,
        returnedBefore[l['id']]!,
        l['qty'],
        "Devolución #${s['id']} · $till",
      );
    }
    return event;
  }
}
