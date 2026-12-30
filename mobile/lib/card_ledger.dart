part of 'business_views.dart';

class PointLedger extends StatefulWidget {
  final Store db;
  const PointLedger(this.db, {super.key});
  @override
  State<PointLedger> createState() => _PointLedgerState();
}

class _PointLedgerState extends State<PointLedger> {
  late final pos = widget.db.pos!;
  bool busy = false;
  String query = '', notice = '';
  List<RecordMap> list = [];
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([String message = '']) async {
    if (busy || !mounted) return;
    setState(() {
      busy = true;
      notice = message;
    });
    try {
      pos.requireActive();
      final reply = await pos.api.request('card-list', {});
      list = rows(reply['orders']);
    } catch (_) {
      notice = 'No se pudieron consultar los cobros. Revisa la conexión.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> details(RecordMap row) async {
    final db = widget.db;
    final ticket = row['ticket'], next = row['next'];
    final due = row['due'];
    final int card = row['card'], returned = row['returned'];
    final match =
        ticket != null &&
        next == null &&
        row['reference'] == null &&
        db.can('finance') &&
        db.can('branchSales') &&
        card > returned;
    final cancel =
        db.isOwner &&
        ticket == null &&
        next == null &&
        row['state'] == 'approved';
    final recover = ticket == null && row['order'] == null;
    final refund = next != null && db.can('refunds');
    String reference = '', fee = '', net = '';
    bool checked = false;
    final body = await showSheetForm<RecordMap>(
      context,
      title: ticket == null ? 'Orden sin ticket' : 'Ticket #$ticket',
      builder: (ctx, refresh) {
        final cost = counterMoney(fee), deposit = counterMoney(net);
        final valid =
            RegExp(r'^[A-Za-z0-9._/-]{3,80}$').hasMatch(reference.trim()) &&
            cost != null &&
            deposit != null &&
            cost + deposit + returned == card;
        return [
          Text("${row['box']} · ${date(row['at'])}"),
          if (row['order'] != null) SelectableText(row['order']),
          counterMetric('Tarjeta', card),
          if (row['total'] > card)
            counterMetric('Efectivo', row['total'] - card),
          if (returned > 0) counterMetric('Ya reembolsado', returned),
          if (next != null) ...[
            Text(
              'Devuelve ${money(due)} a la tarjeta original. No entregues esta parte en efectivo. Si ya la solicitaste revisaremos el mismo movimiento.',
            ),
            if (!refund)
              const Text('Pide el reembolso al responsable de la caja.'),
          ] else if (ticket == null) ...[
            const Text(
              'Revisa la orden en la caja original. Si ya cobraron, termina la venta.',
            ),
            if (recover) ...[
              const Text(
                'Si el cobro aparece en Point, el cajero que lo inició puede recuperar la orden sin volver a cobrar.',
              ),
              TextField(
                maxLength: 51,
                decoration: const InputDecoration(
                  labelText: 'Orden de Point',
                  hintText: 'ORD…',
                ),
                onChanged: (v) =>
                    refresh(() => reference = v.trim().toUpperCase()),
              ),
              FilledButton(
                onPressed: !RegExp(r'^ORD[A-Z0-9]{10,48}$').hasMatch(reference)
                    ? null
                    : () => Navigator.pop(ctx, <String, dynamic>{
                        'at': row['at'],
                        'order': reference,
                      }),
                child: const Text('Verificar y vincular'),
              ),
            ],
            if (cancel)
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                value: checked,
                title: const Text(
                  'Revisé todas las cajas. No hay tickets por sincronizar y quiero cancelar el cobro.',
                ),
                onChanged: (v) => refresh(() => checked = v ?? false),
              ),
          ] else if (row['reference'] != null) ...[
            Text("Depósito ${row['reference']}"),
            counterMetric('Comisión', row['fee']),
            counterMetric('Neto depositado', row['net']),
            if (returned != row['returnedAtMatch'])
              const Text(
                'Revisa la devolución posterior al depósito en tu estado de cuenta.',
              ),
          ] else if (match) ...[
            Text(
              'Coteja ${money(card - returned)} con el movimiento que recibiste en tu cuenta.',
            ),
            TextField(
              maxLength: 80,
              decoration: const InputDecoration(
                labelText: 'Folio del depósito',
              ),
              onChanged: (v) => refresh(() => reference = v),
            ),
            TextField(
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              decoration: const InputDecoration(
                labelText: 'Comisión total en pesos',
              ),
              onChanged: (v) => refresh(() => fee = v),
            ),
            TextField(
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              decoration: const InputDecoration(
                labelText: 'Neto depositado en pesos',
              ),
              onChanged: (v) => refresh(() => net = v),
            ),
          ],
          if (refund || match || cancel)
            FilledButton(
              onPressed: refund || match && valid || cancel && checked
                  ? () => Navigator.pop(ctx, <String, dynamic>{
                      if (refund)
                        'id': next
                      else ...{
                        'order': row['order'],
                        'requestId': newOrderId(),
                        if (cancel) ...{
                          'action': 'void',
                          'checked': checked,
                          'amount': card,
                        } else ...{
                          'action': 'match',
                          'ticket': ticket,
                          'returned': returned,
                          'fee': cost,
                          'net': deposit,
                          'reference': reference.trim(),
                        },
                      },
                    })
                  : null,
              child: Text(
                refund
                    ? 'Reembolsar o consultar ${money(due)}'
                    : cancel
                    ? 'Solicitar devolución de ${money(card)}'
                    : 'Confirmar cotejo',
              ),
            ),
        ];
      },
    );
    if (body == null || !mounted || busy) return;
    setState(() => busy = true);
    String message;
    try {
      pos.requireActive();
      final res = await pos.api.request(
        recover
            ? 'terminal/recover'
            : refund
            ? 'terminal/refund'
            : 'card-settlement',
        body,
      );
      if (recover && (res['linked'] != true || res['order'] != reference)) {
        throw StateError('Verifica la orden.');
      }
      message = recover
          ? 'Orden vinculada. Vuelve al ticket y consulta el cobro pendiente.'
          : refund
          ? res['id'] == next && res['confirmed'] == true
                ? 'Reembolso confirmado en tarjeta.'
                : 'Reembolso por confirmar. Revisa la misma orden.'
          : cancel
          ? 'Solicitud guardada. Abre el movimiento para enviarlo a la tarjeta.'
          : 'Depósito cotejado.';
    } catch (_) {
      message = 'No se confirmó. Revisa el movimiento antes de repetirlo.';
    }
    if (!mounted) return;
    busy = false;
    await load(message);
  }

  @override
  Widget build(BuildContext context) {
    final visible = list
        .where(
          (row) =>
              "#${row['ticket'] ?? ''} ${row['order'] ?? ''} ${row['reference'] ?? ''}"
                  .toLowerCase()
                  .contains(query.toLowerCase().trim()),
        )
        .toList();
    return Scaffold(
      appBar: AppBar(
        title: const Text('Cobros con Point'),
        actions: [
          IconButton(
            tooltip: 'Actualizar',
            onPressed: busy ? null : () => load(),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            if (pos.cardMode == 'sandbox')
              const Text('Terminal de prueba · Sin cargos reales'),
            if (busy) const LinearProgressIndicator(),
            if (notice.isNotEmpty)
              Semantics(liveRegion: true, child: Text(notice)),
            const SizedBox(height: 12),
            TextField(
              decoration: const InputDecoration(
                labelText: 'Ticket, orden o folio',
                prefixIcon: Icon(Icons.search),
              ),
              onChanged: (text) => setState(() => query = text),
            ),
            if (visible.isEmpty && !busy)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 24),
                child: Text('Sin cobros para mostrar.'),
              ),
            for (final row in visible)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(
                  "${row['ticket'] == null ? row['box'] : 'Ticket #${row['ticket']}'} · ${money(row['card'])}",
                ),
                subtitle: Text(
                  "${date(row['at'])}\n${row['next'] != null
                      ? 'Reembolso pendiente ${money(row['due'])}'
                      : row['ticket'] == null
                      ? row['state'] == 'approved'
                            ? 'Aprobado sin ticket'
                            : 'Por confirmar'
                      : row['reference'] != null
                      ? 'Cotejado · ${row['reference']}'
                      : row['card'] == row['returned']
                      ? 'Devuelto'
                      : 'Sin cotejar'}",
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: busy ? null : () => details(row),
              ),
          ],
        ),
      ),
    );
  }
}
