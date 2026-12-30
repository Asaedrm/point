part of 'business_views.dart';

String _walletPickup(RecordMap order) {
  final int at = order['window'];
  final end = DateTime.fromMillisecondsSinceEpoch(at + 1800000);
  final until = "${end.hour.toString().padLeft(2, '0')}:${end.minute.toString().padLeft(2, '0')}";
  return "${order['repeated'] == true ? 'Recompra' : 'Wallet'} · Recoger ${date(at)} – $until";
}

class _PickupVerifier extends StatefulWidget {
  final Store db;
  final PickupCounter counter;
  final VoidCallback onChanged;
  const _PickupVerifier(this.db, this.counter, this.onChanged);

  @override
  State<_PickupVerifier> createState() => _PickupVerifierState();
}

class _PickupVerifierState extends State<_PickupVerifier> {
  final code = TextEditingController();
  final focus = FocusNode();
  bool camera = false;
  String feedback = '', error = '';

  @override
  void dispose() {
    code.dispose();
    focus.dispose();
    super.dispose();
  }

  void read(String raw) {
    if (widget.counter.complete) return;
    feedback = error = '';
    try {
      feedback = widget.counter.scan(widget.db, raw);
    } on StateError catch (e) {
      error = e.message;
    }
    code.clear();
    if (widget.counter.complete) {
      focus.unfocus();
      camera = false;
    } else if (!camera) {
      focus.requestFocus();
    }
    widget.onChanged();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (!widget.counter.complete) ...[
        Text('Escanea cada unidad del pedido', style: bold(16)),
        _gap,
        if (camera) SizedBox(height: 180, child: ScanView(onRead: read)),
        OutlinedButton.icon(
          onPressed: () {
            focus.unfocus();
            setState(() => camera = !camera);
          },
          icon: const Icon(Icons.qr_code_scanner),
          label: Text(camera ? 'Cerrar cámara' : 'Usar cámara'),
        ),
        _gap,
        TextField(
          key: const ValueKey('pickup-code'),
          controller: code,
          focusNode: focus,
          onSubmitted: read,
          autocorrect: false,
          enableSuggestions: false,
          decoration: InputDecoration(
            labelText: 'Código de barras',
            suffixIcon: IconButton(
              onPressed: () => read(code.text),
              tooltip: 'Validar código',
              icon: const Icon(Icons.check),
            ),
          ),
        ),
      ],
      if (feedback.isNotEmpty || error.isNotEmpty)
        Semantics(
          liveRegion: true,
          child: Text(
            error.isNotEmpty ? error : feedback,
            style: bold(
              15,
              error.isNotEmpty ? context.warning : context.accent,
            ),
          ),
        ),
      TextButton(
        onPressed: () {
          widget.counter.clear();
          feedback = error = '';
          code.clear();
          widget.onChanged();
        },
        child: const Text('Reiniciar conteo'),
      ),
    ],
  );
}

Future<void> _shareStore(
  BuildContext context,
  String link,
  String? reserved,
) => showSheetForm<void>(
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
    if (reserved != null)
      Text(
        'Reservamos $reserved. Mientras se activa, comparte el enlace de arriba.',
        style: context.note,
      ),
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
    OutlinedButton.icon(
      icon: const Icon(Icons.share_outlined),
      label: const Text('Compartir enlace y guardar QR en PDF'),
      onPressed: () async {
        try {
          final pdf = await shopQrPdf(link);
          if (!ctx.mounted) return;
          final box = ctx.findRenderObject() as RenderBox?;
          await Printing.sharePdf(
            bytes: pdf,
            filename: 'tienda-cobrario.pdf',
            subject: 'Haz tu pedido',
            body: 'Elige tus productos y recoge en tienda. $link',
            bounds: box == null
                ? null
                : box.localToGlobal(Offset.zero) & box.size,
          );
        } catch (_) {
          if (ctx.mounted) {
            _notify(ctx, 'No se pudo compartir el QR. Inténtalo de nuevo.');
          }
        }
      },
    ),
  ],
);

class StoreSettings extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const StoreSettings(this.db, this.save, {super.key});
  @override
  State<StoreSettings> createState() => _StoreSettingsState();
}

class _StoreSettingsState extends State<StoreSettings> {
  Store get db => widget.db;
  late bool open = db.storefront['open'];
  late final hidden = db.excludedProducts;
  late final name = TextEditingController(text: db.storefront['name']);
  late final pickup = TextEditingController(text: db.storefront['pickup']);
  String query = '';
  bool dirty = false, busy = false;
  RecordMap? access;
  String? problem;
  int _generation = 0;
  @override
  void initState() {
    super.initState();
    if (db.pos != null) reload();
  }

  Future<void> reload() async {
    final step = ++_generation;
    setState(() {
      problem = null;
      access = null;
    });
    try {
      final result = await db.pos!.api.request('shop');
      if (!mounted || step != _generation) return;
      setState(() => access = result);
    } catch (e) {
      if (mounted && step == _generation) {
        setState(
          () => problem = e is PosFailure
              ? e.toString()
              : 'No se pudo verificar Plus.',
        );
      }
    }
  }

  Future<void> upgrade() async {
    await Navigator.push<void>(
      context,
      MaterialPageRoute(builder: (_) => SubscriptionPage(db)),
    );
    if (mounted) await reload();
  }

  Future<void> customize() async {
    if (db.pos == null ||
        !db.isOwner ||
        access == null ||
        !canPublishShop(access!)) {
      return;
    }
    final result = await Navigator.push<RecordMap>(
      context,
      MaterialPageRoute(
        builder: (_) => ShopEditor(db.pos!.api, access!, name.text, sample),
      ),
    );
    if (!mounted) return;
    if (result == null) {
      await reload();
    } else {
      setState(() => access = result);
      _notify(context, 'Personalización guardada');
    }
  }

  List<RecordMap> get sample => db.products
      .where(
        (p) =>
            canPublishProduct(p) &&
            db.available(p) > 0 &&
            !hidden.contains(p['id']),
      )
      .take(3)
      .map(
        (p) => <String, dynamic>{
          'name': p['name'],
          'price': db.quote(p, 1)['price'],
        },
      )
      .toList();

  @override
  void dispose() {
    name.dispose();
    pickup.dispose();
    super.dispose();
  }

  Future<void> commit({bool share = false}) async {
    if (busy) return;
    FocusScope.of(context).unfocus();
    setState(() => busy = true);
    try {
      if (db.pos != null) {
        final state = await db.pos!.api.request('shop');
        if (!mounted) return;
        setState(() => access = state);
        if (!canPublishShop(state)) return;
      }
      if (dirty) {
        db.configureStore(name.text, pickup.text, open, hidden);
        setState(() => dirty = false);
        widget.save();
      }
      if (share || db.storefront['url'] != null) {
        final link = await db.publishStore();
        if (!mounted) return;
        widget.save();
        if (db.pos != null) {
          final updated = await db.pos!.api.request('shop');
          if (!mounted) return;
          setState(() => access = updated);
          if (!canPublishShop(updated)) return;
        }
        if (share) {
          await _shareStore(context, link, db.storefront['reservedDomain']);
          return;
        }
      }
      if (mounted) _notify(context, 'Catálogo actualizado');
    } on StateError catch (e) {
      if (mounted) _notify(context, e.message);
    } on PosFailure catch (e) {
      if (mounted) {
        _notify(context, e.toString());
        if (e.status == 403) await reload();
      }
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
    if (db.pos != null) {
      await showSheetForm<void>(
        context,
        title: 'Vista del comprador',
        builder: (_, _) => [
          ShopPreview(
            name.text,
            access?['profile'] ?? <String, dynamic>{},
            products: sample,
          ),
          _gap,
          Text(
            'Muestra de hasta tres productos. Al compartir, se publica el catálogo completo que seleccionaste.',
            style: context.note,
          ),
        ],
      );
      return;
    }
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
    final state = access;
    if (db.pos != null && (state == null || !canPublishShop(state))) {
      return Scaffold(
        appBar: AppBar(title: const Text(shopChannel)),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 620),
              child: state != null
                  ? ShopAccess(
                      state,
                      upgrade: db.isOwner ? upgrade : null,
                      reload: reload,
                    )
                  : problem == null
                  ? const CircularProgressIndicator()
                  : Padding(
                      padding: const EdgeInsets.all(20),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(problem!, style: context.errorText),
                          OutlinedButton(
                            onPressed: reload,
                            child: const Text('Reintentar'),
                          ),
                        ],
                      ),
                    ),
            ),
          ),
        ),
      );
    }
    final catalog = db.products
        .where(canPublishProduct)
        .where(
          (p) =>
              normalizeSearch("${p['name']} ${p['category']} ${p['code']}")
                  .contains(query),
        )
        .toList();
    final count = db.products
        .where(
          (p) =>
              canPublishProduct(p) &&
              db.available(p) > 0 &&
              !hidden.contains(p['id']),
        )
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
                        if (state != null) ...[
                          _panel([
                            Text(
                              'Tienda personalizada · Plus',
                              style: bold(18),
                            ),
                            if (state['slug'] != null)
                              Text(
                                "${state['slug']}.$shopDomain",
                                style: context.note,
                              ),
                            Text(
                              state['status'] == 'unpublished'
                                  ? 'Prepara tu diseño y comparte la tienda para publicarla.'
                                  : state['url'] == state['fallback'] &&
                                        state['fallback'] != null
                                  ? 'Dirección reservada. Mientras se activa, el QR abre Wallet.'
                                  : 'Comparte tu enlace en redes o imprime el QR para tus bolsas y tarjetas.',
                              style: context.note,
                            ),
                            _gap,
                            if (db.isOwner)
                              FilledButton.icon(
                                onPressed: busy ? null : customize,
                                icon: const Icon(Icons.palette_outlined),
                                label: const Text('Personalizar tienda'),
                              )
                            else
                              Text(
                                'El propietario puede personalizar la tienda.',
                                style: context.note,
                              ),
                            if (db.canReport)
                              OutlinedButton.icon(
                                onPressed: busy
                                    ? null
                                    : () async {
                                        await Navigator.push<void>(
                                          context,
                                          MaterialPageRoute(
                                            builder: (_) => ShopStats(
                                              db.pos!.api,
                                              name.text,
                                            ),
                                          ),
                                        );
                                        if (mounted) await reload();
                                      },
                                icon: const Icon(Icons.insights_outlined),
                                label: const Text('Estadísticas de tienda'),
                              ),
                          ]),
                          _gap,
                        ],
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
                                  : 'La vista previa no genera pedidos.',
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
                          'Marca hasta 500 productos. Los nuevos quedan ocultos hasta que los elijas. Los agotados vuelven a aparecer al reponerlos.',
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
      final items = db
          .catalogForOrder(messageChannel)
          .where((p) => !measured(p))
          .take(2);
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
          _item("${displayQty(l, l['qty'])} × ${l['name']}", money(l['total'])),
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
    if (measured(p)) {
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextButton(
            onPressed: () async {
              final selected = await measuredAmount(
                context,
                p,
                initial: qty,
                maximum: db.available(p),
                amount: (n) => db.quote(p, n)['total'],
                confirm: 'Confirmar cantidad',
              );
              if (mounted && selected != null) {
                setState(() => counts[id] = selected);
              }
            },
            child: Text(qty > 0 ? displayQty(p, qty) : 'Cantidad'),
          ),
          if (qty > 0)
            IconButton(
              onPressed: () => setState(() => counts.remove(id)),
              icon: const Icon(Icons.delete_outline),
            ),
        ],
      );
    }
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
    final units = lines.any(measured)
        ? counts.length
        : counts.values.fold<int>(0, (sum, n) => sum + n);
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
                                '${money(l['price'])}${perUnit(l)}',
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
                                      : "−${offer['percent']} % desde ${displayQty(p, offer['min'], pieces: true)}",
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
    final counter = next == pickupStates.last && order['channel'] == shopChannel
        ? PickupCounter(order)
        : null;
    final action = await showSheetForm<String>(
      context,
      title: 'Pedido ${pickupCode(order)}',
      builder: (ctx, refresh) => [
        Text("${order['channel']} · ${order['status']}", style: context.note),
        if (order['window'] is int)
          Text("${_walletPickup(order)} · ${order['pickup']}"),
        _gap,
        for (final l in lines) ...[
          _item("${displayQty(l, l['qty'])} × ${l['name']}", money(l['total'])),
          if (counter != null && db.open)
            _item(
              'Unidades verificadas',
              "${counter.count(l['id'])} de ${l['qty']}",
            ),
        ],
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
          else if (updated != null && order['window'] != null)
            const Text('Cambió el precio. Cancela el pedido para que el comprador confirme de nuevo en Wallet.')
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
          ] else if (next == pickupStates.last && !db.can('sell'))
            Text(
              'Pide a una persona con permiso de venta que cobre este pedido.',
              style: context.note,
            )
          else if (next == pickupStates.last) ...[
            if (counter != null && db.open)
              _PickupVerifier(db, counter, () => refresh(() {})),
            Text(
              db.open
                  ? 'Recibe el importe exacto en efectivo antes de entregar.'
                  : 'Abre la caja para cobrar el pedido.',
              style: context.note,
            ),
            _gap,
            FilledButton(
              onPressed: db.open && (counter == null || counter.complete)
                  ? () => Navigator.pop(ctx, next)
                  : null,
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
      final sale = db.changePickup(order, action, counter: counter);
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
    final repeated = orders.where((o) => o['repeated'] == true && o['status'] != 'Cancelado').length;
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
                  if (repeated > 0)
                    Text('Recompras en la lista · $repeated sin cancelados', style: context.note),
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
                        if (order['window'] is int)
                          Text(_walletPickup(order)),
                        Text(date(order['at']), style: context.note),
                        const Divider(height: 22),
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                lines
                                    .map(
                                      (l) =>
                                          "${displayQty(l, l['qty'])} × ${l['name']}",
                                    )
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
