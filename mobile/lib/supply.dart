part of 'business_views.dart';

String _moneyInput(int cents) => (cents / 100).toStringAsFixed(2);
String _supplierDraft(String supplier, List<RecordMap> items) => [
  'Pedido para $supplier',
  for (final p in items.where((p) => p['qty'] > 0))
    "${displayQty(p, p['qty'], pieces: true)} · ${p['name']}",
  'Por favor confirma precio, disponibilidad y fecha de entrega.',
].join('\n');

Future<void> _shareOrder(
  BuildContext context,
  String supplier,
  List<RecordMap> lines,
) async {
  final text = _supplierDraft(supplier, lines);
  final share = await showSheetForm<bool>(
    context,
    title: 'Revisar pedido',
    builder: (ctx, refresh) => [
      SelectableText(text),
      counterGap,
      const Text(
        'Comprueba el destinatario antes de enviar. No se comparten costos, saldos ni márgenes.',
      ),
      counterGap,
      FilledButton.icon(
        icon: const Icon(Icons.share_outlined),
        onPressed: () => Navigator.pop(ctx, true),
        label: const Text('Compartir pedido'),
      ),
      TextButton(
        onPressed: () => Navigator.pop(ctx, false),
        child: const Text('Copiar texto'),
      ),
    ],
  );
  if (share == null || !context.mounted) return;
  if (share) {
    try {
      if (await const MethodChannel('point/share')
              .invokeMethod<bool>('text', text) ==
          true) {
        return;
      }
    } catch (_) {}
    if (context.mounted) {
      _notify(context, 'No se abrió el selector. Puedes copiar el texto.');
    }
  } else {
    await Clipboard.setData(ClipboardData(text: text));
    if (context.mounted) _notify(context, 'Pedido copiado');
  }
}

class SupplyActions extends StatelessWidget {
  final Store db;
  const SupplyActions(this.db, {super.key});
  @override
  Widget build(BuildContext context) {
    if (!db.hasRetail || !db.isOwner) return const SizedBox.shrink();
    return BranchReport<RecordMap>(
      db,
      'supply-actions',
      () => db.pos!.stockList('supply'),
      (report, notice) {
        final actions = rows(report?['actions'] ?? []);
        if (actions.isEmpty) return const SizedBox.shrink();
        return counterCard([
          Text('Por atender', style: bold(18)),
          for (final a in actions.take(3)) _action(context, a),
          if (actions.length > 3)
            ExpansionTile(
              title: Text('Ver ${actions.length - 3} más'),
              tilePadding: EdgeInsets.zero,
              children: [for (final a in actions.skip(3)) _action(context, a)],
            ),
        ]);
      },
    );
  }

  Widget _action(BuildContext context, RecordMap a) {
    final label = switch (a['kind']) {
      'cut' =>
        "${a['name']} · ${a['amount'] < 0 ? 'faltan' : 'sobran'} ${money(a['amount'].abs())}",
      'pay' => "${a['name']} · ${money(a['amount'])} por pagar",
      'expiry' => "${a['name']} · Lote ${a['code']}",
      _ =>
        "${a['name']} · ${displayQty(a, a['qty'], pieces: true)} disponibles",
    };
    final detail = switch (a['kind']) {
      'cut' => 'Revisar corte · ${creditDate(a['date'])}',
      'pay' => 'Ver vencimiento · ${creditDate(a['date'])}',
      'expiry' => 'Revisar caducidad · ${creditDate(a['date'])}',
      _ => 'Resurtir · Mínimo ${displayQty(a, a['min'], pieces: true)}',
    };
    void save() {
      db.save();
    }

    return ListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(label, style: bold(15)),
      subtitle: Text(detail),
      trailing: const Icon(Icons.chevron_right),
      onTap: () {
        final Widget child = switch (a['kind']) {
          'cut' => CashDesk(db, initialBox: a['name'], initialDay: a['date']),
          'pay' => SupplyDesk(db, save, id: a['id']),
          'expiry' => LotsPage(db, save: save, focusId: a['id']),
          _ => _Budget(db, save, item: a),
        };
        Navigator.push(context, MaterialPageRoute<void>(builder: (_) => child));
      },
    );
  }
}

class SupplyDesk extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  final int? id;
  const SupplyDesk(this.db, this.save, {super.key, this.id});
  @override
  State<SupplyDesk> createState() => _SupplyState();
}

class _SupplyState extends State<SupplyDesk> {
  Store get db => widget.db;
  PosSync get pos => db.pos!;
  String? error;
  RecordMap? report;
  late int? selected = widget.id;
  RecordMap get order => report!['order'];
  bool busy = false, suppliers = false, debts = false;
  @override
  void initState() {
    super.initState();
    load(widget.id);
  }

  Future<void> run(Future<void> Function() task) async {
    if (!mounted || busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await task();
    } catch (e) {
      if (!mounted) return;
      if (pos.continuityDraft != null) {
        Navigator.of(context).popUntil((r) => r.isFirst);
        return;
      }
      error = e is PosFailure && e.status == 409
          ? 'Cambió el pedido o ya se registró esa factura. Actualiza y comprueba el historial.'
          : counterError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> load(int? id) => run(() async {
    selected = id;
    report = null;
    report = await pos.stockList('supply', {'id': ?id});
  });
  Future<void> more() => run(() async {
    final prev = report!;
    final result = await pos.stockList(
      'supply',
      selected == null
          ? {'cursor': prev['next']}
          : {'id': selected, 'before': prev['next']},
    );
    final list = selected == null ? 'orders' : 'events';
    report = {
      ...result,
      list: [...prev[list], ...result[list]],
    };
  });

  Future<void> newOrder([String? supplier]) async {
    if (db.suppliers.isEmpty || suppliers && supplier == null) {
      final name = await _newSupplier(context, db, widget.save);
      if (name == null || !mounted) return;
      await pos.refresh();
      if (!mounted) return;
      if (pos.pending > 0) {
        _notify(context, 'Sincroniza el proveedor antes de pedir.');
        return;
      }
      await load(null);
      return;
    }
    final created = await Navigator.push<bool>(
      context,
      MaterialPageRoute(builder: (_) => _NewOrder(db, widget.save, supplier)),
    );
    if (created == true && mounted) {
      suppliers = false;
      debts = false;
      await load(null);
      if (mounted) _notify(context, 'Pedido creado');
    }
  }

  Future<void> cancel() async {
    String note = '';
    final answer = await showSheetForm<bool>(
      context,
      title: 'Cancelar faltantes',
      builder: (ctx, refresh) => [
        const Text(
          'Solo se cancela la cantidad pendiente de recibir. Las entregas, los pagos y el saldo ya registrados se conservan.',
        ),
        counterGap,
        TextFormField(
          maxLength: 200,
          decoration: const InputDecoration(labelText: 'Motivo'),
          onChanged: (v) => refresh(() => note = v.trim()),
        ),
        FilledButton(
          onPressed: note.isEmpty ? null : () => Navigator.pop(ctx, true),
          child: const Text('Confirmar cancelación'),
        ),
      ],
    );
    if (answer == true) await send({'action': 'cancel', 'note': note});
  }

  Future<void> receive() async {
    final result = await Navigator.push<RecordMap>(
      context,
      MaterialPageRoute(builder: (_) => _Receive(db, order, report!['today'])),
    );
    if (result != null && mounted) await send(result);
  }

  Future<void> pay() async {
    final result = await _settlement(
      context,
      db,
      order['balance'],
      report!['today'],
    );
    if (result != null && mounted) await send(result);
  }

  Future<void> send(RecordMap data) => run(() async {
    if (data['method'] == 'Caja' &&
        !await confirmOperator(context, db, 'Autorizar pago al proveedor')) {
      return;
    }
    if (!mounted) return;
    final reply = await pos.stockChange('supply', {
      ...data,
      'id': order['id'],
      'version': order['version'],
    });
    if (!mounted) return;
    final event = reply['event'];
    report = null;
    if (event != null) {
      setState(() => busy = false);
      await proof(event);
      if (!mounted) return;
      setState(() => busy = true);
    }
    report = await pos.stockList('supply', {'id': selected});
  });
  Future<void> proof(RecordMap event) async {
    final label = switch (event['action']) {
      'pay' => 'Pago a proveedor',
      'cancel' => 'Cancelación de faltantes',
      _ => 'Recepción registrada',
    };
    final lines = [
      "$label #${event['id']} · Pedido #$selected",
      date(event['at']),
      if ((event['invoice'] ?? '') != '') "Factura ${event['invoice']}",
      for (final p in rows(event['lines'] ?? []))
        "${displayQty(p, p['qty'], pieces: true)} · ${p['name']}",
      if (event['action'] == 'receive') "Recibido ${money(event['amount'])}",
      if (event['paid'] > 0)
        "Pago ${money(event['paid'])} · ${event['method']}",
      "Saldo ${money(event['balance'])}",
      if (event['due'] != null && event['due'] != '')
        "Vence ${creditDate(event['due'])}",
      if ((event['note'] ?? '') != '') event['note'].toString(),
    ];
    await showSheetForm<void>(
      context,
      title: label,
      builder: (ctx, refresh) => [
        for (final line in lines) Text(line),
        for (final p in rows(event['lines'] ?? []))
          if (p['marginDown'] == true ||
              p['belowMargin'] is List && p['belowMargin'].isNotEmpty)
            Text(
              "${p['name']} · Revisa el margen. ${p['belowMargin'] is List ? p['belowMargin'].join(', ') : ''}",
              style: ctx.alertText,
            ),
        counterGap,
        printerControl(db, title: label, lines: lines),
        counterGap,
        FilledButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Listo'),
        ),
      ],
    );
  }

  Widget overview() {
    final data = report!, orders = rows(data['orders']);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        counterMetric('Por pagar', data['payable']),
        counterMetric('Vencido', data['overdue'], alert: data['overdue'] > 0),
        counterGap,
        if (db.can('branchSales'))
          FilledButton.icon(
            onPressed: () async {
              await Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => _Budget(db, widget.save),
                ),
              );
              if (mounted) await load(null);
            },
            icon: const Icon(Icons.shopping_basket_outlined),
            label: const Text('Surtir con presupuesto'),
          ),
        counterGap,
        Wrap(
          spacing: 8,
          children: [
            ChoiceChip(
              label: const Text('Pedidos'),
              selected: !suppliers && !debts,
              onSelected: (_) => setState(() {
                suppliers = false;
                debts = false;
              }),
            ),
            ChoiceChip(
              label: const Text('Con saldo'),
              selected: debts,
              onSelected: (_) => setState(() {
                suppliers = false;
                debts = true;
              }),
            ),
            ChoiceChip(
              label: const Text('Proveedores'),
              selected: suppliers,
              onSelected: (_) => setState(() {
                suppliers = true;
                debts = false;
              }),
            ),
          ],
        ),
        counterGap,
        if (db.can('inventory') || suppliers || db.suppliers.isEmpty)
          OutlinedButton.icon(
            onPressed: newOrder,
            icon: const Icon(Icons.add),
            label: Text(
              suppliers || db.suppliers.isEmpty
                  ? 'Nuevo proveedor'
                  : 'Nuevo pedido',
            ),
          ),
        counterGap,
        if (suppliers) ...[
          for (final s in rows(data['suppliers']))
            ListTile(
              title: Text(s['name']),
              subtitle: Text(s['phone'] ?? ''),
              trailing: db.can('inventory')
                  ? IconButton(
                      onPressed: () => newOrder(s['name']),
                      tooltip: 'Crear pedido',
                      icon: const Icon(Icons.add_shopping_cart),
                    )
                  : null,
            ),
        ] else ...[
          if (orders.isEmpty || debts && !orders.any((e) => e['balance'] > 0))
            const Text('Sin pedidos para mostrar.'),
          for (final o in orders)
            if (!debts || o['balance'] > 0)
              counterCard([
                Text("#${o['id']} · ${o['supplier']}", style: bold(17)),
                Text("${o['status']} · ${date(o['at'])}", style: context.note),
                counterMetric('Recibido', o['received']),
                if (o['balance'] > 0)
                  counterMetric(
                    "Saldo · ${creditDate(o['due'])}",
                    o['balance'],
                    alert: o['due'].compareTo(data['today']) < 0,
                  ),
                OutlinedButton(
                  onPressed: () => load(o['id']),
                  child: const Text('Ver pedido'),
                ),
              ]),
          if (data['next'] != null)
            TextButton(onPressed: more, child: const Text('Ver más pedidos')),
        ],
      ],
    );
  }

  Widget detail() {
    final o = order,
        items = rows(o['lines']),
        pending = o['status'] == 'Pendiente';
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(o['supplier'], style: bold(21)),
        Text("${o['status']} · ${date(o['at'])}", style: context.note),
        counterMetric('Pedido original', o['total']),
        counterMetric('Recibido', o['received']),
        if (o['legacy'] == true && !pending)
          const Text(
            'Pedido anterior al control de pagos. Sin saldo histórico.',
          )
        else ...[
          counterMetric('Pagado', o['paid']),
          counterMetric('Por pagar', o['balance']),
        ],
        for (final d in rows(report!['debts'] ?? []))
          Text(
            "${d['invoice'] == '' ? 'Recepción #${d['id']}' : d['invoice']} · ${money(d['balance'])} · Vence ${creditDate(d['due'])}",
            style: context.note,
          ),
        if (o['balance'] > 0)
          FilledButton(
            onPressed: pay,
            child: const Text('Abonar al proveedor'),
          ),
        if (pending) ...[
          counterGap,
          if (db.can('inventory'))
            FilledButton(
              onPressed: receive,
              child: const Text('Recibir mercancía'),
            ),
          OutlinedButton.icon(
            onPressed: () => _shareOrder(context, o['supplier'], [
              for (final p in items) {...p, 'qty': p['pending']},
            ]),
            icon: const Icon(Icons.share_outlined),
            label: const Text('Compartir faltantes'),
          ),
        ],
        counterGap,
        for (final p in items)
          counterCard([
            Text(p['name'], style: bold(16)),
            Text(
              "Pedido ${displayQty(p, p['qty'])} · Recibido ${displayQty(p, p['received'])}",
            ),
            if (p['pending'] > 0)
              Text(
                "Faltan ${displayQty(p, p['pending'], pieces: true)}",
                style: bold(15, context.accent),
              ),
            if (p['cancelled'] > 0)
              Text("Cancelado ${displayQty(p, p['cancelled'])}"),
            Text("Costo ${money(p['cost'])}${perUnit(p)}", style: context.note),
            if (p['marginDown'] == true || p['belowMargin'] == true)
              Text(
                'El costo afecta el margen. Revisa el precio de venta.',
                style: context.alertText,
              ),
          ]),
        if (pending)
          TextButton(
            onPressed: cancel,
            child: const Text('Cancelar faltantes'),
          ),
        for (final e in rows(report!['events']))
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(switch (e['action']) {
              'pay' => 'Pago a proveedor',
              'cancel' => 'Cancelación de faltantes',
              _ => 'Recepción de mercancía',
            }),
            subtitle: Text("${date(e['at'])} · ${e['actor'] ?? ''}"),
            trailing: const Icon(Icons.receipt_long_outlined),
            onTap: () => proof(e),
          ),
        if (report!['next'] != null)
          TextButton(onPressed: more, child: const Text('Ver más movimientos')),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !busy && (selected == null || widget.id != null),
    onPopInvokedWithResult: (ok, _) {
      if (!ok && !busy && selected != null) load(null);
    },
    child: Scaffold(
      appBar: AppBar(
        title: Text(
          selected == null ? 'Compras y proveedores' : 'Pedido #$selected',
        ),
        actions: [
          IconButton(
            onPressed: busy ? null : () => load(selected),
            tooltip: 'Actualizar pedidos',
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 720),
            child: busy
                ? const Center(child: CircularProgressIndicator())
                : Column(
                    children: [
                      if (error != null)
                        Padding(
                          padding: const EdgeInsets.all(12),
                          child: Text(error!, style: context.alertText),
                        ),
                      if (report != null)
                        Expanded(
                          child: selected == null ? overview() : detail(),
                        ),
                    ],
                  ),
          ),
        ),
      ),
    ),
  );
}

Future<RecordMap?> _settlement(
  BuildContext context,
  Store db,
  int amount,
  String today, {
  List<RecordMap>? lines,
}) {
  final receiving = lines != null;
  int revision = 0;
  final start = DateTime.parse(today);
  String value = receiving ? '0' : _moneyInput(amount),
      invoice = '',
      method = 'Externo';
  DateTime due = DateTime(start.year, start.month, start.day + 7);
  return showSheetForm<RecordMap>(
    context,
    title: receiving ? 'Confirmar entrega' : 'Abonar al proveedor',
    builder: (ctx, refresh) {
      final paid = counterMoney(value);
      final valid = paid != null && paid <= amount && (receiving || paid > 0);
      final deferred = receiving && valid && paid < amount;
      return [
        counterMetric(
          receiving ? 'Valor recibido' : 'Saldo del pedido',
          amount,
        ),
        if (receiving) ...[
          counterGap,
          TextFormField(
            maxLength: 80,
            decoration: const InputDecoration(
              labelText: 'Factura o referencia (opcional)',
            ),
            onChanged: (v) => invoice = v.trim(),
          ),
        ] else
          const Text(
            'El pago cubre primero las entregas con vencimiento más próximo.',
          ),
        counterGap,
        TextFormField(
          key: ValueKey(revision),
          initialValue: value,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          selectAllOnFocus: true,
          decoration: InputDecoration(
            labelText: 'Pago ahora',
            prefixText: r'$ ',
            errorText: valid ? null : 'Revisa el monto y el saldo.',
          ),
          onChanged: (v) => refresh(() => value = v),
        ),
        if (receiving)
          Wrap(
            children: [
              TextButton(
                onPressed: () => refresh(() {
                  value = '0';
                  revision++;
                }),
                child: const Text('Pagar después'),
              ),
              TextButton(
                onPressed: () => refresh(() {
                  value = _moneyInput(amount);
                  revision++;
                }),
                child: const Text('Liquidar entrega'),
              ),
            ],
          ),
        if (valid && paid > 0) ...[
          const Text('¿De dónde sale el pago?'),
          Wrap(
            spacing: 8,
            children: [
              ChoiceChip(
                label: const Text('Externo'),
                selected: method == 'Externo',
                onSelected: (_) => refresh(() => method = 'Externo'),
              ),
              if (db.open && db.can('tills'))
                ChoiceChip(
                  label: const Text('Efectivo de caja'),
                  selected: method == 'Caja',
                  onSelected: (_) => refresh(() => method = 'Caja'),
                ),
            ],
          ),
          Text(
            method == 'Caja'
                ? 'Se registrará una salida en ${db.till}.'
                : 'Registra el pago hecho por fuera. La caja no cambia.',
            style: ctx.note,
          ),
        ],
        if (deferred) ...[
          counterMetric('Pendiente de esta entrega', amount - paid),
          OutlinedButton.icon(
            icon: const Icon(Icons.event_outlined),
            label: Text('Vence ${creditDate(posDate(due))}'),
            onPressed: () async {
              final result = await showDatePicker(
                context: ctx,
                initialDate: due,
                firstDate: start,
                lastDate: DateTime(start.year, start.month, start.day + 365),
              );
              if (ctx.mounted && result != null) refresh(() => due = result);
            },
          ),
        ],
        counterGap,
        FilledButton(
          onPressed: !valid
              ? null
              : () => Navigator.pop(ctx, <String, dynamic>{
                  'action': receiving ? 'receive' : 'pay',
                  if (receiving) ...{
                    'lines': lines,
                    'paid': paid,
                    if (invoice.isNotEmpty) 'invoice': invoice,
                    if (deferred) 'due': posDate(due),
                  } else
                    'amount': paid,
                  if (paid > 0) 'method': method,
                }),
          child: Text(receiving ? 'Confirmar recepción' : 'Registrar pago'),
        ),
      ];
    },
  );
}

class _Receive extends StatefulWidget {
  final Store db;
  final RecordMap order;
  final String today;
  const _Receive(this.db, this.order, this.today);
  @override
  State<_Receive> createState() => _Receiving();
}

class _Receiving extends State<_Receive> {
  late final available = rows(widget.order['lines'])
      .where((p) => p['pending'] > 0)
      .toList();
  final selected = <int, RecordMap>{};
  Future<void> change(RecordMap p) async {
    final active = selected[p['id']];
    String qty = decimalQty(p, active?['qty'] ?? p['pending']),
        price = _moneyInput(active?['cost'] ?? p['cost']);
    final line = await showSheetForm<RecordMap>(
      context,
      title: p['name'],
      builder: (ctx, refresh) {
        final n = parseQty(p, qty), c = counterMoney(price);
        final valid =
            n != null &&
            n > 0 &&
            n <= p['pending'] &&
            c != null &&
            c > 0 &&
            lineAmount(p, n, c) > 0;
        return [
          Text(
            "Faltan ${displayQty(p, p['pending'], pieces: true)} · Costo anterior ${money(p['cost'])}${perUnit(p)}",
          ),
          counterGap,
          TextFormField(
            initialValue: qty,
            selectAllOnFocus: true,
            autofocus: true,
            keyboardType: TextInputType.numberWithOptions(decimal: measured(p)),
            decoration: InputDecoration(
              labelText: 'Cantidad recibida',
              suffixText: p['unit'],
            ),
            onChanged: (v) => refresh(() => qty = v),
          ),
          counterGap,
          TextFormField(
            initialValue: price,
            selectAllOnFocus: true,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: InputDecoration(
              labelText: 'Costo nuevo',
              prefixText: r'$ ',
              suffixText: perUnit(p),
            ),
            onChanged: (v) => refresh(() => price = v),
          ),
          if (valid) ...[
            counterMetric('Valor recibido', lineAmount(p, n, c)),
            Text(
              "Quedan ${displayQty(p, p['pending'] - n, pieces: true)} por recibir.",
            ),
            if (c > p['cost'] || p['price'] != null && c >= p['price'])
              Text(
                "El costo afecta tu margen. Revisa el precio de venta${p['price'] == null ? '' : ' de ${money(p['price'])}'} antes de vender.",
                style: ctx.alertText,
              ),
          ] else
            Text(
              'Revisa la cantidad pendiente y el costo.',
              style: ctx.alertText,
            ),
          counterGap,
          FilledButton(
            onPressed: valid
                ? () => Navigator.pop(ctx, purchaseLine(p, n, c))
                : null,
            child: const Text('Agregar a la recepción'),
          ),
          if (active != null)
            TextButton(
              onPressed: () => Navigator.pop(ctx, <String, dynamic>{}),
              child: const Text('No llegó'),
            ),
        ];
      },
    );
    if (line != null && mounted) {
      setState(() {
        if (line.isEmpty) {
          selected.remove(p['id']);
        } else {
          selected[p['id']] = line;
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Recibir mercancía')),
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 700),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    Text(
                      "Pedido #${widget.order['id']} · ${widget.order['supplier']}",
                      style: bold(18),
                    ),
                    const Text(
                      'Toca cada producto para indicar cuánto llegó y su costo. El resto queda pendiente.',
                    ),
                    TextButton(
                      onPressed: () => setState(() {
                        for (final p in available) {
                          selected[p['id']] = purchaseLine(
                            p,
                            p['pending'],
                            p['cost'],
                          );
                        }
                      }),
                      child: const Text('Llegó todo al costo anterior'),
                    ),
                    for (final p in available)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(
                          selected.containsKey(p['id'])
                              ? Icons.check_circle
                              : Icons.radio_button_unchecked,
                        ),
                        title: Text(p['name']),
                        subtitle: Text(
                          "Llegan ${displayQty(p, selected[p['id']]?['qty'] ?? 0)} de ${displayQty(p, p['pending'], pieces: true)}\nCosto ${money(selected[p['id']]?['cost'] ?? p['cost'])}${perUnit(p)}",
                        ),
                        trailing: const Icon(Icons.edit_outlined),
                        onTap: () => change(p),
                      ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(16),
                child: FilledButton(
                  onPressed: selected.isEmpty
                      ? null
                      : () async {
                          final data = await _settlement(
                            context,
                            widget.db,
                            total(selected.values),
                            widget.today,
                            lines: [
                              for (final l in selected.values)
                                {
                                  'id': l['id'],
                                  'qty': l['qty'],
                                  'unit': ?l['unit'],
                                  'cost': l['cost'],
                                },
                            ],
                          );
                          if (mounted && data != null) {
                            Navigator.pop(this.context, data);
                          }
                        },
                  child: Text(
                    'Revisar recepción · ${money(total(selected.values))}',
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

class _Budget extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  final RecordMap? item;
  const _Budget(this.db, this.save, {this.item});
  @override
  State<_Budget> createState() => _PlanState();
}

class _PlanState extends State<_Budget> {
  Store get db => widget.db;
  final budget = TextEditingController(),
      period = TextEditingController(text: '7');
  bool busy = false;
  String? problem;
  RecordMap? plan;
  @override
  void dispose() {
    budget.dispose();
    period.dispose();
    super.dispose();
  }

  Future<void> calculate() async {
    if (busy) return;
    FocusScope.of(context).unfocus();
    final amount = counterMoney(budget.text), days = int.tryParse(period.text);
    setState(() {
      busy = true;
      problem = null;
      plan = null;
    });
    try {
      if (amount == null || days == null || days < 1 || days > 90) {
        throw StateError('Indica un presupuesto en pesos y de 1 a 90 días.');
      }
      plan = await db.pos!.stockList('supply', {
        'budget': amount,
        'days': days,
      });
    } catch (e) {
      problem = counterError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> create(RecordMap group) async {
    if (db.suppliers.isEmpty) {
      final name = await _newSupplier(context, db, widget.save);
      if (name == null || !mounted) return;
      await db.pos!.refresh();
      if (!mounted || db.suppliers.isEmpty) return;
    }
    int spent = 0;
    final result = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
        builder: (_) => _NewOrder(
          db,
          widget.save,
          group['supplier'],
          seed: rows(group['lines']),
          limit: plan!['budget'],
          onTotal: (n) => spent = n,
        ),
      ),
    );
    if (!mounted || result != true) return;
    budget.text = _moneyInput(plan!['budget'] - spent);
    await calculate();
    if (mounted) {
      _notify(
        context,
        'Pedido creado. Se actualizó el presupuesto disponible.',
      );
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Surtir con presupuesto')),
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 720),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (widget.item != null)
                Text(
                  "${widget.item!['name']} · ${displayQty(widget.item!, widget.item!['qty'], pieces: true)} disponibles",
                  style: bold(18),
                ),
              const Text(
                'Prioriza faltantes, días sin stock, cobertura y margen. El cálculo descuenta los pedidos pendientes.',
              ),
              counterGap,
              TextField(
                controller: budget,
                enabled: !busy,
                decoration: const InputDecoration(
                  labelText: 'Presupuesto disponible',
                  prefixText: r'$ ',
                ),
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                onChanged: (_) => setState(() => plan = null),
              ),
              counterGap,
              TextField(
                controller: period,
                enabled: !busy,
                decoration: const InputDecoration(
                  labelText: 'Días a cubrir (1 a 90)',
                ),
                keyboardType: TextInputType.number,
                onChanged: (_) => setState(() => plan = null),
              ),
              counterGap,
              FilledButton(
                onPressed: busy ? null : calculate,
                child: Text(busy ? 'Calculando…' : 'Calcular resurtido'),
              ),
              if (problem != null) Text(problem!, style: context.alertText),
              if (plan case final data?) ...[
                counterGap,
                counterMetric('Compra sugerida', data['spent']),
                counterMetric('Disponible después', data['remaining']),
                if (data['truncated'] == true)
                  const Text(
                    'Se muestran los primeros 500 artículos por prioridad.',
                  ),
                if (data['items'].isEmpty)
                  const Text('Sin faltantes para este periodo.'),
                for (final g in rows(data['groups']))
                  counterCard([
                    counterMetric(
                      g['supplier'] ?? 'Sin proveedor asignado',
                      g['total'],
                    ),
                    for (final p in rows(g['lines']))
                      Text(
                        "${displayQty(p, p['qty'], pieces: true)} · ${p['name']}",
                      ),
                    counterGap,
                    if (db.can('inventory'))
                      OutlinedButton(
                        onPressed: () => create(g),
                        child: Text(
                          g['supplier'] == null
                              ? 'Elegir proveedor y revisar'
                              : 'Revisar pedido',
                        ),
                      ),
                    TextButton.icon(
                      onPressed: () => _shareOrder(
                        context,
                        g['supplier'] ?? db.shop['name'],
                        rows(g['lines']),
                      ),
                      icon: const Icon(Icons.share_outlined),
                      label: const Text('Compartir propuesta'),
                    ),
                  ]),
                Text('Prioridades', style: bold(18)),
                for (final p in rows(data['items']))
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(p['name']),
                    subtitle: Text(
                      [
                        "${p['daysOut']} días sin stock",
                        if (p['coverage'] != null)
                          "Cobertura ${p['coverage']} días",
                        "Margen ${p['margin']} %",
                        if (p['pending'] > 0)
                          "En camino ${displayQty(p, p['pending'])}",
                        if (p['needsCost'] == true)
                          'Falta registrar costo'
                        else
                          "Asignado ${displayQty(p, p['qty'])} de ${displayQty(p, p['suggested'], pieces: true)}",
                      ].join(' · '),
                    ),
                  ),
              ],
            ],
          ),
        ),
      ),
    ),
  );
}
