part of 'stock_tools.dart';

Future<RecordMap?> startLayaway(BuildContext context, Store db, int prefill) {
  final amount = total(db.lines);
  var due = afterDays(14);
  var input = prefill > 0 && prefill < amount
      ? (prefill / 100).toStringAsFixed(2)
      : '';
  String? error;
  return showSheetForm<RecordMap>(
    context,
    title: 'Apartar productos',
    builder: (ctx, refresh) {
      final deposit = _cents(input);
      return [
        Text(
          'Reserva el stock y conserva el precio de hoy. El folio sirve para abonar y recoger la compra.',
          style: context.note,
        ),
        _gap,
        _pair('Total', money(amount)),
        _gap,
        _number(
          'Anticipo en efectivo',
          input,
          (v) => refresh(() => input = v),
          currency: true,
        ),
        _datePicker(ctx, 'Entrega', due, (v) => refresh(() => due = v)),
        _pair(
          'Saldo pendiente',
          money(amount - deposit),
          color: context.accent,
        ),
        if (db.wallet != null)
          Text('El ticket llegará a Wallet al liquidar.', style: context.note),
        if (error != null) Text(error!, style: context.errorText),
        _gap,
        FilledButton(
          onPressed: () {
            if (deposit <= 0 || deposit >= amount) {
              refresh(
                () => error = 'Ingresa un anticipo positivo menor al total.',
              );
              return;
            }
            try {
              Navigator.pop(ctx, db.reserve(deposit, due));
            } on StateError catch (e) {
              refresh(() => error = e.message);
            }
          },
          child: const Text('Confirmar apartado'),
        ),
      ];
    },
  );
}

class LayawaysPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const LayawaysPage(this.db, {super.key, required this.save});
  @override
  State<LayawaysPage> createState() => _LayawaysPageState();
}

class _LayawaysPageState extends State<LayawaysPage> {
  Store get db => widget.db;
  bool closed = false;
  String query = '';

  Future<void> detail(RecordMap order) async {
    final active = order['status'] == 'Activo';
    final int balance = order['total'] - order['paid'];
    final expired = db.expiredReservation(order);
    final ticket = rows(db.shop['sales'])
        .where((s) => s['id'] == order['ticket'])
        .firstOrNull;
    final action = await showSheetForm<String>(
      context,
      title: "Apartado A${order['id']}",
      builder: (ctx, _) => [
        Text(
          "${order['status']} · Entrega ${_day(_at(order['due']))}",
          style: context.note,
        ),
        const Divider(height: 26),
        for (final l in rows(order['lines']))
          _pair("${displayQty(l, l['qty'])} × ${l['name']}", money(l['total'])),
        _pair('Total', money(order['total'])),
        const Divider(height: 26),
        for (final e in db.advances.reversed.where(
          (e) => e['layawayId'] == order['id'],
        )) ...[
          _pair(e['label'], money(e['total'])),
          Text("${date(e['at'])} · Caja 0${e['box'] + 1}", style: context.note),
        ],
        if (ticket != null) ...[
          _pair('Liquidación', money(ticket['total'] - ticket['deposit'])),
          Text(date(ticket['at']), style: context.note),
          _gap,
          FilledButton.icon(
            onPressed: () => showTicket(ctx, db, ticket),
            icon: const Icon(Icons.qr_code),
            label: Text("Ticket #${ticket['id']}"),
          ),
        ] else if (active) ...[
          const Divider(height: 26),
          _pair('Saldo pendiente', money(balance), color: context.accent),
          _gap,
          if (!db.open)
            Text('Abre la caja para continuar.', style: context.errorText),
          if (expired)
            Text(
              'Hay unidades vencidas. El encargado puede cancelar la reserva y registrar la merma.',
              style: context.errorText,
            ),
          if (db.open && !expired) ...[
            FilledButton(
              onPressed: () => Navigator.pop(ctx, 'Liquidar'),
              child: Text('Liquidar · ${money(balance)}'),
            ),
            if (balance > 1)
              OutlinedButton(
                onPressed: () => Navigator.pop(ctx, 'Abonar'),
                child: const Text('Registrar abono'),
              ),
          ],
          if (db.open && db.canManage)
            TextButton(
              onPressed: () => Navigator.pop(ctx, 'Cancelar'),
              child: Text('Cancelar apartado', style: context.errorText),
            ),
        ],
      ],
    );
    if (action == null || !mounted) return;
    final cancel = action == 'Cancelar';
    final settle = action == 'Liquidar';
    String? error;
    var input = '';
    final changed = await showSheetForm<bool>(
      context,
      title: "$action apartado A${order['id']}",
      builder: (ctx, refresh) => [
        if (cancel) ...[
          _pair('Reembolsar en efectivo', money(order['paid'])),
          Text(
            'Se devolverán las unidades a sus lotes y quedará registrado el reembolso.',
            style: context.note,
          ),
        ] else if (settle) ...[
          _pair('Recibir en efectivo', money(balance), color: context.accent),
          Text(
            'Confirma el pago del saldo para entregar los productos y generar el ticket.',
            style: context.note,
          ),
        ] else ...[
          _pair('Saldo actual', money(balance)),
          _gap,
          _number(
            'Abono en efectivo',
            input,
            (v) => refresh(() => input = v),
            currency: true,
          ),
          if (_cents(input) > 0 && _cents(input) < balance)
            _pair(
              'Nuevo saldo',
              money(balance - _cents(input)),
              color: context.accent,
            ),
        ],
        if (error != null) Text(error!, style: context.errorText),
        _gap,
        FilledButton(
          onPressed: () {
            try {
              if (cancel) {
                db.cancelLayaway(order);
              } else if (settle) {
                db.completeLayaway(order);
              } else {
                db.addAdvance(order, _cents(input));
              }
              Navigator.pop(ctx, true);
            } on StateError catch (e) {
              refresh(() => error = e.message);
            }
          },
          child: Text(
            cancel
                ? 'Confirmar reembolso'
                : settle
                ? 'Confirmar liquidación'
                : 'Confirmar abono',
          ),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Volver'),
        ),
      ],
    );
    if (!mounted || changed != true) return;
    widget.save();
    setState(() => closed = order['status'] != 'Activo');
    if (settle) {
      await detail(order);
    } else {
      _notice(
        context,
        cancel
            ? 'Apartado cancelado y anticipo reembolsado.'
            : "Saldo pendiente · ${money(order['total'] - order['paid'])}",
      );
    }
  }

  Widget summary(RecordMap order) {
    final int balance = order['total'] - order['paid'];
    final overdue = !closed && order['due'] < today().millisecondsSinceEpoch;
    final items = rows(order['lines']);
    return _panel([
      _pair(
        "Apartado A${order['id']}",
        overdue ? 'Entrega atrasada' : order['status'],
        color: overdue ? context.warning : context.accent,
      ),
      Text("Entrega ${_day(_at(order['due']))}", style: context.note),
      _gap,
      Text(
        items
            .map((l) => "${displayQty(l, l['qty'])} × ${l['name']}")
            .join(', '),
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: bold(15),
      ),
      _gap,
      if (!closed) ...[
        LinearProgressIndicator(
          value: order['paid'] / order['total'],
          color: context.accent,
          backgroundColor: context.pale,
          minHeight: 6,
          borderRadius: BorderRadius.circular(4),
        ),
        _pair('Abonado', money(order['paid'])),
        _pair('Saldo pendiente', money(balance), color: context.accent),
      ] else
        _pair(
          order['status'] == 'Liquidado' ? 'Total pagado' : 'Reembolsado',
          money(order['paid']),
        ),
      TextButton(
        onPressed: () => detail(order),
        child: Text(closed ? 'Ver detalle' : 'Abonar o liquidar'),
      ),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final list = db.layaways
        .where(
          (l) =>
              (l['status'] != 'Activo') == closed &&
              "A${l['id']}".contains(query),
        )
        .toList();
    if (!closed) list.sort((a, b) => a['due'].compareTo(b['due']));
    return Scaffold(
      appBar: AppBar(title: const Text('Apartados')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            SegmentedButton<bool>(
              segments: const [
                ButtonSegment(value: false, label: Text('Activos')),
                ButtonSegment(value: true, label: Text('Cerrados')),
              ],
              showSelectedIcon: false,
              selected: {closed},
              onSelectionChanged: (s) => setState(() => closed = s.first),
            ),
            _gap,
            TextField(
              decoration: const InputDecoration(
                labelText: 'Buscar folio',
                prefixIcon: Icon(Icons.search),
              ),
              onChanged: (v) => setState(() => query = v.trim().toUpperCase()),
            ),
            _gap,
            if (list.isEmpty)
              _panel([
                Text(
                  query.isNotEmpty
                      ? 'No se encontró el folio'
                      : closed
                      ? 'Sin apartados cerrados'
                      : 'Sin apartados activos',
                  style: bold(18),
                ),
                if (!closed && query.isEmpty)
                  Text(
                    'Agrega productos en Vender y elige Cobrar → Apartar para guardar el primer anticipo.',
                    style: context.note,
                  ),
              ]),
            for (final l in list) summary(l),
          ],
        ),
      ),
    );
  }
}
