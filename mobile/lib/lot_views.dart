part of 'stock_tools.dart';

class LotsPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const LotsPage(this.db, {super.key, required this.save});
  @override
  State<LotsPage> createState() => _LotsPageState();
}

class _LotsPageState extends State<LotsPage> {
  Store get db => widget.db;
  bool losses = false;

  Future<void> assign() async {
    final p = await chooseStockProduct(context, db);
    if (!mounted || p == null) return;
    final int free = p['stock'] - db.tracked(p);
    if (free <= 0) {
      _notice(context, 'No quedan unidades sin asignar a un lote.');
      return;
    }
    var code = '', qty = '';
    var expires = afterDays(7);
    String? error;
    final created = await _sheet<bool>(
      context,
      (ctx, refresh) => [
        Text('Asignar lote', style: bold(21)),
        Text("${p['name']} · $free uds. sin lote", style: _hint),
        _gap,
        TextFormField(
          textCapitalization: TextCapitalization.characters,
          decoration: const InputDecoration(labelText: 'Código de lote'),
          onChanged: (v) => code = v,
        ),
        _gap,
        _number('Unidades del stock actual', qty, (v) => qty = v),
        _datePicker(
          ctx,
          'Caducidad',
          expires,
          (v) => refresh(() => expires = v),
          past: true,
        ),
        if (expires.isBefore(today()))
          const Text(
            'El lote ya venció. Se bloquearán estas unidades para la venta.',
            style: _warning,
          ),
        if (error != null) Text(error!, style: _warning),
        _gap,
        FilledButton(
          onPressed: () {
            try {
              db.assignLot(p, code, _quantity(qty), expires);
              Navigator.pop(ctx, true);
            } on StateError catch (e) {
              refresh(() => error = e.message);
            }
          },
          child: const Text('Guardar lote'),
        ),
      ],
    );
    if (created != true || !mounted) return;
    setState(() => losses = false);
    widget.save();
    _notice(context, 'Lote asignado sin agregar existencias.');
  }

  Future<void> loss([RecordMap? lot]) async {
    final p = lot == null
        ? await chooseStockProduct(context, db)
        : db.find(lot['product']);
    if (!mounted || p == null) return;
    final from = db.lots
        .where((l) => l['product'] == p['id'] && l['qty'] > 0)
        .toList();
    final int free = p['stock'] - db.tracked(p);
    if (from.isEmpty && free == 0) {
      _notice(context, 'El producto no tiene existencias.');
      return;
    }
    RecordMap? selected = lot ?? (free == 0 ? from.first : null);
    var qty = '1', reason = '';
    String? error;
    final created = await _sheet<bool>(context, (ctx, refresh) {
      final int cost = selected?['cost'] ?? p['cost'];
      final int max = selected?['qty'] ?? free;
      return [
        Text('Registrar merma', style: bold(21)),
        Text(p['name'], style: _hint),
        _gap,
        if (from.isNotEmpty)
          DropdownButtonFormField<int>(
            isExpanded: true,
            initialValue: selected?['id'] ?? 0,
            decoration: const InputDecoration(labelText: 'Origen'),
            items: [
              if (free > 0)
                DropdownMenuItem(
                  value: 0,
                  child: Text('Sin lote · $free uds.'),
                ),
              for (final batch in from)
                DropdownMenuItem(
                  value: batch['id'],
                  child: Text(
                    "${batch['code']} · ${batch['qty']} uds.",
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
            ],
            onChanged: (id) => refresh(
              () => selected = from.where((l) => l['id'] == id).firstOrNull,
            ),
          )
        else
          Text('Sin lote · $max uds.', style: bold(15)),
        _gap,
        _number('Unidades a descontar', qty, (v) => refresh(() => qty = v)),
        _gap,
        TextFormField(
          onChanged: (v) => reason = v,
          decoration: const InputDecoration(
            labelText: 'Motivo de la merma',
            hintText: 'Caducidad, daño o extravío',
          ),
          maxLength: 120,
        ),
        _pair('Pérdida a costo', money(_quantity(qty) * cost), color: orange),
        if (error != null) Text(error!, style: _warning),
        _gap,
        FilledButton(
          onPressed: () {
            try {
              db.recordLoss(p, _quantity(qty), reason, lot: selected);
              Navigator.pop(ctx, true);
            } on StateError catch (e) {
              refresh(() => error = e.message);
            }
          },
          child: const Text('Confirmar merma'),
        ),
      ];
    });
    if (created != true || !mounted) return;
    setState(() => losses = true);
    widget.save();
    _notice(context, 'Merma registrada en inventario y rentabilidad.');
  }

  Widget batch(RecordMap lot) {
    final p = db.find(lot['product']);
    final expires = _at(lot['expires']);
    final overdue = expires.isBefore(today());
    final soon = !expires.isAfter(afterDays(7));
    final status = overdue
        ? 'Vencido · venta bloqueada'
        : expires == today()
        ? 'Vence hoy'
        : soon
        ? 'Por vencer'
        : 'Vigente';
    return _panel([
      Row(
        children: [
          thumbnail(p),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(p['name'], style: bold(16)),
                Text("Lote ${lot['code']} · ${lot['qty']} uds.", style: _hint),
              ],
            ),
          ),
        ],
      ),
      _gap,
      Text(
        status,
        style: bold(
          15,
          overdue
              ? _warning.color!
              : soon
              ? orange
              : blue,
        ),
      ),
      Wrap(
        alignment: WrapAlignment.spaceBetween,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text(_day(expires), style: _hint),
          TextButton(
            onPressed: () => loss(lot),
            child: const Text('Registrar merma'),
          ),
        ],
      ),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final current = db.lots.where((l) => l['qty'] > 0).toList()
      ..sort((a, b) => a['expires'].compareTo(b['expires']));
    final blocked = current
        .where((l) => l['expires'] < today().millisecondsSinceEpoch)
        .length;
    return Scaffold(
      appBar: AppBar(title: const Text('Lotes y mermas')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            SegmentedButton<bool>(
              segments: const [
                ButtonSegment(value: false, label: Text('Lotes')),
                ButtonSegment(value: true, label: Text('Mermas')),
              ],
              showSelectedIcon: false,
              selected: {losses},
              onSelectionChanged: (s) => setState(() => losses = s.first),
            ),
            _gap,
            if (losses) ...[
              FilledButton.icon(
                onPressed: loss,
                icon: const Icon(Icons.remove_circle_outline),
                label: const Text('Registrar merma'),
              ),
              _gap,
              _pair(
                'Pérdida acumulada',
                money(total(db.losses)),
                color: orange,
              ),
              _gap,
              if (db.losses.isEmpty)
                const Text('Aún no hay mermas en esta sucursal.', style: _hint),
              for (final loss in db.losses)
                _panel([
                  _pair(loss['name'], money(loss['total'])),
                  Text(
                    "${loss['qty']} uds. · ${loss['reason']}",
                    style: bold(15),
                  ),
                  Text(
                    "${loss['lot'] ?? 'Sin lote'} · ${date(loss['at'])}",
                    style: _hint,
                  ),
                ]),
            ] else ...[
              FilledButton.icon(
                onPressed: assign,
                icon: const Icon(Icons.add),
                label: const Text('Asignar lote'),
              ),
              _gap,
              _pair(
                'Lotes vencidos',
                '$blocked',
                color: blocked > 0 ? orange : muted,
              ),
              _pair(
                'Vencen en 7 días o antes',
                '${db.expiringLots.length - blocked}',
                color: blue,
              ),
              _gap,
              const Text(
                'Point vende primero los lotes que vencen antes y bloquea los caducados.',
                style: _hint,
              ),
              _gap,
              if (current.isEmpty)
                _panel([
                  Text('Sin lotes con existencias', style: bold(17)),
                  const Text(
                    'Asigna fechas a las unidades de tu inventario para recibir alertas.',
                    style: _hint,
                  ),
                ]),
              for (final lot in current) batch(lot),
            ],
          ],
        ),
      ),
    );
  }
}
