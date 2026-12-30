import 'package:material_ui/material_ui.dart';

import 'catalog_csv.dart' show counterMoney;
import 'counter_common.dart';
import 'counter_printer.dart';
import 'point_sheet.dart';
import 'scan_view.dart';
import 'shared_screen.dart';
import 'store.dart';
import 'team.dart';
import 'theme.dart';

String _pesos(int? value) =>
    value == null || value == 0 ? '' : (value / 100).toStringAsFixed(2);
int? _whole(String raw) =>
    RegExp(r'^\d{1,6}$').hasMatch(raw) ? int.tryParse(raw) : null;
Widget _field(
  String label,
  String start,
  ValueChanged<String> change, {
  bool cash = false,
  bool number = false,
  int? length,
  bool auto = false,
}) => Padding(
  padding: const EdgeInsets.only(bottom: 12),
  child: TextFormField(
    initialValue: start,
    maxLength: length,
    autofocus: auto,
    selectAllOnFocus: true,
    autocorrect: false,
    keyboardType: number || cash
        ? TextInputType.numberWithOptions(decimal: cash)
        : TextInputType.text,
    decoration: InputDecoration(
      labelText: label,
      prefixText: cash ? r'$ ' : null,
    ),
    onChanged: change,
  ),
);

Future<bool> editPresentation(
  BuildContext context,
  Store db,
  RecordMap p,
) async {
  final id = p['id'], pack = db.packs[id], options = productPacks(p);
  RecordMap chosen =
      options.where((x) => x['code'] == pack?['code']).firstOrNull ??
      options.first;
  String count = "${pack?['count'] ?? 0}", loose = '${db.loose(id)}';
  return await showSheetForm<bool>(
        context,
        title: 'Piezas y paquetes',
        builder: (ctx, refresh) {
          final n = _whole(count), q = _whole(loose);
          final int all = (n ?? 0) * (chosen['size'] as int) + (q ?? 0);
          final available = db.available(p);
          final price = db.cartLine(p, all)['price'];
          final valid =
              n != null &&
              q != null &&
              all > 0 &&
              all <= available &&
              all <= 999999 &&
              !db.discounts.containsKey(id);
          return [
            Text(p['name'], style: bold(18)),
            Text('Disponible · $available piezas'),
            for (final option in options)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(
                  chosen == option
                      ? Icons.radio_button_checked
                      : Icons.radio_button_off,
                ),
                title: Text("${option['name']} · ${option['size']} uds."),
                subtitle: Text(money(option['price'])),
                onTap: () => refresh(() => chosen = option),
              ),
            _field(
              'Paquetes',
              count,
              (v) => refresh(() => count = v),
              number: true,
              auto: true,
            ),
            _field(
              'Piezas sueltas',
              loose,
              (v) => refresh(() => loose = v),
              number: true,
            ),
            if (valid)
              Text(
                '$all piezas · ${money(n * chosen['price'] + q * price)}',
                style: bold(20, ctx.accent),
              )
            else
              Text(
                db.discounts.containsKey(id)
                    ? 'Quita el descuento manual para usar paquetes.'
                    : 'Indica ambas cantidades sin rebasar existencias.',
                style: ctx.alertText,
              ),
            counterGap,
            FilledButton(
              onPressed: valid
                  ? () {
                      db.choosePack(p, chosen, n, pieces: q);
                      Navigator.pop(ctx, true);
                    }
                  : null,
              child: const Text('Actualizar ticket'),
            ),
          ];
        },
      ) ??
      false;
}

class RetailProducts extends StatefulWidget {
  final Store db;
  const RetailProducts(this.db, {super.key});
  @override
  State<RetailProducts> createState() => _RetailProductsState();
}

class _RetailProductsState extends State<RetailProducts> {
  Store get db => widget.db;
  String query = '';
  @override
  Widget build(BuildContext context) {
    final products = db.products
        .where(
          (p) => [
            p['name'],
            p['code'],
            retailOf(p)['plu'],
            ...productPacks(p).map((x) => x['code']),
          ].any((x) => x != null && x.toString().toLowerCase().contains(query)),
        )
        .toList();
    return Scaffold(
      appBar: AppBar(title: const Text('Presentaciones')),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: Column(
              children: [
                Padding(
                  padding: const EdgeInsets.all(16),
                  child: TextField(
                    decoration: const InputDecoration(
                      labelText: 'Producto, código o PLU',
                      prefixIcon: Icon(Icons.search),
                    ),
                    onChanged: (v) =>
                        setState(() => query = v.trim().toLowerCase()),
                  ),
                ),
                Expanded(
                  child: ListView.builder(
                    itemCount: products.length,
                    itemBuilder: (ctx, i) {
                      final p = products[i], r = retailOf(p);
                      final details = [
                        if (productPacks(p).isNotEmpty)
                          "${productPacks(p).length} presentaciones",
                        if ((r['wholesaleQty'] ?? 0) > 0)
                          "Mayoreo desde ${r['wholesaleQty']}",
                        if (depositFor(p) > 0)
                          'Depósito ${money(depositFor(p))}',
                        if ((r['plu'] ?? '') != '') "PLU ${r['plu']}",
                        if ((r['minMargin'] ?? 0) > 0)
                          "Margen mínimo ${r['minMargin']} %",
                      ];
                      return ListTile(
                        title: Text(p['name']),
                        subtitle: Text(
                          details.isEmpty
                              ? (measured(p)
                                    ? 'Báscula y margen'
                                    : 'Paquetes, mayoreo y envases')
                              : details.join(' · '),
                        ),
                        trailing: const Icon(Icons.chevron_right),
                        onTap: () async {
                          await Navigator.push(
                            ctx,
                            MaterialPageRoute<void>(
                              builder: (_) => _Configure(db, p),
                            ),
                          );
                          if (mounted) setState(() {});
                        },
                      );
                    },
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _Configure extends StatefulWidget {
  final Store db;
  final RecordMap product;
  const _Configure(this.db, this.product);
  @override
  State<_Configure> createState() => _ConfigureState();
}

class _ConfigureState extends State<_Configure> {
  RecordMap get p => widget.product;
  RecordMap get r => retailOf(p);
  late final entries = List<RecordMap>.of(productPacks(p));
  late String margin = "${r['minMargin'] ?? 0}",
      qty = (r['wholesaleQty'] ?? 0) == 0 ? '' : "${r['wholesaleQty']}",
      price = _pesos(r['wholesalePrice']),
      deposit = _pesos(r['deposit']),
      plu = r['plu'] ?? '';
  String? error;
  bool busy = false;
  Future<void> pack([RecordMap? item]) async {
    String name = item?['name'] ?? '',
        code = item?['code'] ?? '',
        size = item == null ? '' : "${item['size']}",
        price = _pesos(item?['price']);
    final result = await showSheetForm<RecordMap>(
      context,
      title: 'Presentación',
      builder: (ctx, refresh) {
        final n = _whole(size) ?? 0, v = counterMoney(price) ?? 0;
        final invalid =
            code.trim().isEmpty || name.trim().isEmpty || n < 2 || v < n;
        final duplicate =
            !invalid &&
            lookupProduct([
                  ...entries.where((x) => x != item),
                  for (final x in widget.db.allProducts) ...[
                    x,
                    if (x['id'] != p['id']) ...productPacks(x),
                  ],
                ], code.trim()) !=
                null;
        return [
          _field(
            'Nombre, p. ej. Paquete de 6',
            name,
            (s) => refresh(() => name = s),
            length: 40,
          ),
          _field(
            'Código de barras del paquete',
            code,
            (s) => refresh(() => code = s),
            length: 80,
          ),
          _field(
            'Piezas por paquete',
            size,
            (s) => refresh(() => size = s),
            number: true,
          ),
          _field(
            'Precio del paquete',
            price,
            (s) => refresh(() => price = s),
            cash: true,
          ),
          if (duplicate)
            Text('Código ocupado. Prueba con otro.', style: ctx.alertText),
          if (n >= 2 && price.isNotEmpty && v < n)
            Text('Usa al menos un centavo por pieza.', style: ctx.alertText),
          FilledButton(
            onPressed: invalid || duplicate
                ? null
                : () => Navigator.pop(ctx, <String, dynamic>{
                    'code': code.trim(),
                    'name': name.trim(),
                    'size': n,
                    'price': v,
                  }),
            child: const Text('Agregar a la configuración'),
          ),
        ];
      },
    );
    if (!mounted || result == null) return;
    setState(() {
      if (item == null) {
        entries.add(result);
      } else {
        entries[entries.indexOf(item)] = result;
      }
    });
  }

  Future<void> save() async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final min = _whole(margin.isEmpty ? '0' : margin),
          n = _whole(qty.isEmpty ? '0' : qty),
          special = counterMoney(price.isEmpty ? '0' : price),
          fee = counterMoney(deposit.isEmpty ? '0' : deposit);
      if (min == null || min > 99) {
        throw StateError('Elige un margen de 0 a 99 %.');
      }
      if (n == null ||
          special == null ||
          n == 1 ||
          (n > 0) != (special > 0) ||
          special > p['price']) {
        throw StateError(
          'Indica desde cuántas piezas (mínimo 2) y un precio que no supere al normal.',
        );
      }
      if (fee == null) throw StateError('Revisa el importe por envase.');
      if (plu.trim().isNotEmpty && !RegExp(r'^\d{5}$').hasMatch(plu.trim())) {
        throw StateError('Indica un PLU de 5 dígitos.');
      }
      final int cost = p['cost'] ?? 0;
      if (!marginOK(p['price'], cost, min) ||
          special > 0 && !marginOK(special, cost, min) ||
          entries.any(
            (e) => !marginOK(e['price'], cost * (e['size'] as int), min),
          )) {
        throw StateError(
          'Algún precio no cubre el costo con el margen mínimo.',
        );
      }
      await widget.db.pos!.stockChange('retail', {
        'action': 'configure',
        'id': p['id'],
        'version': p['version'],
        'retail': {
          'packs': entries,
          'minMargin': min,
          'wholesaleQty': n,
          'wholesalePrice': special,
          'deposit': fee,
          'plu': plu.trim(),
        },
      });
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (!mounted) return;
      if (widget.db.pos?.continuityDraft != null) {
        Navigator.of(context).popUntil((r) => r.isFirst);
        return;
      }
      error = counterError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !busy,
    child: Scaffold(
      appBar: AppBar(title: Text(p['name'])),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Text(
                  "Precio ${money(p['price'])}${perUnit(p)} · Costo ${money(p['cost'] ?? 0)}${perUnit(p)}",
                  style: bold(16),
                ),
                counterGap,
                if (!measured(p)) ...[
                  Text('Paquetes', style: bold(18)),
                  const Text(
                    'Todos descuentan piezas de las mismas existencias. Usa un código distinto para cada presentación.',
                  ),
                  for (final e in entries)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text("${e['name']} · ${money(e['price'])}"),
                      subtitle: Text("${e['size']} piezas · ${e['code']}"),
                      onTap: () => pack(e),
                      trailing: IconButton(
                        icon: const Icon(Icons.delete_outline),
                        tooltip: 'Quitar paquete',
                        onPressed: () => setState(() => entries.remove(e)),
                      ),
                    ),
                  if (entries.length < 12)
                    OutlinedButton.icon(
                      onPressed: busy ? null : pack,
                      icon: const Icon(Icons.add),
                      label: const Text('Nuevo paquete'),
                    ),
                  counterGap,
                  Text('Mayoreo', style: bold(18)),
                  const Text(
                    'Cuenta todas las piezas. A las sueltas se les aplica el mejor precio entre mayoreo y promoción.',
                  ),
                  counterGap,
                  _field(
                    'A partir de cuántas piezas',
                    qty,
                    (s) => qty = s,
                    number: true,
                  ),
                  _field(
                    'Precio por pieza al mayoreo',
                    price,
                    (s) => price = s,
                    cash: true,
                  ),
                  _field(
                    'Depósito por envase retornable',
                    deposit,
                    (s) => deposit = s,
                    cash: true,
                  ),
                ] else ...[
                  const Text(
                    'Etiqueta EAN-13 de báscula. Prefijo 20 para gramos o ml y 21 para centavos. Después, PLU, cinco dígitos de cantidad y dígito verificador.',
                  ),
                  counterGap,
                  _field(
                    'PLU de la báscula (5 dígitos)',
                    plu,
                    (s) => plu = s,
                    number: true,
                  ),
                ],
                _field(
                  'Margen mínimo sobre venta (%)',
                  margin,
                  (s) => margin = s,
                  number: true,
                ),
                Text(
                  'Con 0 % se desactiva la protección. Guarda con internet y el ticket vacío.',
                  style: context.note,
                ),
                if (error != null) Text(error!, style: context.alertText),
                counterGap,
                FilledButton(
                  onPressed: busy ? null : save,
                  child: Text(busy ? 'Guardando…' : 'Guardar configuración'),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

class ContainerCheckout extends StatefulWidget {
  final Store db;
  final ValueChanged<List<RecordMap>> next;
  const ContainerCheckout(this.db, this.next, {super.key});
  @override
  State<ContainerCheckout> createState() => _ContainerCheckoutState();
}

class _ContainerCheckoutState extends State<ContainerCheckout> {
  Store get db => widget.db;
  final counts = <int, (String, String)>{};
  @override
  Widget build(BuildContext context) {
    final items = db.lines.where((e) => depositFor(db.find(e['id'])) > 0);
    final entries = <RecordMap>[];
    Widget entry(RecordMap item) {
      final int id = item['id'],
          qty = item['qty'],
          charge = depositFor(db.find(id));
      final (r, d) = counts[id] ?? ('', '');
      final back = _whole(r), deposit = _whole(d);
      final ok = back != null && deposit != null && back + deposit <= qty;
      void choose(int a, int b) => setState(() => counts[id] = ('$a', '$b'));
      if (ok) {
        entries.add({
          'id': id,
          'deposit': charge,
          'returned': back,
          'paid': deposit,
        });
      }
      return counterCard([
        Text("${item['name']} · $qty envases", style: bold(17)),
        Text('Depósito de ${money(charge)} por envase.'),
        counterGap,
        Wrap(
          spacing: 6,
          children: [
            ActionChip(
              label: const Text('Entregó todos'),
              onPressed: () => choose(qty, 0),
            ),
            ActionChip(
              label: const Text('Deja depósito'),
              onPressed: () => choose(0, qty),
            ),
            ActionChip(
              label: const Text('Quedan pendientes'),
              onPressed: () => choose(0, 0),
            ),
          ],
        ),
        counterGap,
        Text('O escribe las cantidades', style: context.note),
        counterGap,
        _CountInput(
          label: 'Entregados',
          value: r,
          onChange: (v) => setState(() => counts[id] = (v, d)),
        ),
        _CountInput(
          label: 'Con depósito',
          value: d,
          onChange: (v) => setState(() => counts[id] = (r, v)),
        ),
        if (ok)
          Text(
            '${qty - back - deposit} pendientes · ${money(deposit * charge)} en depósito',
            style: bold(15, context.accent),
          )
        else if (counts.containsKey(id))
          Text(
            'Las cantidades deben sumar $qty o menos.',
            style: context.alertText,
          ),
      ]);
    }

    final widgets = [for (final e in items) entry(e)];
    return PointSheet(
      title: 'Envases retornables',
      children: [
        const Text(
          'El depósito se recibe en efectivo y se devuelve con el envase. El cliente debe conservar el ticket.',
        ),
        counterGap,
        ...widgets,
        counterMetric('Mercancía', total(db.lines)),
        counterMetric('Depósito adicional', containerTotal(entries)),
        counterGap,
        FilledButton(
          onPressed: entries.length == widgets.length
              ? () => widget.next(entries)
              : null,
          child: const Text('Continuar al cobro'),
        ),
      ],
    );
  }
}

class _CountInput extends StatefulWidget {
  final String label, value;
  final ValueChanged<String> onChange;
  const _CountInput({
    required this.label,
    required this.value,
    required this.onChange,
  });
  @override
  State<_CountInput> createState() => _CountState();
}

class _CountState extends State<_CountInput> {
  late final field = TextEditingController(text: widget.value);
  @override
  void didUpdateWidget(_CountInput old) {
    super.didUpdateWidget(old);
    if (field.text != widget.value) field.text = widget.value;
  }

  @override
  void dispose() {
    field.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextField(
      controller: field,
      selectAllOnFocus: true,
      keyboardType: TextInputType.number,
      decoration: InputDecoration(labelText: widget.label),
      onChanged: widget.onChange,
    ),
  );
}

Future<void> containerProof(
  BuildContext context,
  Store db,
  RecordMap receipt,
) async {
  final refund = receipt['refund'] as int;
  final lines = <String>[
    "Comprobante #${receipt['id']} · Ticket #${receipt['ticket']}",
    "${receipt['name']} · ${receipt['paid'] + receipt['pending']} envases",
    "Reembolso en efectivo ${money(refund)}",
    "${date(receipt['at'])} · ${receipt['box']}",
  ];
  await showSheetForm<void>(
    context,
    title: 'Envases recibidos',
    builder: (ctx, refresh) => [
      for (final line in lines) Text(line),
      counterGap,
      printerControl(db, title: 'Devolución de envases', lines: lines),
      FilledButton(
        onPressed: () => Navigator.pop(ctx),
        child: const Text('Listo'),
      ),
    ],
  );
}

class ReturnContainers extends StatefulWidget {
  final Store db;
  final String? ref;
  const ReturnContainers(this.db, {this.ref, super.key});
  @override
  State<ReturnContainers> createState() => _ReturnContainersState();
}

class _ReturnContainersState extends State<ReturnContainers> {
  Store get db => widget.db;
  bool busy = false;
  String? error;
  RecordMap? report;
  late final code = TextEditingController(text: widget.ref ?? '');
  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    code.dispose();
    super.dispose();
  }

  Future<void> scan() async {
    final result = await Navigator.push<String>(
      context,
      MaterialPageRoute(
        builder: (ctx) => Scaffold(
          appBar: AppBar(title: const Text('Escanear ticket')),
          body: ScanView(
            acceptReceipt: true,
            qr: true,
            hint: 'Apunta al QR del ticket',
            onRead: (v) {
              if (isReceipt(v) && ModalRoute.isCurrentOf(ctx) == true) {
                Navigator.pop(ctx, v);
              }
            },
          ),
        ),
      ),
    );
    if (result != null && mounted) {
      code.text = result;
      await load();
    }
  }

  Future<void> load({RecordMap? change}) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (change != null) {
        final receipt = await db.pos!.stockChange('retail', change);
        if (!mounted) return;
        setState(() {
          report = null;
          busy = false;
        });
        await containerProof(context, db, receipt);
        if (!mounted) return;
        setState(() => busy = true);
      }
      final ref = code.text.trim().toUpperCase();
      if (ref.isNotEmpty && !isReceipt(ref)) {
        throw StateError(
          'Indica la referencia completa del ticket o escanea el QR.',
        );
      }
      report = await db.pos!.stockList('retail', {
        if (ref.isNotEmpty) 'ref': ref,
      });
    } catch (e) {
      if (mounted && db.pos?.continuityDraft != null) {
        Navigator.of(context).popUntil((r) => r.isFirst);
        return;
      }
      report = null;
      error = counterError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> edit(RecordMap row) async {
    final allowed = db.can('refunds');
    String incoming = "${row['pending']}",
        paid = allowed ? "${row['paid']}" : '0';
    final values = await showSheetForm<RecordMap>(
      context,
      title: 'Recibir envases',
      builder: (ctx, refresh) {
        final d = _whole(paid), n = _whole(incoming);
        final ok =
            n != null &&
            d != null &&
            n + d > 0 &&
            n <= row['pending'] &&
            d <= row['paid'];
        return [
          Text("Ticket #${row['ticket']} · ${row['name']}", style: bold(17)),
          counterGap,
          if (row['pending'] > 0)
            _field(
              "Sin depósito (hasta ${row['pending']})",
              incoming,
              (v) => refresh(() => incoming = v),
              number: true,
            ),
          if (row['paid'] > 0 && allowed)
            _field(
              "Con depósito (hasta ${row['paid']})",
              paid,
              (v) => refresh(() => paid = v),
              number: true,
            ),
          if (!allowed && row['paid'] > 0)
            const Text(
              'Necesitas permiso de devoluciones para entregar efectivo.',
            ),
          if (ok)
            counterMetric('Devolver en efectivo', d * (row['deposit'] as int)),
          const Text(
            'Recibe los envases y verifica el folio. Entrega el efectivo solo después de confirmar el movimiento.',
          ),
          counterGap,
          FilledButton(
            onPressed: ok
                ? () => Navigator.pop(ctx, <String, dynamic>{
                    'action': 'return',
                    'ref': row['ref'],
                    'id': row['id'],
                    'version': row['version'],
                    'paid': d,
                    'pending': n,
                  })
                : null,
            child: const Text('Confirmar recepción'),
          ),
        ];
      },
    );
    if (!mounted || values == null) return;
    if (values['paid'] > 0 &&
        !await confirmOperator(context, db, 'Autorizar reembolso de envases')) {
      return;
    }
    if (mounted) await load(change: values);
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !busy,
    child: Scaffold(
      appBar: AppBar(title: const Text('Envases')),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: busy
                ? const Center(child: CircularProgressIndicator())
                : ListView(
                    padding: const EdgeInsets.all(16),
                    children: [
                      TextField(
                        controller: code,
                        textInputAction: TextInputAction.search,
                        onSubmitted: (_) => load(),
                        decoration: InputDecoration(
                          labelText: 'Referencia del ticket',
                          suffixIcon: IconButton(
                            onPressed: scan,
                            tooltip: 'Escanear ticket',
                            icon: const Icon(Icons.qr_code_scanner),
                          ),
                        ),
                      ),
                      Wrap(
                        spacing: 10,
                        children: [
                          TextButton(
                            onPressed: load,
                            child: const Text('Consultar ticket'),
                          ),
                          TextButton(
                            onPressed: () {
                              code.clear();
                              load();
                            },
                            child: const Text('Ver todos'),
                          ),
                        ],
                      ),
                      if (error != null) Text(error!, style: context.alertText),
                      if (report != null) ...[
                        counterMetric(
                          'Depósitos por devolver',
                          report!['liability'],
                        ),
                        Text(
                          "${report!['pending']} envases pendientes sin depósito",
                        ),
                        const Text(
                          'Un reembolso de mercancía no liquida depósitos. Registra los envases por separado.',
                        ),
                        counterGap,
                        if (report!['containers'].isEmpty)
                          const Text('Sin envases por recibir.'),
                        for (final row in rows(report!['containers']))
                          counterCard([
                            Text(
                              "Ticket #${row['ticket']} · ${row['name']}",
                              style: bold(17),
                            ),
                            Text(date(row['at']), style: context.note),
                            Text(
                              "${row['paid']} con depósito de ${money(row['deposit'])} · ${row['pending']} pendientes",
                            ),
                            OutlinedButton(
                              onPressed: db.open ? () => edit(row) : null,
                              child: Text(
                                db.open
                                    ? 'Recibir envases'
                                    : 'Abre la caja para recibir',
                              ),
                            ),
                          ]),
                      ],
                    ],
                  ),
          ),
        ),
      ),
    ),
  );
}
