import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import 'scan_view.dart';
import 'measured_amount.dart';
import 'stock_tools.dart' show chooseStockProduct;
import 'store.dart';
import 'theme.dart';
import 'team.dart';
import 'ticket.dart';
import 'credit_views.dart';

const _title = TextStyle(fontSize: 16, fontWeight: FontWeight.w700);

class Returns extends StatefulWidget {
  final Store db;
  final RecordMap? sale;
  final String? code;
  const Returns(this.db, {super.key, this.sale, this.code});
  @override
  State<Returns> createState() => _ReturnsState();
}

class _ReturnsState extends State<Returns> {
  Store get db => widget.db;
  RecordMap? sale;
  String? warning;
  final picked = <int, int>{};
  bool all = false, saving = false;
  RecordMap? completed;
  bool swapping = false, scanning = false;
  final next = <int, int>{};
  int get newValue =>
      total(next.entries.map((e) => db.quote(db.find(e.key), e.value)));
  int get difference => newValue - value;
  Future<void> addProduct(String code, [RecordMap? selectedProduct]) async {
    if (saving || !scanning || completed != null) return;
    final p = selectedProduct ?? db.lookup(code.trim());
    if (p != null && measured(p)) {
      if (ModalRoute.isCurrentOf(context) != true) return;
      final qty = await measuredAmount(
        context,
        p,
        maximum: db.available(p),
        initial: next[p['id']] ?? 0,
        amount: (n) => db.quote(p, n)['total'],
        confirm: 'Confirmar cantidad',
      );
      if (mounted && qty != null) {
        setState(() {
          warning = null;
          next[p['id']] = qty;
        });
      }
      return;
    }
    setState(() {
      if (p == null) {
        warning = 'Código no registrado. Busca el producto por nombre.';
        return;
      }
      final n = next[p['id']] ?? 0;
      if (n >= db.available(p)) {
        warning = "Sin stock suficiente para ${p['name']}";
        return;
      }
      warning = null;
      next.remove(p['id']);
      next[p['id']] = n + 1;
      HapticFeedback.selectionClick();
    });
  }

  Future<void> search() async {
    final p = await chooseStockProduct(
      context,
      db,
      replacementPrice: (product) =>
          db.quote(product, (next[product['id']] ?? 0) + 1)['price'],
    );
    if (mounted && p != null) addProduct(p['code'], p);
  }

  Widget replacementLink(RecordMap event) {
    final ticket = db.history.firstWhere(
      (s) => s['id'] == event['replacement'],
    );
    return OutlinedButton.icon(
      onPressed: () => showTicket(context, db, ticket),
      icon: const Icon(Icons.qr_code),
      label: Text("Ticket del cambio #${ticket['id']}"),
    );
  }

  Widget replacement(RecordMap s) => Column(
    children: [
      Expanded(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    byWeight
                        ? 'Devuelve · ${picked.length} productos'
                        : "Devuelve · $units ${units == 1 ? 'ud.' : 'uds.'}",
                    style: _title,
                  ),
                ),
                TextButton(
                  onPressed: saving
                      ? null
                      : () => setState(() {
                          scanning = false;
                          warning = null;
                        }),
                  child: const Text('Editar selección'),
                ),
              ],
            ),
            Text(
              lines
                  .where((l) => picked.containsKey(l['id']))
                  .map((l) => "${picked[l['id']]} × ${l['name']}")
                  .join(' · '),
              style: context.small,
            ),
            const SizedBox(height: 12),
            SizedBox(
              height: 190,
              child: ScanView(
                key: const ValueKey('replacement'),
                blocked: saving,
                hint: 'Escanea el producto nuevo',
                onRead: addProduct,
              ),
            ),
            TextButton.icon(
              onPressed: saving ? null : search,
              icon: const Icon(Icons.search),
              label: const Text('Buscar producto'),
            ),
            for (final id in next.keys.toList().reversed)
              Material(
                color: context.surface,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 8, 4),
                  child: Column(
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              db.find(id)['name'],
                              style: _title.copyWith(fontSize: 14),
                            ),
                          ),
                          Text(
                            money(db.quote(db.find(id), next[id]!)['total']),
                            style: _title,
                          ),
                        ],
                      ),
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              "${money(db.quote(db.find(id), next[id]!)['price'])}${measured(db.find(id)) ? perUnit(db.find(id)) : ' c/u'}",
                              style: context.small,
                            ),
                          ),
                          if (measured(db.find(id)))
                            TextButton(
                              onPressed: saving
                                  ? null
                                  : () => addProduct('', db.find(id)),
                              child: Text(displayQty(db.find(id), next[id]!)),
                            )
                          else ...[
                            IconButton(
                              tooltip: 'Restar nuevo',
                              onPressed: saving
                                  ? null
                                  : () => setState(() {
                                      if (next[id] == 1) {
                                        next.remove(id);
                                      } else {
                                        next[id] = next[id]! - 1;
                                      }
                                      warning = null;
                                    }),
                              icon: const Icon(Icons.remove),
                            ),
                            Text('${next[id]}', style: _title),
                            IconButton(
                              tooltip: 'Sumar nuevo',
                              onPressed: saving
                                  ? null
                                  : () => addProduct(
                                      db.find(id)['code'],
                                      db.find(id),
                                    ),
                              icon: const Icon(Icons.add),
                            ),
                          ],
                          IconButton(
                            tooltip: 'Quitar nuevo',
                            onPressed: saving
                                ? null
                                : () => setState(() {
                                    next.remove(id);
                                    warning = null;
                                  }),
                            icon: const Icon(Icons.delete_outline),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ),
      Material(
        color: context.surface,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (warning != null)
                Text(warning!, style: TextStyle(color: context.scheme.error)),
              Row(
                children: [
                  Expanded(
                    child: Text('Productos nuevos', style: context.small),
                  ),
                  Text(money(newValue)),
                ],
              ),
              Row(
                children: [
                  Expanded(
                    child: Text('Valor de lo devuelto', style: context.small),
                  ),
                  Text('− ${money(value)}'),
                ],
              ),
              const Divider(),
              if (next.isNotEmpty)
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        "${settlement(difference)} · ${s['method'] == 'Mixto' && difference > 0 ? 'Efectivo' : s['method']}",
                        style: _title.copyWith(fontSize: 15),
                      ),
                    ),
                    Text(
                      money(difference.abs()),
                      style: _title.copyWith(
                        fontSize: 22,
                        color: context.accent,
                      ),
                    ),
                  ],
                ),
              if (s['method'] == 'Mixto' &&
                  next.isNotEmpty &&
                  difference < 0 &&
                  !saving)
                Text(
                  paymentSummary(db.refundPayments(s, -difference)),
                  style: context.small,
                ),
              const SizedBox(height: 6),
              FilledButton(
                onPressed: saving || next.isEmpty || !db.open ? null : confirm,
                child: Text(saving ? 'Guardando…' : 'Confirmar cambio'),
              ),
            ],
          ),
        ),
      ),
    ],
  );
  @override
  void initState() {
    super.initState();
    sale = widget.sale;
    if (widget.code != null) lookup(widget.code!);
  }

  void lookup(String code) {
    sale = db.lookupReceipt(code);
    warning = sale != null
        ? null
        : !isReceipt(code)
        ? 'Escanea el QR de cambios y devoluciones al pie del PDF.'
        : 'Compra no encontrada en esta sucursal. Usa el equipo donde se cobró. Si fue en la computadora, toca «Vincular con PC».';
    if (sale != null) HapticFeedback.selectionClick();
  }

  List<RecordMap> get lines => rows(sale!['lines']);
  int left(RecordMap l) => db.remaining(sale!, l);
  int get value => lines.fold<int>(
    0,
    (total, l) => total + refundAmount(l, left(l), picked[l['id']] ?? 0),
  );
  bool get byWeight =>
      lines.any((l) => measured(l) && picked.containsKey(l['id']));
  int get units => picked.values.fold(0, (n, q) => n + q);
  void choose(bool everything) {
    setState(() {
      if (everything == all) return;
      all = everything;
      picked.clear();
      if (all) {
        for (final l in lines) {
          if (left(l) > 0) picked[l['id']] = left(l);
        }
      }
    });
  }

  void setCount(RecordMap l, int qty) {
    if (qty < 0 || qty > left(l)) return;
    setState(() {
      all = false;
      if (qty == 0) {
        picked.remove(l['id']);
      } else {
        picked[l['id']] = qty;
      }
    });
  }

  Future<void> confirm() async {
    if (saving || completed != null || picked.isEmpty || !db.open) return;
    if (isCreditSale(sale!)) {
      final original = sale!;
      setState(() {
        saving = true;
        warning = null;
      });
      try {
        final result = await db.pos!.returnCredit(original, picked);
        if (!mounted) return;
        setState(() {
          completed = result['refund'];
          sale = db.lookupReceipt(original['ref']) ?? original;
        });
        HapticFeedback.mediumImpact();
      } catch (e) {
        if (!mounted) return;
        if (db.pos?.creditDraft != null) {
          Navigator.of(context).popUntil((route) => route.isFirst);
        } else {
          setState(() => warning = creditError(e));
        }
      } finally {
        if (mounted) setState(() => saving = false);
      }
      return;
    }
    final snapshot = jsonEncode(db.state);
    setState(() {
      saving = true;
      warning = null;
    });
    try {
      final result = swapping
          ? db.exchange(sale!, picked, next)
          : db.refund(sale!, picked);
      if (!await db.save()) throw StateError('Sin almacenamiento');
      if (isExternalSale(sale!) ||
          retailTicket(sale!) ||
          sale!['paymentRef']?.toString().startsWith('MP-') == true) {
        await db.pos?.sync();
      }
      if (!mounted) return;
      HapticFeedback.mediumImpact();
      setState(() => completed = result);
    } catch (_) {
      db.state
        ..clear()
        ..addAll(jsonDecode(snapshot) as RecordMap);
      if (!mounted) return;
      setState(() {
        sale = db.history.firstWhere((s) => s['id'] == sale!['id']);
        warning =
            'No se pudo guardar. Revisa las cantidades y vuelve a intentarlo.';
      });
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Widget approval(RecordMap ticket) {
    final state = db.approvalFor(ticket)?['status'];
    final pending = state == 'Pendiente';
    return ListView(
      padding: const EdgeInsets.all(22),
      children: [
        Icon(Icons.lock_outline, size: 40, color: context.accent),
        const SizedBox(height: 12),
        Text(
          "Ticket #${ticket['id']}",
          style: _title,
          textAlign: TextAlign.center,
        ),
        Text(
          "Saldo · ${money(ticket['total'] - db.credited(ticket))}",
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 16),
        Text(
          pending ? 'Autorización pendiente' : 'Se requiere autorización',
          style: _title,
        ),
        const SizedBox(height: 6),
        Text(
          pending
              ? 'El propietario puede aprobar esta operación en su panel. Cuando lo haga, vuelve a abrir el ticket.'
              : 'Solicita permiso al propietario para realizar una devolución o un cambio en este ticket.',
          style: context.small,
        ),
        if (state == 'Rechazada')
          Text('La última solicitud se rechazó.', style: context.small),
        const SizedBox(height: 18),
        if (warning != null)
          Text(warning!, style: TextStyle(color: context.scheme.error)),
        if (!pending)
          FilledButton(
            onPressed: saving
                ? null
                : () async {
                    final snapshot = jsonEncode(db.state);
                    setState(() => saving = true);
                    try {
                      db.requestRefund(ticket);
                      if (!await db.save()) {
                        throw StateError('Sin almacenamiento');
                      }
                    } catch (_) {
                      db.state
                        ..clear()
                        ..addAll(jsonDecode(snapshot) as RecordMap);
                      sale = db.history.firstWhere(
                        (s) => s['id'] == ticket['id'],
                      );
                      warning = 'No se pudo guardar la solicitud.';
                    } finally {
                      if (mounted) setState(() => saving = false);
                    }
                  },
            child: const Text('Solicitar autorización'),
          ),
        TextButton(
          onPressed: saving ? null : () => Navigator.pop(context),
          child: const Text('Volver'),
        ),
      ],
    );
  }

  Widget scanner() => ListView(
    padding: const EdgeInsets.all(18),
    children: [
      Text(
        'Escanea el ticket',
        style: Theme.of(context).textTheme.headlineSmall,
      ),
      const SizedBox(height: 8),
      const Text(
        'Centra el QR de cambios y devoluciones del PDF del cliente. También puedes leerlo desde otra pantalla.',
      ),
      const SizedBox(height: 18),
      SizedBox(
        height: 335,
        child: ScanView(
          qr: true,
          hint: 'QR de cambios y devoluciones',
          onRead: (code) {
            if (sale == null) setState(() => lookup(code));
          },
        ),
      ),
      if (warning != null)
        Padding(
          padding: const EdgeInsets.only(top: 16),
          child: Text(warning!, style: TextStyle(color: context.scheme.error)),
        ),
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Volver'),
      ),
    ],
  );

  Widget finish(RecordMap s) {
    final done = completed;
    final pos = db.pos;
    final pendingOnline =
        (isExternalSale(s) ||
            retailTicket(s) ||
            s['paymentRef']?.toString().startsWith('MP-') == true) &&
        pos != null &&
        [...pos.queue, ...pos.held].any(
          (p) => p['path'] == 'refunds' && p['body']['ref'] == db.reference(s),
        );
    final int? delta = done?['difference'];
    final hasExchange = db.refunds(s).any((e) => e['replacement'] != null);
    final amount = delta?.abs() ?? done?['total'] ?? s['total'];
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(26),
        child: Column(
          children: [
            Icon(
              pendingOnline ? Icons.sync : Icons.check_circle_rounded,
              color: pendingOnline ? context.accent : context.success,
              size: 62,
            ),
            const SizedBox(height: 14),
            Text(
              delta != null
                  ? 'Cambio registrado'
                  : pendingOnline
                  ? 'Devolución pendiente de sincronizar'
                  : done == null
                  ? hasExchange
                        ? 'Ticket ya procesado'
                        : 'Ticket ya devuelto'
                  : 'Devolución registrada',
              style: Theme.of(context).textTheme.headlineSmall,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text("Ticket #${s['id']} · ${s['method']}", style: context.small),
            const SizedBox(height: 16),
            if (delta != null) Text(settlement(delta), style: _title),
            Text(
              money(amount),
              style: const TextStyle(fontSize: 32, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 10),
            Text(
              done == null
                  ? 'Todas las unidades ya se devolvieron.'
                  : byWeight
                  ? 'Se reintegraron los productos al inventario.'
                  : units == 1
                  ? 'Se reintegró una unidad al inventario.'
                  : 'Se reintegraron $units unidades al inventario.',
              textAlign: TextAlign.center,
            ),
            if (pendingOnline)
              const Text(
                'Sincroniza y comprueba el ticket en la sucursal antes de devolver dinero. No repitas la operación.',
                textAlign: TextAlign.center,
              ),
            if (done != null) ...[
              const SizedBox(height: 8),
              if (isCreditSale(s))
                Text(creditRefundSummary(done), textAlign: TextAlign.center),
              if (s['paymentRef']?.toString().startsWith('MP-') == true &&
                  !pendingOnline)
                const Text(
                  'Comprueba si hay un reembolso pendiente en Más → Cobros con Point.',
                ),
              if (isExternalSale(s) && !pendingOnline)
                Text(
                  "Devuelve ${money(amount)} por el banco o la terminal externa una sola vez. Cobrario solo registra la devolución.",
                  textAlign: TextAlign.center,
                ),
              if (s['method'] == 'Mixto' && delta != 0)
                Text(
                  paymentSummary(
                    delta == null
                        ? paymentsOf(done)
                        : Map<String, int>.from(done['settlement']),
                  ),
                  textAlign: TextAlign.center,
                ),
              if (delta != null)
                Text(
                  "Entrega ${next.entries.map((e) => "${displayQty(db.find(e.key), e.value)} × ${db.find(e.key)['name']}").join(' · ')}",
                  textAlign: TextAlign.center,
                ),
              Text(
                isCreditSale(s) ||
                        isExternalSale(s) ||
                        retailTicket(s) ||
                        s['paymentRef']?.toString().startsWith('MP-') == true
                    ? db.till
                    : 'Operación simulada · ${db.till}',
                style: context.small,
              ),
              if (!db.returned(s))
                Text(
                  "Saldo de la compra · ${money(s['total'] - db.credited(s))}",
                  style: context.small,
                ),
            ],
            for (final e in db.refunds(s))
              if (e['replacement'] != null) replacementLink(e),
            const SizedBox(height: 30),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Listo'),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget item(RecordMap l) {
    final int max = left(l), n = picked[l['id']] ?? 0;
    final p = db.products.where((v) => v['id'] == l['id']).firstOrNull;
    final prev = l['qty'] - max;
    final selected = n > 0;
    Future<void> editAmount() async {
      final qty = await measuredAmount(
        context,
        l,
        maximum: max,
        initial: n > 0 ? n : max,
        amount: (q) => refundAmount(l, max, q),
        confirm: 'Confirmar devolución parcial',
        refund: true,
      );
      if (mounted && qty != null) setCount(l, qty);
    }

    void toggle() => setCount(
      l,
      selected
          ? 0
          : measured(l)
          ? max
          : 1,
    );
    return Material(
      color: selected ? context.pale : context.surface,
      child: InkWell(
        onTap: max == 0 || saving ? null : toggle,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(4, 12, 16, 12),
          child: Column(
            children: [
              Row(
                children: [
                  Checkbox(
                    value: selected,
                    onChanged: max == 0 || saving ? null : (_) => toggle(),
                  ),
                  if (p != null && p['image'] != '') ...[
                    Image.asset(
                      "assets/products/${p['image']}",
                      width: 34,
                      height: 42,
                      errorBuilder: (_, _, _) =>
                          const Icon(Icons.inventory_2_outlined),
                    ),
                    const SizedBox(width: 10),
                  ],
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          l['name'],
                          style: _title.copyWith(
                            fontSize: 14,
                            color: max == 0 ? context.muted : context.ink,
                          ),
                        ),
                        Text(
                          "${displayQty(l, l['qty'])} × ${money(l['price'])}${perUnit(l)}",
                          style: context.small,
                        ),
                        if (prev > 0)
                          Text(
                            max == 0
                                ? 'Ya devuelto'
                                : "Devueltas · ${displayQty(l, prev)} de ${displayQty(l, l['qty'])}",
                            style: context.small.copyWith(
                              color: context.success,
                            ),
                          ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 5),
                  Text(
                    money(refundAmount(l, max, selected ? n : max)),
                    style: _title.copyWith(
                      fontSize: 14,
                      color: selected ? context.accent : context.muted,
                    ),
                  ),
                ],
              ),
              if (measured(l) && selected)
                TextButton.icon(
                  onPressed: saving ? null : editAmount,
                  icon: const Icon(Icons.edit_outlined),
                  label: Text(
                    'Devolver ${displayQty(l, n)} de ${displayQty(l, max)}',
                  ),
                )
              else if (max > 1 && selected)
                Padding(
                  padding: const EdgeInsets.only(left: 14, top: 8),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text('$n de $max uds.', style: context.small),
                      ),
                      DecoratedBox(
                        decoration: BoxDecoration(
                          color: context.surface,
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Row(
                          children: [
                            IconButton(
                              tooltip: 'Restar unidad',
                              onPressed: saving
                                  ? null
                                  : () => setCount(l, n - 1),
                              icon: const Icon(Icons.remove, size: 19),
                            ),
                            Text('$n', style: _title),
                            IconButton(
                              tooltip: 'Sumar unidad',
                              onPressed: saving || n >= max
                                  ? null
                                  : () => setCount(l, n + 1),
                              icon: const Icon(Icons.add, size: 19),
                            ),
                          ],
                        ),
                      ),
                      if (n < max)
                        TextButton(
                          onPressed: saving ? null : () => setCount(l, max),
                          child: const Text('Todas'),
                        ),
                    ],
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Widget details(RecordMap s) {
    final original = money(s['total']), prior = db.credited(s);
    final fiado = isCreditSale(s);
    final reduction = value.clamp(0, outstanding(s));
    final waivedReduction = (value - reduction).clamp(0, waived(s));
    final when = DateFormat('dd/MM/yyyy · HH:mm')
        .format(DateTime.fromMillisecondsSinceEpoch(s['at']));
    return Column(
      children: [
        Expanded(
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      "Ticket #${s['id']}",
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                  ),
                  Text(original, style: _title),
                ],
              ),
              const SizedBox(height: 5),
              Text("$when · Caja 0${s['box'] + 1}", style: context.small),
              Text("${db.shop['name']} · ${s['method']}", style: context.small),
              if (prior > 0)
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Text(
                    'Devuelto anteriormente · ${money(prior)}',
                    style: _title.copyWith(
                      color: context.success,
                      fontSize: 14,
                    ),
                  ),
                ),
              for (final e in db.refunds(s))
                if (e['replacement'] != null) replacementLink(e),
              const SizedBox(height: 14),
              if (s['containers'] != null)
                Text(
                  'El depósito se reembolsa por separado al recibir el envase. Usa Envases con el folio de este ticket.',
                  style: context.alertText,
                ),
              if (rows(s['lines']).any((p) => p['pack'] != null))
                Text(
                  'Se devuelven primero las piezas sueltas y después las del paquete. El último reembolso ajusta el redondeo.',
                  style: context.note,
                ),
              if (fiado)
                Text(
                  'El importe reduce primero la deuda, después la parte condonada. Solo se devuelve en efectivo lo cobrado. Confirma con internet antes de entregar dinero.',
                  style: context.alertText,
                )
              else if (s['paymentRef']?.toString().startsWith('MP-') == true)
                Text(
                  'Devuelve solo el efectivo indicado. Después de confirmar abre Más → Cobros con Point para completar la parte de tarjeta.',
                  style: context.alertText,
                )
              else if (isExternalSale(s))
                Text(
                  'Registra aquí la devolución y regresa el dinero por el banco o la terminal. No entregues efectivo. Se conserva la referencia del cobro original.',
                  style: context.alertText,
                )
              else if (!retailTicket(s))
                SegmentedButton<bool>(
                  showSelectedIcon: false,
                  segments: const [
                    ButtonSegment(value: false, label: Text('Devolución')),
                    ButtonSegment(value: true, label: Text('Cambio')),
                  ],
                  selected: {swapping},
                  onSelectionChanged: saving
                      ? null
                      : (v) => setState(() {
                          swapping = v.first;
                          warning = null;
                        }),
                ),
              const SizedBox(height: 14),
              Text(
                swapping
                    ? '¿Qué productos trae el cliente?'
                    : '¿Qué quiere devolver?',
                style: _title,
              ),
              const SizedBox(height: 10),
              SegmentedButton<bool>(
                segments: [
                  ButtonSegment(
                    value: true,
                    label: Text(prior > 0 ? 'Lo pendiente' : 'Todo'),
                  ),
                  const ButtonSegment(
                    value: false,
                    label: Text('Por producto'),
                  ),
                ],
                selected: {all},
                onSelectionChanged: saving
                    ? null
                    : (mode) => choose(mode.first),
              ),
              const SizedBox(height: 14),
              ClipRRect(
                borderRadius: BorderRadius.circular(16),
                child: Column(
                  children: [
                    for (final l in lines) ...[
                      item(l),
                      if (l != lines.last)
                        Divider(
                          height: 1,
                          color: context.scheme.outlineVariant,
                        ),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 12),
              Text(
                'Se aplican los precios originales. Solo las unidades elegidas vuelven al inventario.',
                style: context.small,
              ),
            ],
          ),
        ),
        Material(
          color: context.surface,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (!db.open || warning != null)
                  Text(
                    warning ?? 'Abre la caja para confirmar.',
                    style: TextStyle(color: context.scheme.error),
                  ),
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        fiado
                            ? 'Valor de la devolución'
                            : swapping
                            ? "Valor a favor"
                            : "Reembolso · ${s['method']}",
                        style: context.small,
                      ),
                    ),
                    Text(money(value), style: _title.copyWith(fontSize: 22)),
                  ],
                ),
                if (s['method'] == 'Mixto' && !swapping && units > 0 && !saving)
                  Text(
                    paymentSummary(db.refundPayments(s, value)),
                    style: context.small,
                  ),
                if (fiado && units > 0)
                  Text(
                    creditRefundSummary({
                      'creditReduction': reduction + waivedReduction,
                      'waivedReduction': waivedReduction,
                      'payments': {
                        'Efectivo': value - reduction - waivedReduction,
                      },
                    }),
                    style: context.alertText,
                  ),
                const SizedBox(height: 8),
                FilledButton(
                  onPressed: !saving && units > 0 && db.open
                      ? (swapping
                            ? () => setState(() => scanning = true)
                            : confirm)
                      : null,
                  child: Text(
                    saving
                        ? 'Guardando…'
                        : swapping
                        ? 'Escanear producto nuevo'
                        : units == 0
                        ? 'Selecciona productos'
                        : byWeight
                        ? 'Confirmar devolución'
                        : units == 1
                        ? 'Confirmar devolución · 1 ud.'
                        : 'Confirmar devolución · $units uds.',
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = sale;
    return PopScope(
      canPop: !saving && (!scanning || completed != null),
      onPopInvokedWithResult: (popped, _) {
        if (!popped && scanning && !saving) {
          setState(() {
            scanning = false;
            warning = null;
          });
        }
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(
            s != null && isCreditSale(s)
                ? 'Devolución de fiado'
                : scanning
                ? 'Cambio de productos'
                : 'Devolución o cambio',
          ),
        ),
        body: SafeArea(
          child: s == null
              ? scanner()
              : isCreditSale(s) && (db.pos == null || !db.can('credit'))
              ? const Center(
                  child: Text(
                    'El propietario debe autorizar el acceso a fiado.',
                  ),
                )
              : completed != null || db.returned(s)
              ? finish(s)
              : (!saving || picked.isEmpty) && !db.canRefund(s)
              ? approval(s)
              : scanning
              ? replacement(s)
              : details(s),
        ),
      ),
    );
  }
}
