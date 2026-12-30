part of 'business_views.dart';

Future<String?> _newSupplier(
  BuildContext context,
  Store db,
  VoidCallback save,
) async {
  final key = GlobalKey<FormState>();
  var name = '', phone = '';
  final confirmed = await showSheetForm<bool>(
    context,
    title: 'Nuevo proveedor',
    builder: (ctx, _) => [
      Form(
        key: key,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextFormField(
              decoration: const InputDecoration(
                labelText: 'Nombre del proveedor',
              ),
              textCapitalization: TextCapitalization.words,
              textInputAction: TextInputAction.next,
              maxLength: 80,
              validator: (v) => db.hasSupplier(v ?? '')
                  ? 'Ya existe este proveedor'
                  : _required(v),
              onSaved: (v) => name = v!.trim(),
            ),
            TextFormField(
              decoration: const InputDecoration(
                labelText: 'Teléfono (opcional)',
              ),
              keyboardType: TextInputType.phone,
              maxLength: 24,
              validator: (v) =>
                  validSupplierPhone(v ?? '') ? null : 'Revisa el teléfono',
              onSaved: (v) => phone = v!.trim(),
            ),
            _gap,
            FilledButton(
              onPressed: () {
                if (!key.currentState!.validate()) return;
                key.currentState!.save();
                Navigator.pop(ctx, true);
              },
              child: const Text('Guardar proveedor'),
            ),
          ],
        ),
      ),
    ],
  );
  if (confirmed != true) return null;
  name = db.addSupplier(name, phone);
  save();
  return name;
}

class _Purchases extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const _Purchases(this.db, this.save);
  @override
  State<_Purchases> createState() => _PurchasesState();
}

class _PurchasesState extends State<_Purchases> {
  Store get db => widget.db;
  bool suppliers = false;

  Future<void> add([String? supplier]) async {
    if ((suppliers || db.suppliers.isEmpty) && supplier == null) {
      final result = await _newSupplier(context, db, widget.save);
      if (mounted && result != null) setState(() {});
      return;
    }
    final created = await Navigator.push<bool>(
      context,
      MaterialPageRoute(builder: (_) => _NewOrder(db, widget.save, supplier)),
    );
    if (!mounted) return;
    setState(() {
      if (created == true) suppliers = false;
    });
    if (created == true) {
      widget.save();
      _notify(context, 'Pedido creado');
    }
  }

  Future<void> details(RecordMap order) async {
    final items = rows(order['lines']);
    final receive = await showSheetForm<bool>(
      context,
      title: "Pedido #${order['id']} · ${order['status']}",
      builder: (ctx, _) => [
        Text(order['supplier'], style: bold(16)),
        Text("Creado ${date(order['at'])}", style: context.note),
        if (order['closed'] != null)
          Text(
            "${order['status']} ${date(order['closed'])}",
            style: context.note,
          ),
        const Divider(height: 30),
        for (final l in items) ...[
          _item(l['name'], money(l['total'])),
          Text(
            "${displayQty(l, l['qty'], pieces: true)} × ${money(l['cost'])}",
            style: context.note,
          ),
          _gap,
        ],
        const Divider(height: 16),
        _item('Total del pedido', money(total(items)), strong: true),
        if (order['status'] == 'Pendiente') ...[
          _gap,
          Text(
            'Al recibir el pedido, se sumarán las unidades al inventario y se actualizará el costo de cada producto.',
            style: context.note,
          ),
          _gap,
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Recibir pedido'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            style: TextButton.styleFrom(foregroundColor: context.scheme.error),
            child: const Text('Cancelar pedido'),
          ),
        ],
      ],
    );
    if (!mounted || receive == null) return;
    if (!receive) {
      final cancel = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text("¿Cancelar el pedido #${order['id']}?"),
          content: const Text('El inventario se conservará sin cambios.'),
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
      if (cancel != true || !mounted) return;
    }
    try {
      setState(() => db.closeOrder(order, receive: receive));
      widget.save();
      _notify(
        context,
        receive
            ? 'Pedido recibido · Inventario actualizado'
            : 'Pedido cancelado',
      );
    } on StateError catch (e) {
      _notify(context, e.message);
    }
  }

  Widget orderSummary(RecordMap order) {
    final lines = rows(order['lines']);
    final units = lines.fold<int>(0, (n, l) => n + (l['qty'] as int));
    final thumbnailItem = db.products
        .where((p) => p['id'] == lines.first['id'])
        .firstOrNull;
    final statusColor = switch (order['status']) {
      'Pendiente' => context.warning,
      'Recibido' => context.accent,
      _ => context.muted,
    };
    return InkWell(
      onTap: () => details(order),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Wrap(
              alignment: WrapAlignment.spaceBetween,
              spacing: 8,
              children: [
                Text("Pedido #${order['id']}", style: bold(16)),
                Text(order['status'], style: bold(14, statusColor)),
              ],
            ),
            _item(order['supplier'], money(total(lines))),
            Text(date(order['at']), style: context.note),
            const Divider(height: 24),
            Row(
              children: [
                if (thumbnailItem != null) ...[
                  thumbnail(thumbnailItem),
                  const SizedBox(width: 12),
                ],
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        lines.first['name'],
                        style: bold(14),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                      Text(
                        lines.length == 1
                            ? displayQty(lines.first, units, pieces: true)
                            : lines.any(measured)
                            ? '+ ${lines.length - 1} más'
                            : '+ ${lines.length - 1} más · $units uds. en total',
                        style: context.note,
                      ),
                    ],
                  ),
                ),
                const Icon(Icons.chevron_right),
              ],
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final records = suppliers ? db.suppliers : db.orders;
    return Scaffold(
      appBar: AppBar(title: const Text('Compras y proveedores')),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.all(16),
              child: SegmentedButton<bool>(
                showSelectedIcon: false,
                segments: const [
                  ButtonSegment(value: false, label: Text('Pedidos')),
                  ButtonSegment(value: true, label: Text('Proveedores')),
                ],
                selected: {suppliers},
                onSelectionChanged: (s) => setState(() => suppliers = s.first),
              ),
            ),
            Expanded(
              child: records.isEmpty
                  ? const Center(child: Text('Todavía no hay registros'))
                  : ListView.separated(
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                      key: ValueKey(suppliers),
                      itemCount: records.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 10),
                      itemBuilder: (_, i) {
                        final record = records[i];
                        return Material(
                          color: context.surface,
                          borderRadius: BorderRadius.circular(14),
                          clipBehavior: Clip.antiAlias,
                          child: suppliers
                              ? ListTile(
                                  title: Text(record['name'], style: bold(16)),
                                  subtitle: record['phone'] == ''
                                      ? null
                                      : Text(record['phone']),
                                  trailing: IconButton(
                                    tooltip: 'Crear pedido con este proveedor',
                                    icon: const Icon(
                                      Icons.add_shopping_cart_outlined,
                                    ),
                                    onPressed: () => add(record['name']),
                                  ),
                                )
                              : orderSummary(record),
                        );
                      },
                    ),
            ),
            Padding(
              padding: const EdgeInsets.all(16),
              child: FilledButton.icon(
                onPressed: add,
                icon: const Icon(Icons.add),
                label: Text(suppliers ? 'Nuevo proveedor' : 'Nuevo pedido'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _NewOrder extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  final String? supplier;
  final List<RecordMap> seed;
  final int? limit;
  final ValueChanged<int>? onTotal;
  const _NewOrder(
    this.db,
    this.save,
    this.supplier, {
    this.seed = const [],
    this.limit,
    this.onTotal,
  });
  @override
  State<_NewOrder> createState() => _NewOrderState();
}

class _NewOrderState extends State<_NewOrder> {
  Store get db => widget.db;
  late String supplier = widget.supplier ?? db.suppliers.first['name'];
  late final items = <int, RecordMap>{
    for (final item in widget.seed)
      item['id']: purchaseLine(item, item['qty'], item['cost']),
  };
  String query = '';
  bool low = false;
  bool submitted = false;

  Future<void> edit(RecordMap product) async {
    FocusScope.of(context).unfocus();
    final int id = product['id'];
    final existing = items[id];
    final key = GlobalKey<FormState>();
    final increment = measured(product) ? 1000 : 1;
    final int suggested = product['min'] - product['stock'] + increment;
    int qty = existing?['qty'] ?? (suggested > 0 ? suggested : increment),
        cost = existing?['cost'] ?? product['cost'];
    final confirm = await showSheetForm<bool>(
      context,
      title: product['name'],
      builder: (ctx, _) => [
        Text(
          "Hay ${displayQty(product, product['stock'], pieces: true)} · Mínimo ${displayQty(product, product['min'])}",
          style: context.note,
        ),
        _gap,
        Form(
          key: key,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextFormField(
                decoration: InputDecoration(
                  labelText: measured(product)
                      ? 'Cantidad en ${product['unit']}'
                      : 'Unidades',
                ),
                initialValue: decimalQty(product, qty),
                keyboardType: TextInputType.numberWithOptions(
                  decimal: measured(product),
                ),
                textInputAction: TextInputAction.next,
                validator: (v) {
                  final n = parseQty(product, v ?? '');
                  return n != null && n > 0 && n <= 999999
                      ? null
                      : 'Revisa la cantidad';
                },
                onSaved: (v) => qty = parseQty(product, v!)!,
              ),
              _gap,
              TextFormField(
                decoration: InputDecoration(
                  labelText: 'Costo unitario',
                  suffixText: perUnit(product),
                  prefixText: r'$ ',
                ),
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                initialValue: (cost / 100).toStringAsFixed(2),
                validator: _amountError,
                onSaved: (v) => cost = asCents(v!),
              ),
              _gap,
              FilledButton(
                onPressed: () {
                  if (!key.currentState!.validate()) return;
                  key.currentState!.save();
                  Navigator.pop(ctx, true);
                },
                child: Text(
                  existing == null
                      ? 'Agregar al pedido'
                      : 'Actualizar producto',
                ),
              ),
              if (existing != null)
                TextButton(
                  onPressed: () => Navigator.pop(ctx, false),
                  style: TextButton.styleFrom(
                    foregroundColor: context.scheme.error,
                  ),
                  child: const Text('Quitar del pedido'),
                ),
            ],
          ),
        ),
      ],
    );
    if (!mounted || confirm == null) return;
    setState(() {
      if (confirm) {
        items[id] = purchaseLine(product, qty, cost);
      } else {
        items.remove(id);
      }
    });
  }

  Future<void> createSupplier() async {
    final result = await _newSupplier(context, db, widget.save);
    if (mounted && result != null) setState(() => supplier = result);
  }

  Future<void> submit() async {
    if (submitted || items.isEmpty) return;
    if (db.hasRetail) {
      setState(() => submitted = true);
      try {
        if (items.length > 500 ||
            items.values.any(
              (line) =>
                  line['cost'] < 1 || line['qty'] > 999999 || line['total'] < 1,
            )) {
          throw StateError(
            'Revisa cantidades y costos positivos. Máximo 500 productos.',
          );
        }
        final amount = total(items.values);
        if (widget.limit != null && amount > widget.limit!) {
          throw StateError(
            'El pedido supera el presupuesto. Reduce las cantidades.',
          );
        }
        final pos = db.pos!;
        if (pos.pending > 0) await pos.refresh();
        if (!mounted) return;
        final selected = db.suppliers
            .where((s) => s['name'] == supplier)
            .firstOrNull;
        if (selected == null) {
          throw StateError('Sincroniza el proveedor antes de pedir.');
        }
        await pos.stockChange('supply', {
          'action': 'create',
          'supplierId': selected['id'],
          'lines': [
            for (final item in items.values)
              {
                'id': item['id'],
                'qty': item['qty'],
                'cost': item['cost'],
                'unit': ?item['unit'],
              },
          ],
        });
        widget.onTotal?.call(amount);
        if (mounted) Navigator.pop(context, true);
      } catch (e) {
        if (!mounted) return;
        if (db.pos!.continuityDraft != null) {
          Navigator.of(context).popUntil((r) => r.isFirst);
          return;
        }
        _notify(context, counterError(e));
      } finally {
        if (mounted) setState(() => submitted = false);
      }
      return;
    }
    submitted = true;
    db.placeOrder(supplier, items.values.toList());
    Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    final results = (low ? db.low : db.products)
        .where(
          (p) =>
              !items.containsKey(p['id']) &&
              "${p['code']} ${p['name']}".toLowerCase().contains(query),
        )
        .toList();
    return Scaffold(
      appBar: AppBar(title: const Text('Nuevo pedido')),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: ListView(
                keyboardDismissBehavior:
                    ScrollViewKeyboardDismissBehavior.onDrag,
                padding: const EdgeInsets.all(16),
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: DropdownButtonFormField<String>(
                          key: ValueKey(supplier),
                          initialValue: supplier,
                          isExpanded: true,
                          decoration: const InputDecoration(
                            labelText: 'Proveedor',
                          ),
                          items: [
                            for (final s in db.suppliers)
                              DropdownMenuItem<String>(
                                value: s['name'],
                                child: Text(
                                  s['name'],
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                          ],
                          onChanged: (s) => setState(() => supplier = s!),
                        ),
                      ),
                      IconButton(
                        onPressed: createSupplier,
                        tooltip: 'Nuevo proveedor',
                        icon: const Icon(Icons.add),
                      ),
                    ],
                  ),
                  _gap,
                  if (items.isNotEmpty) ...[
                    Text('En el pedido', style: bold(17)),
                    for (final l in items.values)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(l['name']),
                        subtitle: Text(
                          "${displayQty(l, l['qty'])} × ${money(l['cost'])} = ${money(l['total'])}",
                        ),
                        trailing: const Icon(Icons.edit_outlined),
                        onTap: () => edit(db.find(l['id'])),
                      ),
                    const Divider(height: 24),
                  ],
                  TextField(
                    decoration: const InputDecoration(
                      labelText: 'Buscar producto o código',
                      prefixIcon: Icon(Icons.search),
                    ),
                    onChanged: (v) =>
                        setState(() => query = v.trim().toLowerCase()),
                    textInputAction: TextInputAction.search,
                  ),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: FilterChip(
                      selected: low,
                      onSelected: (v) => setState(() => low = v),
                      label: const Text('Stock bajo'),
                    ),
                  ),
                  if (results.isEmpty)
                    Text(
                      'Sin más productos para agregar.',
                      style: context.note,
                    ),
                  for (final p in results)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: thumbnail(p),
                      title: Text(p['name']),
                      subtitle: Text(
                        "${displayQty(p, p['stock'], pieces: true)} · Costo ${money(p['cost'])}${perUnit(p)}",
                        style: context.note,
                      ),
                      trailing: const Icon(Icons.add),
                      onTap: () => edit(p),
                    ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
              child: FilledButton(
                onPressed: items.isEmpty || submitted ? null : submit,
                child: Text(
                  items.isEmpty
                      ? 'Selecciona productos'
                      : 'Guardar pedido · ${money(total(items.values))}',
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
