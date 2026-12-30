import 'package:material_ui/material_ui.dart';

import 'catalog_csv.dart' show counterMoney;
import 'counter_common.dart';
import 'point_sheet.dart';
import 'store.dart';
import 'team.dart';
import 'theme.dart';

class ChannelsPage extends StatefulWidget {
  final Store db;
  const ChannelsPage(this.db, {super.key});
  @override
  State<ChannelsPage> createState() => _ChannelsPageState();
}

class _ChannelsPageState extends State<ChannelsPage> {
  Store get db => widget.db;
  late final pos = db.pos!;
  String mode = 'local';
  String? connector, error;
  bool busy = false, stock = false;
  RecordMap? report, detail;
  bool get remote => mode == 'test' || mode == 'ml';
  String title(String channel) => switch (channel) {
    'demo' => 'Simular Mercado Libre',
    'test' => 'Mercado Libre de prueba',
    'ml' => 'Mercado Libre',
    _ => 'Entrega local',
  };
  @override
  void initState() {
    super.initState();
    run(() async {
      await read();
      try {
        final response = await pos.api.request('channels-ml', {
          'action': 'status',
        });
        if (['test', 'ml'].contains(response['mode'])) {
          connector = response['mode'];
        }
      } catch (_) {
        /* Local delivery remains available. */
      }
    });
  }

  Future<void> run(Future<void> Function() task) async {
    if (!mounted || busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      pos.requireActive();
      if (!db.isOwner || db.pos != pos) {
        throw StateError('Revisa el acceso del propietario.');
      }
      await task();
    } catch (e) {
      error = e is PosFailure && e.status == 409
          ? 'Revisa la referencia, el SKU, el estado y las existencias antes de repetir.'
          : counterError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> read({bool more = false}) async {
    final previous = rows(report?['orders'] ?? []);
    final result = await pos.api.request('channels-list', {
      if (more) 'before': previous.last['id'],
    });
    if (more) result['orders'] = [...previous, ...rows(result['orders'])];
    report = result;
    detail = null;
  }

  Future<void> inspect(int id) async {
    final result = await pos.api.request('channels-list', {'id': id});
    if (result['order']?['id'] != id || result['order']?['mode'] != mode) {
      throw StateError('Verifica el pedido seleccionado.');
    }
    detail = result;
  }

  Future<void> save(RecordMap input, String question) async {
    if (!mounted ||
        busy ||
        !await confirmCounter(
          context,
          'Revisar movimiento',
          question,
          'Confirmar',
        )) {
      return;
    }
    await run(() async {
      if (pos.pending > 0 ||
          pos.counterLocked ||
          db.cart.isNotEmpty ||
          db.wallet != null ||
          pos.refreshing ||
          pos.syncing) {
        throw StateError(
          'Termina los tickets pendientes y sincroniza antes de continuar.',
        );
      }
      final key = newOrderId();
      final body = {...input, 'mode': mode, 'requestId': key};
      RecordMap result;
      try {
        result = await pos.api.request(
          remote ? 'channels-ml' : 'channels',
          body,
        );
      } catch (e) {
        if (e is PosFailure &&
            [400, 401, 403, 404, 409, 422].contains(e.status)) {
          rethrow;
        }
        final seen = await pos.api.request('channels-list', {'attempt': key});
        if (seen['found'] != true) rethrow;
        result = seen['result'];
      }
      if (result['id'] is! int) {
        throw StateError('Actualiza para verificar el resultado.');
      }
      await read();
      if (result['order'] != null) {
        stock = false;
        await inspect(result['id']);
      }
      await pos.refresh();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              result['order'] != null
                  ? 'Pedido actualizado.'
                  : "Se apartaron ${result['reserved']} piezas.",
            ),
          ),
        );
      }
    });
  }

  Future<void> editor(
    String action, {
    RecordMap? listing,
    RecordMap? order,
  }) async {
    final local = mode == 'local';
    final create = action == 'create';
    final isReturn = action == 'return';
    final eligible = db.products
        .where(
          (p) => !measured(p) && depositFor(p) == 0 && (p['cost'] ?? 0) > 0,
        )
        .toList();
    RecordMap? choice;
    String sku = listing?['sku'] ?? '',
        item = listing?['item'] ?? '',
        reference = '',
        claim = '',
        window = '',
        destination = '',
        day = report!['today'];
    int? qty = isReturn
        ? order!['qty'] - order['returned']
        : remote && !create
        ? 0
        : action == 'sync'
        ? listing!['qty']
        : 1;
    int? restock = 0, fee = 0, shipping = 0, price = listing?['price'];
    bool received = false, release = false;
    final result = await showSheetForm<RecordMap>(
      context,
      title: switch (action) {
        'return' => 'Registrar devolución',
        'link' => 'Vincular SKU',
        'sync' => 'Conciliar existencias',
        _ =>
          local
              ? 'Nueva entrega local'
              : remote
              ? 'Importar orden'
              : 'Simular pedido',
      },
      builder: (ctx, refresh) {
        Widget field(
          String name,
          String initial,
          void Function(String) update, {
          int limit = 64,
          bool digits = false,
        }) => Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: TextFormField(
            key: ValueKey(name),
            initialValue: initial,
            keyboardType: digits
                ? const TextInputType.numberWithOptions(decimal: true)
                : TextInputType.text,
            maxLength: limit,
            decoration: InputDecoration(labelText: name, counterText: ''),
            onChanged: (value) => refresh(() => update(value.trim())),
          ),
        );
        final product = choice ?? listing;
        final quantity = qty ?? -1;
        final valid = isReturn
            ? received &&
                  quantity > 0 &&
                  quantity <= order!['qty'] - order['returned'] &&
                  (restock ?? -1) >= 0 &&
                  restock! <= quantity &&
                  fee != null &&
                  fee! <= order['fee'] - order['recoveredFee'] &&
                  shipping != null &&
                  (!remote || RegExp(r'^[1-9]\d{0,18}$').hasMatch(claim))
            : product != null &&
                  (quantity >= 0 && quantity <= 999999) &&
                  (create
                      ? (remote
                            ? RegExp(r'^[1-9]\d{0,18}$').hasMatch(reference)
                            : quantity > 0 &&
                                  RegExp(r'^[a-zA-Z0-9_.-]{1,64}$')
                                      .hasMatch(reference) &&
                                  fee != null &&
                                  shipping != null &&
                                  (local
                                      ? day.length == 10 &&
                                            window.isNotEmpty &&
                                            destination.isNotEmpty
                                      : (price ?? 0) > 0))
                      : RegExp(r'^MLM\d{4,21}$').hasMatch(item) &&
                            sku.isNotEmpty);
        final unitPrice = local ? (choice?['price']) : price;
        return [
          if (listing != null || isReturn) ...[
            Text((listing ?? order!)['name'], style: bold(18)),
            if (listing != null) Text("${listing['item']} · ${listing['sku']}"),
            counterGap,
          ] else ...[
            const Text(
              'Elige un producto por pieza, con costo registrado y sin envases. Se requiere inventario sin lote.',
            ),
            counterGap,
            DropdownButtonFormField<int>(
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Producto'),
              items: [
                for (final p in eligible)
                  DropdownMenuItem<int>(
                    value: p['id'],
                    child: Text(
                      "${p['name']} · ${money(p['price'])}",
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (id) => refresh(
                () => choice = eligible.firstWhere((p) => p['id'] == id),
              ),
            ),
            counterGap,
          ],
          if (action == 'link') ...[
            field(
              'Publicación MLM',
              '',
              (v) => item = v.toUpperCase(),
              limit: 24,
            ),
            field('SKU de vendedor', '', (v) => sku = v, limit: 100),
          ],
          if (create) ...[
            field(
              remote ? 'Número de orden' : 'Referencia única',
              '',
              (v) => reference = v,
            ),
            if (local) ...[
              field('Fecha (AAAA-MM-DD)', day, (v) => day = v, limit: 10),
              field('Horario de entrega', '', (v) => window = v, limit: 50),
              field(
                'Dirección o punto de entrega',
                '',
                (v) => destination = v,
                limit: 160,
              ),
            ],
            if (remote)
              const Text(
                'Orden pagada con una unidad, sin variantes ni paquetes, posterior al vínculo.',
              ),
          ],
          if (remote && !create && !isReturn && !release) ...[
            const Text(
              'Aparta primero la cantidad total que vas a publicar. Usa cero para cubrir solo el stock observado.',
            ),
            counterGap,
            field(
              'Stock previsto para la publicación',
              '0',
              (v) => qty = int.tryParse(v),
              digits: true,
            ),
          ],
          if (!remote && !isReturn ||
              isReturn && !remote && order!['state'] != 'En ruta')
            field(
              isReturn
                  ? 'Piezas devueltas'
                  : create
                  ? 'Piezas'
                  : 'Piezas para la publicación',
              qty.toString(),
              (v) => qty = int.tryParse(v),
              digits: true,
            ),
          if (isReturn) ...[
            if (remote)
              field('Número de reclamo', '', (v) => claim = v, digits: true),
            field(
              'Piezas en buen estado para reponer',
              '0',
              (v) => restock = int.tryParse(v),
              digits: true,
            ),
          ],
          if (create && mode == 'demo')
            field(
              'Precio por pieza',
              ((price ?? 0) / 100).toStringAsFixed(2),
              (v) => price = counterMoney(v),
              digits: true,
            ),
          if (create && !remote || isReturn) ...[
            field(
              isReturn ? 'Costo del regreso' : 'Costo de envío',
              '0',
              (v) => shipping = counterMoney(v),
              digits: true,
            ),
            field(
              isReturn ? 'Comisión recuperada' : 'Comisión total',
              '0',
              (v) => fee = counterMoney(v),
              digits: true,
            ),
          ],
          if (isReturn)
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text(
                'Recibí el producto y confirmé el reembolso externo.',
              ),
              value: received,
              onChanged: (v) => refresh(() => received = v == true),
            ),
          if (remote && action == 'sync')
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text(
                'Revisé las órdenes. Liberar el sobrante solo si está pausada en cero.',
              ),
              value: release,
              onChanged: (v) => refresh(() => release = v == true),
            ),
          if (create &&
              !remote &&
              product != null &&
              unitPrice != null &&
              fee != null &&
              shipping != null &&
              quantity > 0)
            counterMetric(
              'Margen estimado',
              (unitPrice - product['cost']) * quantity - fee! - shipping!,
            ),
          counterGap,
          FilledButton(
            onPressed: !valid
                ? null
                : () {
                    Navigator.pop(ctx, <String, dynamic>{
                      'action': action,
                      if (isReturn) ...{
                        'id': order!['id'],
                        'version': order['version'],
                        'reference': order['reference'],
                        'sku': order['sku'],
                        'item': order['item'],
                        'claim': claim,
                        'count': qty,
                        'restock': restock,
                        'received': received,
                        'settled': received,
                        'extra': shipping,
                        'feeRefund': fee,
                      } else ...{
                        'product': listing?['product'] ?? choice!['id'],
                        'item': item,
                        'sku': sku,
                        'qty': qty,
                        if (listing != null) ...{
                          if (create)
                            'listing': listing['id']
                          else
                            'id': listing['id'],
                          'version': listing['version'],
                        },
                        if (action == 'sync') 'release': release,
                        if (create) ...{
                          'reference': reference,
                          'price': unitPrice,
                          'cost': product!['cost'],
                          'shipping': shipping,
                          'fee': fee,
                          if (local) ...{
                            'day': day,
                            'window': window,
                            'destination': destination,
                          },
                        },
                      },
                    });
                  },
            child: const Text('Revisar'),
          ),
        ];
      },
    );
    if (result == null || !mounted) return;
    await save(
      result,
      isReturn
          ? 'Reponer $restock piezas y registrar la devolución de $qty. No se envía dinero.'
          : create
          ? 'Reservar mercancía para el pedido $reference. No habrá movimiento en el cajón.'
          : remote
          ? 'Reservar las piezas de la publicación verificada por Mercado Libre.'
          : 'Dejar $qty piezas fuera de Caja para $item.',
    );
  }

  Widget listing(RecordMap l) => counterCard([
    Text(l['name'], style: bold(17)),
    Text("${l['sku']} · ${l['item']}", style: context.note),
    counterGap,
    Text("${l['qty']} apartadas · ${l['observed']} en la publicación"),
    counterGap,
    OutlinedButton(
      onPressed: busy ? null : () => editor('sync', listing: l),
      child: const Text('Conciliar'),
    ),
    if (l['qty'] > 0)
      FilledButton(
        onPressed: busy ? null : () => editor('create', listing: l),
        child: Text(remote ? 'Importar orden' : 'Simular pedido'),
      ),
  ]);

  Widget ticket(RecordMap o) {
    final state = o['state'];
    Future<void> move(String action, String question) => save({
      'action': action,
      'id': o['id'],
      'version': o['version'],
      'reference': o['reference'],
      'item': o['item'],
      'sku': o['sku'],
      'settled': action == 'deliver',
    }, question);
    return counterCard([
      Text("${o['qty']} × ${o['name']}", style: bold(20)),
      Text("${o['reference']} · $state", style: context.note),
      if (o['day'] != null) ...[
        counterGap,
        Text("${o['day']} · ${o['window']}"),
        Text(o['destination']),
      ],
      if (state != 'Cancelado') ...[
        const Divider(height: 26),
        counterMetric('Venta', o['gross']),
        if (o['returned'] > 0) counterMetric('Devuelto', o['net'] - o['gross']),
        counterMetric('Mercancía', -o['cost'] * (o['qty'] - o['restocked'])),
        counterMetric('Comisión neta', o['recoveredFee'] - o['fee']),
        counterMetric('Envío y regreso', -o['shipping'] - o['extra']),
        const Divider(),
        counterMetric(
          state == 'Reservado' || state == 'En ruta'
              ? 'Margen estimado'
              : 'Margen',
          o['margin'],
          alert: o['margin'] < 0,
        ),
      ],
      counterGap,
      if (state == 'Reservado') ...[
        FilledButton(
          onPressed: busy
              ? null
              : () => move(
                  'dispatch',
                  "Confirmar la salida de ${o['qty']} piezas del inventario.",
                ),
          child: const Text('Confirmar salida'),
        ),
        TextButton(
          onPressed: busy
              ? null
              : () => move(
                  'cancel',
                  mode == 'local'
                      ? 'Liberar la reserva.'
                      : 'Mantener las piezas reservadas en la publicación.',
                ),
          child: const Text('Cancelar pedido'),
        ),
      ],
      if (state == 'En ruta')
        FilledButton(
          onPressed: busy
              ? null
              : () => move(
                  'deliver',
                  "Confirmar entrega y cobro externo de ${money(o['gross'])}. No habrá movimiento en el cajón.",
                ),
          child: const Text('Confirmar entrega'),
        ),
      if (['En ruta', 'Entregado'].contains(state))
        OutlinedButton(
          onPressed: busy ? null : () => editor('return', order: o),
          child: const Text('Registrar devolución'),
        ),
      const Divider(height: 26),
      for (final e in rows(detail!['events']))
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Text(
            "${e['count'] == null ? e['state'] : 'Devolución de ${e['count']} piezas'} · ${DateTime.fromMillisecondsSinceEpoch(e['at']).toString().substring(0, 16)}",
            style: context.note,
          ),
        ),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    List<RecordMap> current(String key) =>
        rows(report?[key] ?? []).where((o) => o['mode'] == mode).toList();
    final summary = current('summary').firstOrNull;
    final orders = current('orders');
    return Scaffold(
      appBar: AppBar(
        title: const Text('Canales y entregas'),
        actions: [
          IconButton(
            tooltip: 'Actualizar',
            onPressed: busy ? null : () => run(() => read()),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(14),
          children: [
            if (busy) const LinearProgressIndicator(),
            if (error != null) Text(error!, style: bold(15, context.warning)),
            if (detail != null) ...[
              TextButton(
                onPressed: busy ? null : () => setState(() => detail = null),
                child: const Text('Volver a pedidos'),
              ),
              ticket(detail!['order']),
            ] else if (report != null) ...[
              DropdownButtonFormField<String>(
                initialValue: mode,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Canal'),
                items: [
                  for (final m in [
                    'local',
                    ?connector,
                    if (report!['simulation'] == true) 'demo',
                  ])
                    DropdownMenuItem(
                      value: m,
                      child: Text(title(m), overflow: TextOverflow.ellipsis),
                    ),
                ],
                onChanged: busy
                    ? null
                    : (v) => setState(() {
                        mode = v!;
                        stock = false;
                        error = null;
                      }),
              ),
              counterGap,
              Text(
                mode == 'demo'
                    ? 'Simulación sin conexión a Mercado Libre. Se apartan piezas del inventario de prueba.'
                    : remote
                    ? 'Solo lectura. El registro local no cambia publicaciones ni devuelve dinero.'
                    : 'Los pagos se gestionan fuera de Caja.${connector == null ? ' Mercado Libre está desconectado.' : ''}',
                style: context.note,
              ),
              counterGap,
              if (stock) ...[
                TextButton(
                  onPressed: busy ? null : () => setState(() => stock = false),
                  child: const Text('Ver pedidos'),
                ),
                FilledButton(
                  onPressed: busy ? null : () => editor('link'),
                  child: const Text('Vincular SKU'),
                ),
                counterGap,
                for (final l in current('stock')) listing(l),
              ] else ...[
                FilledButton(
                  onPressed: busy
                      ? null
                      : mode == 'local'
                      ? () => editor('create')
                      : () => setState(() => stock = true),
                  child: Text(
                    mode == 'local'
                        ? 'Nueva entrega'
                        : 'Publicaciones y pedidos',
                  ),
                ),
                counterGap,
                if (summary != null)
                  counterCard([
                    Text(
                      "${summary['open']} por entregar de ${summary['total']} pedidos",
                      style: bold(16),
                    ),
                    counterMetric(
                      'Ventas entregadas netas',
                      summary['revenue'],
                    ),
                    counterMetric(
                      'Margen tras envío',
                      summary['margin'],
                      alert: summary['margin'] < 0,
                    ),
                  ]),
                if (orders.isEmpty)
                  const Text(
                    'No hay pedidos de este canal entre las órdenes cargadas.',
                  ),
                for (final o in orders)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text("${o['qty']} × ${o['name']}"),
                    subtitle: Text(
                      "${o['reference']} · ${o['state']}\n${o['day'] ?? o['sku']} ${o['window'] ?? ''}",
                    ),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: busy ? null : () => run(() => inspect(o['id'])),
                  ),
                if (report!['more'] == true)
                  TextButton(
                    onPressed: busy ? null : () => run(() => read(more: true)),
                    child: const Text('Ver pedidos anteriores'),
                  ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}
