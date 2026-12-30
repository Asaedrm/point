part of 'business_views.dart';

class _ForecastPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  final int days;
  const _ForecastPage(this.db, this.save, {this.days = 7});
  @override
  State<_ForecastPage> createState() => _ForecastState();
}

class _ForecastState extends State<_ForecastPage> {
  Store get db => widget.db;
  late int days = widget.days;
  int revision = 0;
  final selected = <int, int>{};
  late String supplier = db.suppliers.first['name'];
  bool all = false;
  bool submitted = false;
  void project(int horizon) {
    days = horizon;
    revision++;
    selected.clear();
  }

  int amount(Forecast f) => selected[f.id] ?? f.suggested;
  List<RecordMap> draft(List<Forecast> records) => [
    for (final f in records)
      if (amount(f) > 0) purchaseLine(f.product, amount(f), f.product['cost']),
  ];

  Future<void> edit(Forecast f) async {
    final key = GlobalKey<FormState>();
    int qty = amount(f);
    final changed = await showSheetForm<int>(
      context,
      title: f.product['name'],
      builder: (ctx, _) => [
        _item(
          'Ventas netas en 14 días',
          displayQty(f.product, f.sold, pieces: true),
        ),
        _item(
          'Demanda a $days días',
          displayQty(f.product, f.demand, pieces: true),
        ),
        _item('Disponibles', displayQty(f.product, f.stock, pieces: true)),
        _item('En camino', displayQty(f.product, f.pending, pieces: true)),
        const Divider(height: 22),
        _item(
          'Compra sugerida',
          displayQty(f.product, f.suggested, pieces: true),
          strong: true,
        ),
        _gap,
        Form(
          key: key,
          child: TextFormField(
            keyboardType: TextInputType.number,
            initialValue: '$qty',
            decoration: InputDecoration(
              labelText: measured(f.product)
                  ? 'Cantidad en ${baseUnit(f.product)}'
                  : 'Unidades a pedir',
            ),
            validator: (s) => RegExp(r'^\d{1,6}$').hasMatch(s ?? '')
                ? null
                : 'Indica 0 a 999999 unidades.',
            onSaved: (s) => qty = int.parse(s!),
          ),
        ),
        _gap,
        FilledButton(
          onPressed: () {
            if (!key.currentState!.validate()) return;
            key.currentState!.save();
            Navigator.pop(ctx, qty);
          },
          child: const Text('Aplicar cantidad'),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx, 0),
          child: const Text('Omitir producto'),
        ),
      ],
    );
    if (changed != null && mounted) setState(() => selected[f.id] = changed);
  }

  Future<void> review(List<Forecast> records) async {
    final source = db.shop;
    final items = draft(records);
    if (items.isEmpty || submitted) return;
    if (db.suppliers.isEmpty) {
      final added = await _newSupplier(context, db, widget.save);
      if (!mounted || added == null) return;
      supplier = added;
    }
    final confirmed = await showSheetForm<bool>(
      context,
      title: 'Revisar compra',
      builder: (ctx, _) => [
        DropdownButtonFormField<String>(
          initialValue: supplier,
          isExpanded: true,
          decoration: const InputDecoration(labelText: 'Proveedor'),
          items: [
            for (final s in db.suppliers)
              DropdownMenuItem<String>(
                value: s['name'],
                child: Text(s['name'], overflow: TextOverflow.ellipsis),
              ),
          ],
          onChanged: (v) => supplier = v!,
        ),
        _gap,
        for (final l in items)
          _item("${displayQty(l, l['qty'])} × ${l['name']}", money(l['total'])),
        const Divider(height: 24),
        _item('Total estimado', money(total(items)), strong: true),
        _gap,
        Text(
          'Se guardará como pedido pendiente en Compras. El stock cambia al recibirlo.',
          style: context.note,
        ),
        _gap,
        FilledButton(
          onPressed: () => Navigator.pop(ctx, true),
          child: const Text('Crear pedido de compra'),
        ),
      ],
    );
    if (!mounted || confirmed != true || submitted) return;
    submitted = true;
    try {
      if (db.pos != null &&
          (!identical(source, db.shop) ||
              db.pos!.pending != 0 ||
              db.pos!.storageFailed)) {
        throw StateError(
          'Cambió la sucursal o hay movimientos pendientes. Actualiza y revisa el pedido.',
        );
      }
      db.placeOrder(supplier, items);
      widget.save();
      setState(() => project(days));
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text("Pedido #${db.orders.first['id']} creado"),
          action: SnackBarAction(
            label: 'Ver compras',
            onPressed: () {
              if (mounted) openPurchases();
            },
          ),
        ),
      );
    } on StateError catch (e) {
      _notify(context, e.message);
    } finally {
      submitted = false;
    }
  }

  Future<void> openPurchases() async {
    await Navigator.push(
      context,
      MaterialPageRoute<void>(builder: (_) => _Purchases(db, widget.save)),
    );
    if (mounted) setState(() => project(days));
  }

  @override
  Widget build(BuildContext context) => BranchReport<List<Forecast>>(
    db,
    (days, revision),
    () => db.fullForecast(days),
    (complete, notice) => projection(complete ?? db.forecast(days), notice),
  );

  Widget projection(List<Forecast> records, String? notice) {
    final visible = records
        .where((f) => all || f.suggested > 0 || amount(f) > 0)
        .toList();
    final items = draft(records);
    final units = items.fold<int>(0, (sum, l) => sum + (l['qty'] as int));
    return Scaffold(
      appBar: AppBar(
        title: const Text(forecastTitle),
        actions: [
          IconButton(
            onPressed: openPurchases,
            tooltip: 'Ver compras',
            icon: const Icon(Icons.local_shipping_outlined),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: ListView.builder(
                padding: const EdgeInsets.all(16),
                itemCount: visible.length + 1,
                itemBuilder: (_, i) {
                  if (i == 0) {
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (notice != null) ...[
                          Text(
                            'Pronóstico parcial. $notice',
                            style: bold(14, context.warning),
                          ),
                          TextButton(
                            onPressed: () => setState(() => revision++),
                            child: const Text('Actualizar pronóstico'),
                          ),
                        ] else if (records.length < db.products.length)
                          Text(
                            'Se muestran los 500 productos prioritarios de ${db.products.length}.',
                            style: context.note,
                          ),
                        Text('Días de cobertura', style: bold(16)),
                        const SizedBox(height: 6),
                        SegmentedButton<int>(
                          showSelectedIcon: false,
                          segments: [
                            for (final n in [7, 14, 30])
                              ButtonSegment(value: n, label: Text('$n días')),
                          ],
                          selected: {days},
                          onSelectionChanged: (v) =>
                              setState(() => project(v.first)),
                        ),
                        _gap,
                        _panel([
                          Text(
                            items.any(measured)
                                ? '${items.length} productos'
                                : '$units unidades',
                            style: bold(26),
                          ),
                          Text(
                            '${items.length} productos · ${money(total(items))} de compra',
                            style: bold(15),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            'Se proyectan las ventas netas de 14 días y se descuentan las existencias vigentes y las compras pendientes.',
                            style: context.note,
                          ),
                        ]),
                        Wrap(
                          alignment: WrapAlignment.spaceBetween,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            FilterChip(
                              label: const Text('Ver todos'),
                              selected: all,
                              onSelected: (v) => setState(() => all = v),
                            ),
                            TextButton(
                              onPressed: notice != null
                                  ? null
                                  : () => setState(() {
                                      if (items.isNotEmpty) {
                                        for (final f in records) {
                                          selected[f.id] = 0;
                                        }
                                      } else {
                                        selected.clear();
                                      }
                                    }),
                              child: Text(
                                items.isEmpty
                                    ? 'Usar sugerencias'
                                    : 'Omitir todos',
                              ),
                            ),
                          ],
                        ),
                        if (visible.isEmpty)
                          Text(
                            'La cobertura prevista está completa. Revisa los pedidos en Compras.',
                            style: context.note,
                          ),
                      ],
                    );
                  }
                  final f = visible[i - 1];
                  final qty = amount(f);
                  final coverage = f.demand == 0
                      ? 1.0
                      : ((f.stock + f.pending) / f.demand).clamp(0.0, 1.0);
                  return Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: Material(
                      color: context.surface,
                      clipBehavior: Clip.antiAlias,
                      borderRadius: BorderRadius.circular(16),
                      child: InkWell(
                        onTap: notice == null ? () => edit(f) : null,
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Row(
                                children: [
                                  thumbnail(f.product),
                                  const SizedBox(width: 10),
                                  Expanded(
                                    child: Text(
                                      f.product['name'],
                                      style: bold(15),
                                    ),
                                  ),
                                  Checkbox(
                                    semanticLabel:
                                        'Incluir ${f.product['name']}',
                                    value: qty > 0,
                                    onChanged: notice != null
                                        ? null
                                        : (v) => setState(
                                            () => selected[f.id] = v == true
                                                ? (f.suggested > 0
                                                      ? f.suggested
                                                      : 1)
                                                : 0,
                                          ),
                                  ),
                                ],
                              ),
                              _item(
                                'Demanda prevista',
                                displayQty(f.product, f.demand, pieces: true),
                              ),
                              LinearProgressIndicator(
                                value: coverage,
                                backgroundColor: context.pale,
                                minHeight: 6,
                                borderRadius: BorderRadius.circular(5),
                                semanticsLabel: 'Cobertura sin nuevas compras',
                              ),
                              const SizedBox(height: 8),
                              Text(
                                '${displayQty(f.product, f.stock)} disponibles · ${displayQty(f.product, f.pending)} en camino',
                                style: context.note,
                              ),
                              _item(
                                qty > 0
                                    ? 'Pedir ${displayQty(f.product, qty, pieces: true)}'
                                    : 'Omitido',
                                money(
                                  lineAmount(f.product, qty, f.product['cost']),
                                ),
                                color: qty > 0 ? context.accent : context.muted,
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
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
              child: FilledButton(
                onPressed: items.isEmpty || notice != null
                    ? null
                    : () => review(records),
                child: Text('Revisar compra · ${money(total(items))}'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _AdvisorPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const _AdvisorPage(this.db, this.save);
  @override
  State<_AdvisorPage> createState() => _AdvisorState();
}

class _AdvisorState extends State<_AdvisorPage> {
  Store get db => widget.db;
  final question = TextEditingController();
  final scroll = ScrollController();
  Answer? answer;
  String request = '';
  @override
  void dispose() {
    question.dispose();
    scroll.dispose();
    super.dispose();
  }

  void ask(String value) {
    if (value.trim().isEmpty) return;
    FocusScope.of(context).unfocus();
    setState(() {
      request = value.trim();
      answer = db.askBusiness(request);
      question.clear();
    });
    if (scroll.hasClients) scroll.jumpTo(0);
  }

  Future<void> action(String page) async {
    final next = switch (page) {
      pickupTitle => _PickupPage(db, widget.save),
      profitTitle => _Finances(
        db,
        widget.save,
        month: normalizeSearch(request).contains('mes'),
      ),
      lotTitle => LotsPage(db, save: widget.save),
      'Modo propietario' => _OwnerPage(db, widget.save),
      'Apartados' => LayawaysPage(db, save: widget.save),
      _ => _ForecastPage(
        db,
        widget.save,
        days: request.contains('30')
            ? 30
            : request.contains('14')
            ? 14
            : 7,
      ),
    };
    await Navigator.push(
      context,
      MaterialPageRoute<void>(builder: (_) => next),
    );
    if (mounted) setState(() => answer = db.askBusiness(request));
  }

  @override
  Widget build(BuildContext context) {
    final result = answer;
    final samples = [
      '¿Cuánto gané este mes?',
      '¿Qué comprar para 7 días?',
      '¿Cuánto vendí hoy?',
      '¿Qué productos tienen stock bajo?',
      '¿Qué lotes van a vencer?',
      '¿Cuáles son los más vendidos?',
      '¿Qué tendencias hay en ventas?',
      '¿Qué pedidos están listos?',
      '¿Cuánto tengo por cobrar en apartados?',
      if (db.isOwner) '¿Qué sucursal vende más?',
    ];
    return Scaffold(
      appBar: AppBar(title: const Text('Asistente de negocio')),
      body: SafeArea(
        child: ListView(
          controller: scroll,
          padding: const EdgeInsets.all(16),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          children: [
            Text(db.shop['name'], style: bold(21)),
            if (db.truncated([
              'sales',
              'expenses',
              'gifts',
              'waste',
              'layaways',
            ]))
              Text(
                'Respuestas parciales basadas en el historial reciente del dispositivo.',
                style: bold(14, context.warning),
              ),
            Text(
              'IA simulada · Cálculos locales con datos de esta sucursal.',
              style: context.note,
            ),
            _gap,
            TextField(
              controller: question,
              textInputAction: TextInputAction.send,
              maxLength: 160,
              decoration: InputDecoration(
                labelText: 'Pregunta por tu negocio',
                suffixIcon: IconButton(
                  onPressed: () => ask(question.text),
                  tooltip: 'Consultar',
                  icon: Icon(Icons.arrow_forward, color: context.accent),
                ),
              ),
              onSubmitted: ask,
            ),
            if (result != null) ...[
              _panel([
                Text(request, style: context.note),
                const SizedBox(height: 8),
                Semantics(
                  liveRegion: true,
                  child: Text(result.title, style: bold(21)),
                ),
                const SizedBox(height: 8),
                Text(result.detail),
                if (result.action != null) ...[
                  _gap,
                  OutlinedButton(
                    onPressed: () => action(result.action!),
                    child: Text('Abrir ${result.action}'),
                  ),
                ],
              ]),
              _gap,
            ],
            Text('Preguntas frecuentes', style: bold(16)),
            for (final q in samples)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(q, style: bold(15, context.accent)),
                trailing: const Icon(Icons.chevron_right, size: 18),
                onTap: () => ask(q),
              ),
          ],
        ),
      ),
    );
  }
}
