part of 'stock_tools.dart';

class LotsPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  final int? focusId;
  const LotsPage(this.db, {super.key, required this.save, this.focusId});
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
    final created = await showSheetForm<bool>(
      context,
      title: 'Asignar lote',
      builder: (ctx, refresh) => [
        Text(
          "${p['name']} · ${displayQty(p, free, pieces: true)} sin lote",
          style: context.note,
        ),
        _gap,
        TextFormField(
          textCapitalization: TextCapitalization.characters,
          decoration: const InputDecoration(labelText: 'Código de lote'),
          onChanged: (v) => code = v,
        ),
        _gap,
        _number(
          measured(p)
              ? 'Cantidad en ${baseUnit(p)}'
              : 'Unidades del stock actual',
          qty,
          (v) => qty = v,
        ),
        _datePicker(
          ctx,
          'Caducidad',
          expires,
          (v) => refresh(() => expires = v),
          past: true,
        ),
        if (expires.isBefore(today()))
          Text(
            'El lote ya venció. Se bloquearán estas unidades para la venta.',
            style: context.errorText,
          ),
        if (error != null) Text(error!, style: context.errorText),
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
    final created = await showSheetForm<bool>(
      context,
      title: 'Registrar merma',
      builder: (ctx, refresh) {
        final int cost = selected?['cost'] ?? p['cost'] ?? 0;
        final int max = selected?['qty'] ?? free;
        return [
          Text(p['name'], style: context.note),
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
                    child: Text(
                      'Sin lote · ${displayQty(p, free, pieces: true)}',
                    ),
                  ),
                for (final batch in from)
                  DropdownMenuItem(
                    value: batch['id'],
                    child: Text(
                      "${batch['code']} · ${displayQty(p, batch['qty'], pieces: true)}",
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (id) => refresh(
                () => selected = from.where((l) => l['id'] == id).firstOrNull,
              ),
            )
          else
            Text(
              'Sin lote · ${displayQty(p, max, pieces: true)}',
              style: bold(15),
            ),
          _gap,
          _number(
            measured(p)
                ? 'Descontar en ${baseUnit(p)}'
                : 'Unidades a descontar',
            qty,
            (v) => refresh(() => qty = v),
          ),
          _gap,
          TextFormField(
            onChanged: (v) => reason = v,
            decoration: const InputDecoration(
              labelText: 'Motivo de la merma',
              hintText: 'Caducidad, daño o extravío',
            ),
            maxLength: 120,
          ),
          if (db.can('finance'))
            _pair(
              'Pérdida a costo',
              money(lineAmount(p, _quantity(qty), cost)),
              color: context.warning,
            ),
          if (error != null) Text(error!, style: context.errorText),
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
      },
    );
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
                Text(
                  "Lote ${lot['code']} · ${displayQty(p, lot['qty'], pieces: true)}",
                  style: context.note,
                ),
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
              ? context.errorText.color!
              : soon
              ? context.warning
              : context.accent,
        ),
      ),
      Wrap(
        alignment: WrapAlignment.spaceBetween,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text(_day(expires), style: context.note),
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
      ..sort(
        (a, b) => a['id'] == b['id']
            ? 0
            : a['id'] == widget.focusId
            ? -1
            : b['id'] == widget.focusId
            ? 1
            : a['expires'].compareTo(b['expires']),
      );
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
              if (db.can('finance'))
                _pair(
                  'Pérdida acumulada',
                  money(total(db.losses)),
                  color: context.warning,
                ),
              _gap,
              if (db.losses.isEmpty)
                Text(
                  'Aún no hay mermas en esta sucursal.',
                  style: context.note,
                ),
              for (final loss in db.losses)
                _panel([
                  _pair(
                    loss['name'],
                    db.can('finance') ? money(loss['total']) : '',
                  ),
                  Text(
                    "${displayQty(loss, loss['qty'], pieces: true)} · ${loss['reason']}",
                    style: bold(15),
                  ),
                  Text(
                    "${loss['lot'] ?? 'Sin lote'} · ${date(loss['at'])}",
                    style: context.note,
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
                color: blocked > 0 ? context.warning : context.muted,
              ),
              _pair(
                'Vencen en 7 días o antes',
                '${db.expiringLots.length - blocked}',
                color: context.accent,
              ),
              _gap,
              Text(
                'Cobrario vende primero los lotes que vencen antes y bloquea los caducados.',
                style: context.note,
              ),
              _gap,
              if (current.isEmpty)
                _panel([
                  Text('Sin lotes con existencias', style: bold(17)),
                  Text(
                    'Asigna fechas a las unidades de tu inventario para recibir alertas.',
                    style: context.note,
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
