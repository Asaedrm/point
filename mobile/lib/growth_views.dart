part of 'business_views.dart';

Future<void> _shareStore(BuildContext context, String link) =>
    showSheetForm<void>(
      context,
      title: 'Enlace de compra',
      builder: (ctx, _) => [
        Text(
          'Escanea para elegir productos y pedir en esta sucursal. El pago se hace al recoger.',
          style: context.note,
        ),
        _gap,
        Center(
          child: QrImageView(
            data: link,
            size: 218,
            backgroundColor: Colors.white,
            semanticsLabel: 'QR de tienda en línea',
          ),
        ),
        _gap,
        SelectableText(link, style: context.note),
        _gap,
        FilledButton.icon(
          icon: const Icon(Icons.copy),
          label: const Text('Copiar enlace'),
          onPressed: () async {
            await Clipboard.setData(ClipboardData(text: link));
            if (ctx.mounted) Navigator.pop(ctx);
            if (context.mounted) _notify(context, 'Enlace copiado');
          },
        ),
      ],
    );

class _StoreSettings extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const _StoreSettings(this.db, this.save);
  @override
  State<_StoreSettings> createState() => _StoreSettingsState();
}

class _StoreSettingsState extends State<_StoreSettings> {
  Store get db => widget.db;
  late bool open = db.storefront['open'];
  late final hidden = Set<int>.from(db.storefront['hidden']);
  late final name = TextEditingController(text: db.storefront['name']);
  late final pickup = TextEditingController(text: db.storefront['pickup']);
  String query = '';
  bool dirty = false, busy = false;
  @override
  void dispose() {
    name.dispose();
    pickup.dispose();
    super.dispose();
  }

  Future<void> commit({bool share = false}) async {
    if (busy) return;
    FocusScope.of(context).unfocus();
    try {
      if (dirty) {
        db.configureStore(name.text, pickup.text, open, hidden);
        setState(() => dirty = false);
        widget.save();
      }
      if (share || db.storefront['url'] != null) {
        setState(() => busy = true);
        final link = await db.publishStore();
        if (!mounted) return;
        widget.save();
        if (share) {
          await _shareStore(context, link);
          return;
        }
      }
      if (mounted) _notify(context, 'Catálogo actualizado');
    } on StateError catch (e) {
      if (mounted) _notify(context, e.message);
    } catch (_) {
      if (mounted) {
        _notify(
          context,
          'Cambios guardados en el dispositivo. Revisa la conexión con Cobrario Wallet para publicar.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> preview() async {
    final order = await Navigator.push<RecordMap>(
      context,
      MaterialPageRoute(builder: (_) => _BuyerCart(db, shopChannel)),
    );
    if (!mounted || order == null) return;
    widget.save();
    await showSheetForm<void>(
      context,
      title: 'Pedido recibido',
      builder: (ctx, _) => [
        _item('Folio', pickupCode(order)),
        _item('Pagar al recoger', money(order['total']), strong: true),
        Text(db.storefront['pickup'], style: context.note),
        _gap,
        FilledButton(
          onPressed: () {
            Navigator.pop(ctx);
            Navigator.push(
              context,
              MaterialPageRoute<void>(
                builder: (_) => _PickupPage(db, widget.save),
              ),
            );
          },
          child: const Text('Ver pedidos'),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Listo'),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final catalog = db.products
        .where(
          (p) =>
              normalizeSearch("${p['name']} ${p['category']} ${p['code']}")
                  .contains(query),
        )
        .toList();
    final count = db.products
        .where((p) => db.available(p) > 0 && !hidden.contains(p['id']))
        .length;
    return Scaffold(
      appBar: AppBar(title: const Text(shopChannel)),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: ListView.builder(
                padding: const EdgeInsets.all(16),
                keyboardDismissBehavior:
                    ScrollViewKeyboardDismissBehavior.onDrag,
                itemCount: catalog.length + 1,
                itemBuilder: (_, i) {
                  if (i == 0) {
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        _panel([
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: Text(
                              open ? 'Tienda abierta' : 'Tienda en pausa',
                              style: bold(17),
                            ),
                            subtitle: Text(
                              '$count productos disponibles',
                              style: context.note,
                            ),
                            value: open,
                            onChanged: busy
                                ? null
                                : (v) => setState(() {
                                    open = v;
                                    dirty = true;
                                  }),
                          ),
                          if (db.storefront['pending'] == true)
                            Text(
                              'Cambios pendientes de publicar',
                              style: bold(14, context.warning),
                            ),
                          if (busy) const LinearProgressIndicator(),
                          const SizedBox(height: 8),
                          FilledButton.icon(
                            onPressed: busy || dirty || !open || count == 0
                                ? null
                                : preview,
                            label: const Text('Vista del comprador'),
                            icon: const Icon(Icons.storefront_outlined),
                          ),
                          OutlinedButton.icon(
                            onPressed: busy || !open || count == 0
                                ? null
                                : () => commit(share: true),
                            label: Text(
                              dirty
                                  ? 'Guardar y compartir'
                                  : 'Compartir tienda',
                            ),
                            icon: const Icon(Icons.qr_code),
                          ),
                          if (dirty)
                            Text(
                              'Guarda los cambios para probar la tienda.',
                              style: context.note,
                            )
                          else
                            Text(
                              db.pos == null
                                  ? 'La vista simula un pedido local. El enlace usa el conector de Cobrario Wallet.'
                                  : 'Los pedidos registrados en esta vista se envían a la sucursal.',
                              style: context.note,
                            ),
                        ]),
                        _gap,
                        TextField(
                          controller: name,
                          maxLength: db.pos == null ? 60 : 80,
                          enabled: !busy && db.pos == null,
                          decoration: const InputDecoration(
                            labelText: 'Nombre público',
                          ),
                          onChanged: (_) => setState(() => dirty = true),
                        ),
                        TextField(
                          controller: pickup,
                          minLines: 2,
                          maxLines: 4,
                          maxLength: 200,
                          enabled: !busy,
                          decoration: const InputDecoration(
                            labelText: 'Indicaciones de recogida',
                          ),
                          onChanged: (_) => setState(() => dirty = true),
                        ),
                        Text('Productos visibles', style: bold(18)),
                        Text(
                          'Los productos agotados se ocultan automáticamente.',
                          style: context.note,
                        ),
                        _gap,
                        TextField(
                          decoration: const InputDecoration(
                            hintText: 'Buscar productos',
                            prefixIcon: Icon(Icons.search),
                          ),
                          onChanged: (v) =>
                              setState(() => query = normalizeSearch(v)),
                        ),
                        if (catalog.isEmpty)
                          Text('Sin coincidencias', style: context.note),
                      ],
                    );
                  }
                  final p = catalog[i - 1];
                  return CheckboxListTile(
                    contentPadding: EdgeInsets.zero,
                    secondary: thumbnail(p),
                    title: Text(p['name']),
                    subtitle: Text(
                      "${money(db.quote(p, 1)['price'])} · ${db.available(p)} uds.",
                    ),
                    value: !hidden.contains(p['id']),
                    onChanged: busy
                        ? null
                        : (v) => setState(() {
                            if (v == true) {
                              hidden.remove(p['id']);
                            } else {
                              hidden.add(p['id']);
                            }
                            dirty = true;
                          }),
                  );
                },
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
              child: FilledButton(
                onPressed: busy || !dirty && db.storefront['url'] == null
                    ? null
                    : commit,
                child: Text(
                  db.storefront['url'] != null
                      ? 'Actualizar publicación'
                      : 'Guardar catálogo',
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _BuyerCart extends StatefulWidget {
  final Store db;
  final String channel;
  const _BuyerCart(this.db, this.channel);
  @override
  State<_BuyerCart> createState() => _BuyerCartState();
}

class _BuyerCartState extends State<_BuyerCart> {
  Store get db => widget.db;
  bool get message => widget.channel == messageChannel;
  final counts = <int, int>{};
  String query = '', example = '';
  bool submitted = false;
  @override
  void initState() {
    super.initState();
    if (message) {
      final items = db.catalogForOrder(messageChannel).take(2);
      for (final p in items) {
        counts[p['id']] = counts.isEmpty && db.available(p) > 1 ? 2 : 1;
      }
      example = items
          .map((p) => "${counts[p['id']]} × ${p['name']}")
          .join('\n');
    }
  }

  List<RecordMap> get lines => [
    for (final entry in counts.entries)
      db.quote(db.find(entry.key), entry.value),
  ];

  Future<void> review() async {
    final items = lines;
    final confirm = await showSheetForm<bool>(
      context,
      title: 'Revisar pedido',
      builder: (ctx, _) => [
        for (final l in items)
          _item("${l['qty']} × ${l['name']}", money(l['total'])),
        const Divider(height: 28),
        _item('Pago en efectivo', money(total(items)), strong: true),
        Text(db.storefront['pickup'], style: context.note),
        _gap,
        Text(
          'Pedido de prueba. El inventario se descuenta al recoger.',
          style: context.note,
        ),
        _gap,
        FilledButton(
          onPressed: () => Navigator.pop(ctx, true),
          child: Text(message ? 'Registrar pedido' : 'Simular compra'),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Seguir eligiendo'),
        ),
      ],
    );
    if (!mounted || confirm != true || submitted) return;
    try {
      if (items.indexed.any(
        (pair) => pair.$2['price'] != lines[pair.$1]['price'],
      )) {
        throw StateError(
          'Cambió un precio. Revisa el total antes de continuar.',
        );
      }
      final order = db.placePickup(widget.channel, counts);
      submitted = true;
      Navigator.pop(context, order);
    } on StateError catch (e) {
      setState(() {});
      _notify(context, e.message);
    }
  }

  Widget controls(RecordMap p) {
    final id = p['id'];
    final qty = counts[id] ?? 0;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (qty > 0) ...[
          IconButton(
            tooltip: 'Quitar unidad',
            icon: const Icon(Icons.remove_circle_outline),
            onPressed: () => setState(() {
              if (qty == 1) {
                counts.remove(id);
              } else {
                counts[id] = qty - 1;
              }
            }),
          ),
          Text('$qty', style: bold(16)),
        ],
        IconButton(
          tooltip: 'Agregar ${p['name']}',
          icon: const Icon(Icons.add_circle_outline),
          color: context.accent,
          onPressed: qty >= db.available(p)
              ? null
              : () => setState(() => counts[id] = qty + 1),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final products = db
        .catalogForOrder(widget.channel)
        .where(
          (p) =>
              normalizeSearch("${p['name']} ${p['category']}").contains(query),
        )
        .toList();
    final units = counts.values.fold<int>(0, (sum, n) => sum + n);
    return Scaffold(
      appBar: AppBar(
        title: Text(message ? 'Mensaje de WhatsApp' : db.storefront['name']),
      ),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: ListView.builder(
                keyboardDismissBehavior:
                    ScrollViewKeyboardDismissBehavior.onDrag,
                padding: const EdgeInsets.all(16),
                itemCount: products.length + 1,
                itemBuilder: (_, i) {
                  if (i == 0) {
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (message && example.isNotEmpty)
                          _panel([
                            Text(
                              'Mensaje de prueba',
                              style: bold(14, context.muted),
                            ),
                            const SizedBox(height: 6),
                            Text(
                              'Hola, ¿me preparan este pedido?\n$example',
                              style: bold(16),
                            ),
                            const SizedBox(height: 6),
                            Text(
                              'Ajusta las cantidades antes de registrarlo.',
                              style: context.note,
                            ),
                          ])
                        else ...[
                          Text('Recoge y paga en tienda', style: bold(21)),
                          Text(db.storefront['pickup'], style: context.note),
                        ],
                        _gap,
                        TextField(
                          decoration: const InputDecoration(
                            hintText: 'Buscar productos',
                            prefixIcon: Icon(Icons.search),
                          ),
                          onChanged: (s) =>
                              setState(() => query = normalizeSearch(s)),
                        ),
                        if (products.isEmpty)
                          Text(
                            'Sin productos disponibles.',
                            style: context.note,
                          ),
                      ],
                    );
                  }
                  final p = products[i - 1], qty = counts[p['id']] ?? 0;
                  final l = db.quote(p, qty == 0 ? 1 : qty);
                  final offer = db.activePromotions
                      .where((o) => o['product'] == p['id'])
                      .firstOrNull;
                  return Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Row(
                      children: [
                        thumbnail(p),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(p['name'], style: bold(15)),
                              Text(
                                money(l['price']),
                                style: bold(
                                  16,
                                  l['percent'] != null
                                      ? context.accent
                                      : context.ink,
                                ),
                              ),
                              if (offer != null)
                                Text(
                                  l['percent'] != null
                                      ? "−${l['percent']} % aplicado"
                                      : "−${offer['percent']} % desde ${offer['min']} uds.",
                                  style: bold(13, context.accent),
                                ),
                            ],
                          ),
                        ),
                        controls(p),
                      ],
                    ),
                  );
                },
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
              child: FilledButton(
                onPressed: counts.isEmpty ? null : review,
                child: Text(
                  counts.isEmpty
                      ? 'Elige productos'
                      : 'Ver pedido ($units) · ${money(total(lines))}',
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PickupPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const _PickupPage(this.db, this.save);
  @override
  State<_PickupPage> createState() => _PickupState();
}

class _PickupState extends State<_PickupPage> {
  Store get db => widget.db;
  final search = TextEditingController();
  bool archived = false, busy = false;
  @override
  void dispose() {
    search.dispose();
    super.dispose();
  }

  Future<void> message() async {
    final order = await Navigator.push<RecordMap>(
      context,
      MaterialPageRoute(builder: (_) => _BuyerCart(db, messageChannel)),
    );
    if (!mounted || order == null) return;
    widget.save();
    setState(() {
      archived = false;
      search.clear();
    });
    _notify(context, 'Pedido ${pickupCode(order)} registrado');
  }

  Future<void> sync() async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final count = await db.receiveOrders();
      if (!mounted) return;
      widget.save();
      for (final order
          in db.pickups.where((o) => o['pending'] == true).toList()) {
        await db.sendPickupState(order);
        if (!mounted) return;
        widget.save();
      }
      if (count > 0) {
        archived = false;
        search.clear();
      }
      _notify(
        context,
        count == 0
            ? 'Pedidos al día'
            : count == 1
            ? '1 pedido recibido'
            : '$count pedidos recibidos',
      );
    } catch (_) {
      if (mounted) {
        _notify(
          context,
          'No se pudo sincronizar. Revisa la conexión y vuelve a intentarlo.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> inspect(RecordMap order) async {
    final active = activePickup(order);
    final stage = pickupStates.indexOf(order['status']);
    final next = active ? pickupStates[stage + 1] : null;
    final lines = rows(order['lines']);
    String? error;
    List<RecordMap>? updated;
    if (active) {
      try {
        final quote = db.refreshQuote(order);
        if (quote.indexed.any((e) => e.$2['price'] != lines[e.$1]['price'])) {
          updated = quote;
        }
      } on StateError catch (e) {
        error = e.message;
      }
    }
    final action = await showSheetForm<String>(
      context,
      title: 'Pedido ${pickupCode(order)}',
      builder: (ctx, _) => [
        Text("${order['channel']} · ${order['status']}", style: context.note),
        _gap,
        for (final l in lines)
          _item("${l['qty']} × ${l['name']}", money(l['total'])),
        const Divider(height: 24),
        _item(
          active ? 'Por cobrar' : 'Total',
          money(order['total']),
          strong: updated == null,
        ),
        if (order['pending'] == true)
          Text(
            'Estado pendiente de enviar. Reintenta con Traer pedidos.',
            style: context.note,
          ),
        _gap,
        if (active) ...[
          if (error != null)
            Text(error, style: bold(15, context.warning))
          else if (updated != null) ...[
            Text(
              'Los precios cambiaron. Confirma el nuevo total con quien hizo el pedido.',
              style: bold(15, context.warning),
            ),
            _item('Nuevo total', money(total(updated)), strong: true),
            _gap,
            FilledButton(
              onPressed: () => Navigator.pop(ctx, 'price'),
              child: const Text('Actualizar precios'),
            ),
          ] else if (next == pickupStates.last) ...[
            Text(
              db.open
                  ? 'Recibe el importe exacto en efectivo antes de entregar.'
                  : 'Abre la caja para cobrar el pedido.',
              style: context.note,
            ),
            _gap,
            FilledButton(
              onPressed: db.open ? () => Navigator.pop(ctx, next) : null,
              child: const Text('Cobrar y entregar'),
            ),
          ] else
            FilledButton(
              onPressed: () => Navigator.pop(ctx, next),
              child: Text(stage == 0 ? 'Preparar pedido' : 'Marcar como listo'),
            ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, cancelled),
            style: TextButton.styleFrom(foregroundColor: context.scheme.error),
            child: const Text('Cancelar pedido'),
          ),
        ] else if (order['ticket'] != null)
          FilledButton(
            onPressed: () => Navigator.pop(ctx, 'ticket'),
            child: Text("Ver ticket #${order['ticket']}"),
          ),
      ],
    );
    if (!mounted || action == null || busy) return;
    if (action == 'ticket') {
      final sale = db.history.firstWhere((s) => s['id'] == order['ticket']);
      await showTicket(context, db, sale);
      return;
    }
    if (action == cancelled) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('¿Cancelar ${pickupCode(order)}?'),
          content: const Text(
            'El pedido se cerrará sin cobrar ni modificar el inventario.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Volver'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Sí, cancelar'),
            ),
          ],
        ),
      );
      if (!mounted || confirmed != true) return;
    }
    setState(() => busy = true);
    try {
      if (action == 'price') {
        db.updatePickup(order);
        widget.save();
        _notify(context, 'Precios actualizados · ${money(order['total'])}');
        return;
      }
      final sale = db.changePickup(order, action);
      widget.save();
      if (sale != null) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text("Pedido entregado · Ticket #${sale['id']}"),
            action: SnackBarAction(
              label: 'Ver ticket',
              onPressed: () {
                if (mounted) showTicket(context, db, sale);
              },
            ),
          ),
        );
      } else {
        _notify(context, '${pickupCode(order)} · $action');
      }
      if (order['pending'] == true) {
        await db.sendPickupState(order);
        if (mounted) widget.save();
      }
    } on StateError catch (e) {
      if (mounted) _notify(context, e.message);
    } catch (_) {
      if (mounted) {
        _notify(
          context,
          'Pedido guardado. Toca Traer pedidos para reenviar el estado.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final query = normalizeSearch(search.text);
    final orders = db.pickups
        .where(
          (o) =>
              activePickup(o) != archived &&
              normalizeSearch("${pickupCode(o)} ${o['channel']} ${o['status']}")
                  .contains(query),
        )
        .toList();
    final pending = db.pickups.where((o) => o['pending'] == true).length;
    return Scaffold(
      appBar: AppBar(title: const Text(pickupTitle)),
      body: SafeArea(
        child: ListView.builder(
          padding: const EdgeInsets.all(16),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          itemCount: orders.length + 1,
          itemBuilder: (_, i) {
            if (i == 0) {
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (!posUrl.startsWith('https://')) ...[
                    FilledButton.icon(
                      onPressed: busy ? null : message,
                      icon: const Icon(Icons.chat_bubble_outline),
                      label: const Text('Simular mensaje'),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'Prueba un pedido de WhatsApp sin enviar mensajes ni guardar teléfonos.',
                      style: context.note,
                    ),
                  ],
                  OutlinedButton.icon(
                    onPressed: busy ? null : sync,
                    icon: const Icon(Icons.sync),
                    label: Text(busy ? 'Actualizando…' : 'Traer pedidos'),
                  ),
                  if (pending > 0)
                    Text(
                      'Estados sin enviar · $pending',
                      style: bold(14, context.warning),
                    ),
                  _gap,
                  SegmentedButton<bool>(
                    showSelectedIcon: false,
                    segments: const [
                      ButtonSegment(value: false, label: Text('Abiertos')),
                      ButtonSegment(value: true, label: Text('Cerrados')),
                    ],
                    selected: {archived},
                    onSelectionChanged: (v) =>
                        setState(() => archived = v.first),
                  ),
                  _gap,
                  if (db.pickups.isNotEmpty)
                    TextField(
                      controller: search,
                      onChanged: (_) => setState(() {}),
                      decoration: InputDecoration(
                        hintText: 'Folio, canal o estado',
                        prefixIcon: const Icon(Icons.search),
                        suffixIcon: query.isEmpty
                            ? null
                            : IconButton(
                                tooltip: 'Limpiar búsqueda',
                                icon: const Icon(Icons.close),
                                onPressed: () => setState(search.clear),
                              ),
                      ),
                    ),
                  _gap,
                  if (orders.isEmpty)
                    _panel([
                      Text(
                        query.isNotEmpty
                            ? 'Sin coincidencias'
                            : archived
                            ? 'Sin pedidos cerrados'
                            : 'Sin pedidos abiertos',
                        style: bold(17),
                      ),
                      if (!archived && query.isEmpty)
                        Text(
                          'Los pedidos de la tienda en línea llegan al tocar Traer pedidos. Se cobran en efectivo al recoger.',
                          style: context.note,
                        ),
                    ]),
                ],
              );
            }
            final order = orders[i - 1];
            final lines = rows(order['lines']);
            return Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Material(
                color: context.surface,
                borderRadius: BorderRadius.circular(16),
                clipBehavior: Clip.antiAlias,
                child: InkWell(
                  onTap: busy ? null : () => inspect(order),
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Wrap(
                          alignment: WrapAlignment.spaceBetween,
                          spacing: 8,
                          children: [
                            Text(pickupCode(order), style: bold(17)),
                            Text(
                              order['status'],
                              style: bold(
                                15,
                                activePickup(order)
                                    ? context.accent
                                    : context.muted,
                              ),
                            ),
                          ],
                        ),
                        _item(order['channel'], money(order['total'])),
                        Text(date(order['at']), style: context.note),
                        const Divider(height: 22),
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                lines
                                    .map((l) => "${l['qty']} × ${l['name']}")
                                    .join(' · '),
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                            const Icon(Icons.chevron_right),
                          ],
                        ),
                        if (order['ticket'] != null)
                          Text(
                            "Ticket #${order['ticket']}",
                            style: context.note,
                          ),
                        if (order['pending'] == true)
                          Text(
                            'Pendiente de sincronizar',
                            style: bold(13, context.warning),
                          ),
                      ],
                    ),
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
