import 'business.dart';
import 'store.dart';
import 'team.dart';

const messageChannel = 'WhatsApp', shopChannel = 'Tienda en línea';
const pickupStates = ['Nuevo', 'En preparación', 'Listo', 'Entregado'];
const cancelled = 'Cancelado';
bool activePickup(RecordMap order) =>
    order['status'] != cancelled && order['status'] != pickupStates.last;
String pickupCode(RecordMap order) => order['externalId'] != null
    ? (order['externalId'] as String).substring(0, 8).toUpperCase()
    : "P${order['id']}";

class PickupCounter {
  final RecordMap order;
  final _scans = <int, RecordMap>{};
  PickupCounter(this.order);

  int count(int id) => _scans[id]?['qty'] ?? 0;
  bool get complete =>
      rows(order['lines']).every((l) => count(l['id']) == l['qty']);
  void clear() => _scans.clear();

  String scan(Store db, String raw) {
    final p = db.lookup(raw.trim());
    final item = rows(order['lines'])
        .where((l) => l['id'] == p?['id'])
        .firstOrNull;
    if (p == null || item == null) {
      throw StateError('Este producto no pertenece al pedido.');
    }
    final int id = p['id'];
    final qty = count(id) + 1;
    if (qty > item['qty']) {
      throw StateError("Ya verificaste todas las unidades de ${p['name']}.");
    }
    _scans[id] = {'code': raw.trim(), 'qty': qty};
    return complete
        ? 'Pedido verificado. Ya puedes cobrar.'
        : "${p['name']} · $qty de ${item['qty']}";
  }

  List<RecordMap> finish(Store db, RecordMap current) {
    if (!identical(current, order) || !complete) {
      throw StateError('Escanea todas las unidades del pedido.');
    }
    for (final entry in _scans.entries) {
      if (db.lookup(entry.value['code'])?['id'] != entry.key) {
        throw StateError('Cambió el código. Vuelve a verificar.');
      }
    }
    return _scans.values.toList();
  }
}

// Storefront and sales share a catalog. Never serialize purchase cost, barcodes,
// customer contact information, Wallet tokens or internal stock metadata.
extension PickupStore on Store {
  RecordMap get storefront => shop['storefront'] ??= <String, dynamic>{
    'name': shop['name'],
    'pickup': 'Recoge en mostrador con tu folio.',
    'open': true,
    'hidden': <int>[],
  };
  List<RecordMap> get _pickups => rows(shop['pickups'] ??= <RecordMap>[]);
  List<RecordMap> get pickups => visibleDocuments(_pickups);
  List<RecordMap> get awaitingPickup => pickups.where(activePickup).toList();
  Set<int> get excludedProducts {
    final excluded = Set<int>.from(storefront['hidden']);
    final visible = storefront['visible'];
    if (visible is List) {
      final selected = visible.toSet();
      for (final p in products) {
        if (!selected.contains(p['id'])) excluded.add(p['id']);
      }
    }
    return excluded;
  }

  List<RecordMap> catalogForOrder(String channel) {
    final hidden = excludedProducts;
    if (channel == shopChannel && !storefront['open']) return [];
    return products
        .where(
          (p) =>
              available(p) > 0 &&
              (channel == messageChannel ||
                  canPublishProduct(p) && !hidden.contains(p['id'])),
        )
        .toList();
  }

  void configureStore(String name, String pickup, bool open, Set<int> hidden) {
    requirePermission('store');
    if (name.trim().isEmpty ||
        name.trim().length > (pos == null ? 60 : 80) ||
        pickup.trim().isEmpty ||
        pickup.trim().length > 200) {
      throw StateError('Revisa el nombre y las indicaciones para recoger.');
    }
    final visible = <int>[
      for (final p in products)
        if (canPublishProduct(p) && !hidden.contains(p['id'])) p['id'],
    ];
    if (open && visible.isEmpty) {
      throw StateError('Elige al menos un producto o pausa la tienda.');
    }
    if (visible.length > 500) {
      throw StateError('Elige hasta 500 productos para la tienda.');
    }
    final selection = {
      'visible': visible,
      'hidden': hidden.length <= 500 ? hidden.toList() : <int>[],
    };
    if (pos != null) {
      send('settings', {
        'pickup': pickup.trim(),
        'open': open,
        ...selection,
        'receiptNote': storefront['receiptNote'] ?? '',
        'version': storefront['version'],
      });
      storefront['version']++;
    }
    storefront.addAll({
      'name': name.trim(),
      'pickup': pickup.trim(),
      'open': open,
      ...selection,
      if (storefront['url'] != null) 'pending': true,
    });
    logAction(open ? 'Tienda actualizada' : 'Tienda pausada', name.trim());
  }

  RecordMap publication() {
    requirePermission('store');
    final items = catalogForOrder(shopChannel);
    if (items.length > 500) {
      throw StateError('Selecciona hasta 500 productos para publicar.');
    }
    final offers = activePromotions;
    return {
      for (final key in ['name', 'pickup', 'open']) key: storefront[key],
      'products': [
        for (final p in items)
          <String, dynamic>{
            for (final key in ['id', 'name', 'price', 'category']) key: p[key],
            'stock': available(p),
            if (RegExp(r'^(?:[1-9]|1[0-9]|20)\.png$')
                .hasMatch(p['image'] ?? ''))
              'image': p['image'],
            'offers': [
              for (final o in offers.where((o) => o['product'] == p['id']))
                {'min': o['min'], 'percent': o['percent']},
            ],
          },
      ],
    };
  }

  Future<String> publishStore() async {
    final record = storefront, payload = publication();
    if (pos != null) {
      await save();
      await pos!.sync();
      if (pos!.pending != 0) {
        throw StateError('Sincroniza los movimientos antes de compartir.');
      }
    }
    final result = await walletApi.post(
      'publish',
      pos != null ? {} : {'merchant': await merchantId(), 'store': payload},
    );
    final link = Uri.tryParse(result?['url'] ?? '');
    if (link == null ||
        !['http', 'https'].contains(link.scheme) ||
        link.host.isEmpty ||
        record != storefront) {
      throw StateError('No se pudo actualizar el enlace.');
    }
    record['url'] = link.toString();
    final domain = result?['domain'];
    if (domain is String && link.host != domain) {
      record['reservedDomain'] = domain;
    } else {
      record.remove('reservedDomain');
    }
    record.remove('pending');
    logAction('Catálogo compartido', record['name']);
    return link.toString();
  }

  RecordMap placePickup(String channel, Map<int, int> counts) {
    requirePermission('orders');
    if (channel == shopChannel) requirePermission('store');
    if (![shopChannel, messageChannel].contains(channel) || counts.isEmpty) {
      throw StateError('Selecciona productos para el pedido.');
    }
    final choices = {for (final p in catalogForOrder(channel)) p['id']: p};
    final lines = <RecordMap>[];
    for (final entry in counts.entries) {
      final p = choices[entry.key];
      if (p == null || entry.value < 1 || entry.value > available(p)) {
        throw StateError('Revisa la disponibilidad de los productos.');
      }
      final quoted = quote(p, entry.value);
      if (quoted['total'] < 1) {
        throw StateError('Cada importe debe alcanzar un centavo.');
      }
      lines.add(quoted);
    }
    final id = pos == null ? null : newOrderId();
    send('orders', {'id': id, 'channel': channel, 'lines': posLines(lines)});
    return _addPickup(
      channel,
      lines,
      DateTime.now().millisecondsSinceEpoch,
      externalId: id,
    );
  }

  RecordMap _addPickup(
    String channel,
    List<RecordMap> items,
    int at, {
    String? externalId,
  }) {
    final order = <String, dynamic>{
      'id': nextId(1 + _pickups.length),
      'channel': channel,
      'at': at,
      'status': pickupStates.first,
      'externalId': ?externalId,
      'lines': items,
      'total': total(items),
    };
    _pickups.insert(0, order);
    logAction(
      'Pedido recibido',
      "${pickupCode(order)} · $channel · ${money(order['total'])}",
    );
    return order;
  }

  bool _held(RecordMap order) =>
      order['channel'] == shopChannel &&
      (order['status'] == 'En preparación' || order['status'] == 'Listo');

  void _hold(RecordMap order, int direction) {
    for (final item in rows(order['lines'])) {
      final p = products.where((p) => p['id'] == item['id']).firstOrNull;
      if (p == null) continue;
      final int qty = (p['pickupHeld'] ?? 0) + direction * item['qty'];
      p['pickupHeld'] = qty < 0 ? 0 : qty;
    }
  }

  List<RecordMap> refreshQuote(RecordMap order) {
    requirePermission('orders');
    if (!pickups.contains(order) || !activePickup(order)) {
      throw StateError('Pedido no disponible.');
    }
    final next = <RecordMap>[];
    for (final item in rows(order['lines'])) {
      final p = products.where((p) => p['id'] == item['id']).firstOrNull;
      final int own = _held(order) ? item['qty'] : 0;
      if (p == null ||
          p['unit'] != item['unit'] ||
          available(p) + own < item['qty']) {
        throw StateError(
          "Stock insuficiente de ${item['name']}. Repón existencias o cancela el pedido.",
        );
      }
      next.add(quote(p, item['qty']));
    }
    return next;
  }

  void updatePickup(RecordMap order) {
    requirePermission('orders');
    final latest = refreshQuote(order);
    send('orders/reprice', {
      'id': order['externalId'],
      'lines': posLines(latest),
    });
    order['lines'] = latest;
    order['total'] = total(latest);
    logAction(
      'Precios de pedido actualizados',
      "${pickupCode(order)} · ${money(order['total'])}",
    );
  }

  // Status moves forward exactly once. Only an in-person handoff makes a sale.
  RecordMap? changePickup(
    RecordMap order,
    String target, {
    PickupCounter? counter,
  }) {
    requirePermission('orders');
    if (!pickups.contains(order) || !activePickup(order)) {
      throw StateError('Pedido ya atendido.');
    }
    final stage = pickupStates.indexOf(order['status']);
    if (target != cancelled &&
        (stage < 0 || target != pickupStates[stage + 1])) {
      throw StateError('Revisa el estado del pedido.');
    }
    RecordMap? sale;
    if (target != cancelled) {
      final previous = rows(order['lines']);
      final latest = refreshQuote(order);
      if (latest.indexed.any((e) => e.$2['price'] != previous[e.$1]['price'])) {
        throw StateError(
          'El precio cambió. Actualiza el pedido antes de cobrar.',
        );
      }
      if (target == 'En preparación' && order['channel'] == shopChannel) {
        _hold(order, 1);
      }
      if (target == pickupStates.last) {
        requirePermission('sell');
        if (!open) throw StateError('Abre la caja para cobrar.');
        List<RecordMap>? scans;
        if (_held(order)) {
          if (counter == null) {
            throw StateError('Verifica los productos antes de entregar.');
          }
          scans = counter.finish(this, order);
        }
        for (final item in latest) {
          if ((cart[item['id']] ?? 0) + item['qty'] >
              available(find(item['id'])) +
                  (scans != null ? item['qty'] as int : 0)) {
            throw StateError(
              'El ticket de caja en curso necesita estas unidades. Termina esa venta primero.',
            );
          }
        }
        if (scans != null) _hold(order, -1);
        try {
          sale = sellOrder(latest);
        } catch (_) {
          if (scans != null) _hold(order, 1);
          rethrow;
        }
        order['ticket'] = sale['id'];
        send('sales', {
          'box': till,
          'orderId': order['externalId'],
          'pickupScans': ?scans,
          'ref': reference(sale),
          'lines': posLines(latest),
          'payments': sale['payments'],
          'received': sale['received'],
        }, local: sale['id']);
      }
    }
    if (target == cancelled && _held(order)) _hold(order, -1);
    order['status'] = target;
    if (pos != null && sale == null) {
      send('order-status', {'id': order['externalId'], 'status': target});
    }
    if (pos == null && order['externalId'] != null) order['pending'] = true;
    logAction(
      "Pedido · $target",
      "${pickupCode(order)}${sale == null ? '' : ' · Ticket #${sale['id']} · ${money(sale['total'])}'}",
    );
    return sale;
  }

  Future<void> sendPickupState(RecordMap order) async {
    if (order['pending'] != true || !pickups.contains(order)) return;
    final target = order['status'];
    final result = await walletApi.post('order-status', {
      'merchant': await merchantId(),
      'id': order['externalId'],
      'status': target,
    });
    if (result?['ok'] != true) {
      throw StateError('El estado sigue pendiente de envío.');
    }
    if (order['status'] == target) order.remove('pending');
  }

  Future<int> receiveOrders() async {
    if (pos != null) {
      final before = {for (final o in pickups) o['externalId']};
      await pos!.refresh();
      if (pos!.error != null) throw StateError(pos!.error!);
      return pickups.where((o) => !before.contains(o['externalId'])).length;
    }
    final current = shop;
    final merchant = await merchantId();
    final response = await walletApi.post('orders', {'merchant': merchant});
    if (current != shop || response?['orders'] is! List) {
      throw StateError('Revisa la conexión con tu tienda.');
    }
    final known = {for (final o in pickups) o['externalId']};
    var added = 0;
    for (final o in rows(response!['orders'])) {
      final id = o['id'];
      if (id is! String ||
          !RegExp(r'^[0-9a-fA-F]{32}$').hasMatch(id) ||
          known.contains(id) ||
          ![shopChannel, messageChannel].contains(o['channel']) ||
          !pickupStates.take(3).contains(o['status']) ||
          o['at'] is! int ||
          o['at'] <= 0 ||
          o['at'] > 8640000000000000 ||
          o['lines'] is! List) {
        continue;
      }
      final lines = <RecordMap>[], ids = <int>{};
      final incoming = o['lines'] as List;
      if (incoming.isEmpty || incoming.length > 500) continue;
      for (final l in incoming) {
        if (l is! RecordMap ||
            l['id'] is! int ||
            !ids.add(l['id']) ||
            l['qty'] is! int ||
            l['qty'] < 1 ||
            l['qty'] > 999999 ||
            l['price'] is! int ||
            l['price'] < 1 ||
            l['price'] > 99999999999 ||
            l['name'] is! String) {
          break;
        }
        lines.add(
          line({
            for (final key in ['id', 'price', 'name']) key: l[key],
            'unit': ?l['unit'],
          }, l['qty']),
        );
      }
      if (lines.length != incoming.length) continue;
      known.add(id);
      _addPickup(o['channel'], lines, o['at'], externalId: id)['status'] =
          o['status'];
      added++;
    }
    if (added > 0) _pickups.sort((a, b) => (b['at'] as int).compareTo(a['at']));
    return added;
  }
}

class Forecast {
  final RecordMap product;
  final int sold, recent, stock, pending, demand;
  const Forecast(
    this.product,
    this.sold,
    this.recent,
    this.stock,
    this.pending,
    this.demand,
  );
  int get id => product['id'];
  int get suggested => (demand - stock - pending).clamp(0, demand);
}

typedef Answer = ({String title, String detail, String? action});
const forecastTitle = 'Reabastecimiento',
    pickupTitle = 'Pedidos',
    profitTitle = 'Gastos y rentabilidad',
    lotTitle = 'Lotes y mermas';

String normalizeSearch(String input) {
  var result = input.trim().toLowerCase();
  for (final entry in {
    'á': 'a',
    'é': 'e',
    'í': 'i',
    'ó': 'o',
    'ú': 'u',
    'ü': 'u',
  }.entries) {
    result = result.replaceAll(entry.key, entry.value);
  }
  return result;
}

extension BusinessInsights on Store {
  Future<List<Forecast>> fullForecast(int days) async {
    final report = await forecastReport(days);
    requirePermission('inventory');
    final current = {for (final p in products) p['id']: p};
    final items = rows(report['items']);
    if (report['days'] != days ||
        items.length != current.length.clamp(0, 500)) {
      throw const PosFailure(502);
    }
    return items.map((row) {
      final p = current.remove(row['id']);
      if (p == null ||
          row['unit'] != p['unit'] ||
          row['name'] != p['name'] ||
          row['cost'] != p['cost'] ||
          [
            'sold',
            'stock',
            'pending',
            'demand',
            'suggested',
          ].any((k) => row[k] is! int || row[k] < 0)) {
        throw const PosFailure(502);
      }
      final result = Forecast(
        p,
        row['sold'],
        0,
        row['stock'],
        row['pending'],
        (row['sold'] * days + 13) ~/ 14,
      );
      if (result.demand != row['demand'] ||
          result.suggested != row['suggested']) {
        throw const PosFailure(502);
      }
      return result;
    }).toList();
  }

  List<Forecast> forecast(int days) {
    requireReports();
    requirePermission('inventory');
    if (![7, 14, 30].contains(days)) throw StateError('Revisa el plazo.');
    final start = afterDays(-13).millisecondsSinceEpoch,
        end = afterDays(1).millisecondsSinceEpoch;
    final recentStart = afterDays(-6).millisecondsSinceEpoch;
    final counts = <int, int>{}, pending = <int, int>{}, recent = <int, int>{};
    for (final sale in history) {
      if (sale['at'] < start || sale['at'] >= end || returned(sale)) continue;
      for (final l in rows(sale['lines'])) {
        final int id = l['id'];
        final qty = remaining(sale, l);
        counts[id] = (counts[id] ?? 0) + qty;
        if (sale['at'] >= recentStart) recent[id] = (recent[id] ?? 0) + qty;
      }
    }
    for (final order in orders.where((o) => o['status'] == 'Pendiente')) {
      for (final l in rows(order['lines'])) {
        pending[l['id']] = (pending[l['id']] ?? 0) + (l['qty'] as int);
      }
    }
    return products.map((p) {
      final id = p['id'];
      final units = counts[id] ?? 0;
      return Forecast(
        p,
        units,
        recent[id] ?? 0,
        available(p),
        pending[id] ?? 0,
        (units * days + 13) ~/ 14,
      );
    }).toList()..sort((a, b) {
      final gap = compareQty(b.product, b.suggested, a.product, a.suggested);
      return gap != 0 ? gap : compareQty(b.product, b.sold, a.product, a.sold);
    });
  }

  Answer askBusiness(String question) {
    requireReports();
    requirePermission('inventory');
    final q = normalizeSearch(question);
    bool mentions(List<String> words) => words.any(q.contains);
    final now = today();
    final (period, periodStart, end) = q.contains('ayer')
        ? ('ayer', afterDays(-1), now)
        : q.contains('semana')
        ? ('esta semana', afterDays(1 - now.weekday), afterDays(1))
        : mentions(['mes', 'mensual'])
        ? ('este mes', DateTime(now.year, now.month), afterDays(1))
        : ('hoy', now, afterDays(1));
    final sales = history.where(
      (s) =>
          s['at'] >= periodStart.millisecondsSinceEpoch &&
          s['at'] < end.millisecondsSinceEpoch &&
          !returned(s),
    );
    if (mentions(['sucursal', 'tiendas'])) {
      if (!isOwner) {
        return (
          title: 'Ventas por sucursal',
          detail: 'Solo el propietario puede comparar sucursales.',
          action: null,
        );
      }
      final shops = ownerOverview()
        ..sort((a, b) => (b['total'] as int).compareTo(a['total']));
      return (
        title: 'Ventas por sucursal hoy',
        detail: shops
            .map((s) => "${s['name']} · ${money(s['total'])}")
            .join('\n'),
        action: 'Modo propietario',
      );
    }
    if (mentions([
          'pedido',
          'whatsapp',
          'recoger',
          'entregar',
          'tienda en linea',
        ]) &&
        !mentions(['comprar', 'proveedor'])) {
      final active = awaitingPickup;
      final ready = active.where((o) => o['status'] == 'Listo').length;
      return (
        title: active.isEmpty
            ? 'Sin pedidos pendientes'
            : '${active.length} pedidos abiertos',
        detail:
            'Listos para recoger · $ready. Importe por cobrar · ${money(total(active))}. Se registra como venta al entregar.',
        action: can('orders') ? pickupTitle : null,
      );
    }
    if (mentions(['apartad', 'por cobrar', 'abono', 'deben'])) {
      final open = openLayaways;
      final paid = open.fold<int>(0, (n, e) => n + (e['paid'] as int));
      final overdue = open.where((e) => e['due'] < now.millisecondsSinceEpoch);
      return (
        title: 'Por cobrar en apartados · ${money(total(open) - paid)}',
        detail:
            '${open.length} apartados activos · ${overdue.length} vencidos. Anticipos recibidos · ${money(paid)}.',
        action: can('sell') ? 'Apartados' : null,
      );
    }
    if (mentions(['caduc', 'lote', 'venc', 'merma'])) {
      final expired = expiringLots
          .where((l) => l['expires'] < today().millisecondsSinceEpoch)
          .length;
      return (
        title: '${expiringLots.length} lotes requieren revisión',
        detail:
            'Vencidos · $expired. Vencen en los próximos 7 días · ${expiringLots.length - expired}. Mermas $period · ${money(profitBetween(periodStart, end).shrinkage)}.',
        action: can('inventory') ? lotTitle : null,
      );
    }
    if (mentions([
      'mas vendid',
      'mejor vendid',
      'mas se vend',
      'vendio mas',
      'vendi mas',
      'mas sal',
      'top',
    ])) {
      final units = <int, int>{};
      final productsById = <int, RecordMap>{};
      for (final sale in sales) {
        for (final line in rows(sale['lines'])) {
          final int id = line['id'];
          productsById[id] = line;
          final qty = remaining(sale, line);
          if (qty > 0) units[id] = (units[id] ?? 0) + qty;
        }
      }
      final top = units.entries.toList()
        ..sort(
          (a, b) => compareQty(
            productsById[b.key]!,
            b.value,
            productsById[a.key]!,
            a.value,
          ),
        );
      return (
        title: 'Más vendidos $period',
        detail: top.isEmpty
            ? 'Sin ventas en este periodo.'
            : top
                  .take(3)
                  .map(
                    (p) =>
                        '${productsById[p.key]!['name']} · ${displayQty(productsById[p.key]!, p.value, pieces: true)}',
                  )
                  .join('\n'),
        action: forecastTitle,
      );
    }
    if (mentions(['tendencia', 'subi', 'bajaron'])) {
      final top =
          (forecast(7).where((f) => f.recent > 0).toList()..sort(
                (a, b) => compareQty(b.product, b.recent, a.product, a.recent),
              ))
              .take(3);
      return (
        title: 'Más vendidos en 7 días',
        detail: top.isEmpty
            ? 'Sin ventas en este periodo.'
            : '${top.map((f) => "${f.product['name']} · ${displayQty(f.product, f.recent, pieces: true)} (antes ${displayQty(f.product, f.sold - f.recent)})").join('\n')}\nComparado con los 7 días anteriores.',
        action: forecastTitle,
      );
    }
    if (mentions([
      'agot',
      'inventario',
      'stock',
      'existen',
      'cuant',
      'quedan',
      'unidad',
    ])) {
      final match = products.where((p) {
        final name = normalizeSearch(p['name']);
        return q.contains(name) ||
            (p['code'].isNotEmpty && q.contains(p['code'])) ||
            name
                .split(' ')
                .where((word) => word.length >= 4)
                .any(q.split(RegExp(r'[^a-z0-9]')).contains);
      }).toList();
      if (match.length == 1) {
        final p = match.single;
        return (
          title: p['name'] as String,
          detail:
              "Disponibles · ${displayQty(p, available(p))}. Stock mínimo · ${displayQty(p, p['min'])}. Precio por unidad · ${money(quote(p, 1)['price'])}${perUnit(p)}.",
          action: forecastTitle,
        );
      }
      if (mentions([
        'agot',
        'inventario',
        'stock',
        'existen',
        'quedan',
        'unidad',
      ])) {
        final items = low;
        return (
          title: '${items.length} productos con stock bajo',
          detail: items.isEmpty
              ? 'Las existencias superan los mínimos.'
              : items
                    .take(4)
                    .map(
                      (p) =>
                          "${p['name']} · ${displayQty(p, available(p))} disponibles",
                    )
                    .join('\n'),
          action: forecastTitle,
        );
      }
    }
    if (mentions([
      'reponer',
      'repongo',
      'compr',
      'surtir',
      'abastec',
      'proveedor',
      'falta',
      'proyec',
      'pedir',
    ])) {
      final days = q.contains('30')
          ? 30
          : q.contains('14')
          ? 14
          : 7;
      final picks = forecast(days).where((f) => f.suggested > 0);
      final units = picks.fold<int>(0, (sum, f) => sum + f.suggested);
      return (
        title: picks.any((f) => measured(f.product))
            ? '${picks.length} productos para $days días'
            : '$units unidades para $days días',
        detail: picks.isEmpty
            ? 'El stock y los pedidos pendientes cubren la proyección.'
            : '${picks.take(3).map((f) => "${f.product['name']} · ${displayQty(f.product, f.suggested, pieces: true)}").join('\n')}\nCon ventas netas de 14 días, stock y pedidos en curso.',
        action: forecastTitle,
      );
    }
    if (mentions([
      'gan',
      'utilidad',
      'margen',
      'gasto',
      'rentab',
      'costo',
      'beneficio',
      'canje',
    ])) {
      final p = profitBetween(periodStart, end);
      return (
        title: 'Utilidad estimada $period · ${money(p.net)}',
        detail:
            'Ventas netas de ${money(p.sales)} menos ${money(p.costs)} de costo, ${money(p.spent)} de gastos, ${money(p.shrinkage)} de mermas y ${money(p.rewardsCost)} de canjes.',
        action: profitTitle,
      );
    }
    if (mentions(['vend', 'venta', 'ingreso', 'ticket', 'facture', 'cobre'])) {
      var net = 0, count = 0;
      for (final s in sales) {
        net += (s['total'] as int) - credited(s);
        count++;
      }
      return (
        title: 'Ventas netas $period · ${money(net)}',
        detail:
            '$count tickets · Promedio ${money(count == 0 ? 0 : (net / count).round())}. Se descontaron devoluciones.',
        action: profitTitle,
      );
    }
    return (
      title: 'Consulta los datos de esta sucursal',
      detail: 'Puedo calcular ventas, utilidad, tendencias y compras sugeridas. También reviso existencias, caducidades y pedidos pendientes.',
      action: null,
    );
  }
}
