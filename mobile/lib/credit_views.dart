import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';

import 'point_sheet.dart';
import 'store.dart';
import 'team.dart';
import 'theme.dart';
import 'ticket.dart';
import 'shared_screen.dart';
import 'counter_common.dart';
import 'counter_printer.dart';
import 'growth.dart' show normalizeSearch;
import 'presentation_views.dart' show containerProof;

part 'continuity_views.dart';

const _space = SizedBox(height: 12);

String creditError(Object error) => switch (error) {
  StateError() => error.message,
  PosFailure(status: 409) => 'Cambió la cuenta, el turno o el ticket. Actualiza y revisa antes de confirmar.',
  PosFailure(status: 403) =>
    'Consulta con el propietario si puedes realizar esta operación.',
  PosFailure(status: 503) =>
    'Fiado necesita internet. Comprueba la conexión y actualiza.',
  PosFailure() => error.toString(),
  _ => 'No se pudo verificar la cuenta. Actualiza antes de continuar.',
};

String _pesos(int cents) => (cents / 100).toStringAsFixed(2);
int? _cents(String raw) =>
    RegExp(r'^\d{1,9}([.,]\d{1,2})?$').hasMatch(raw.trim())
    ? asCents(raw.trim())
    : null;

Widget _metric(String label, int amount, {bool alert = false}) => Builder(
  builder: (context) => Wrap(
    alignment: WrapAlignment.spaceBetween,
    spacing: 8,
    runSpacing: 2,
    crossAxisAlignment: WrapCrossAlignment.center,
    children: [
      Text(label, style: context.note),
      Text(
        money(amount),
        style: bold(16, alert ? context.warning : context.ink),
      ),
    ],
  ),
);

Widget _card(List<Widget> children) => Card(
  elevation: 0,
  margin: const EdgeInsets.only(bottom: 12),
  child: Padding(
    padding: const EdgeInsets.all(16),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: children,
    ),
  ),
);

Widget _amount(String label, String initial, ValueChanged<String> update) =>
    TextFormField(
      initialValue: initial,
      keyboardType: const TextInputType.numberWithOptions(decimal: true),
      decoration: InputDecoration(labelText: label, prefixText: r'$ '),
      onChanged: update,
    );

Widget _note(ValueChanged<String> update, {String initial = ''}) =>
    TextFormField(
      initialValue: initial,
      decoration: const InputDecoration(
        labelText: 'Motivo',
        helperText: 'Omite datos personales y bancarios.',
      ),
      maxLength: 200,
      maxLines: 2,
      onChanged: update,
    );

Future<String?> _chooseDate(
  BuildContext context,
  String today,
  String current,
) async {
  final start = DateTime.parse(today);
  final end = DateTime(start.year, start.month, start.day + 365);
  final chosen = DateTime.parse(current);
  final result = await showDatePicker(
    context: context,
    firstDate: start,
    lastDate: end,
    initialDate: chosen.isBefore(start) || chosen.isAfter(end) ? start : chosen,
    helpText: 'Fecha de pago',
    cancelText: 'Cancelar',
    confirmText: 'Elegir',
  );
  return result == null ? null : posDate(result);
}

Widget _due(String day, VoidCallback pick) => OutlinedButton.icon(
  onPressed: pick,
  icon: const Icon(Icons.calendar_today_outlined),
  label: Text('Fecha de pago · ${creditDate(day)}'),
);

Future<bool> _confirm(
  BuildContext context,
  String title,
  String text,
  String action,
) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: Text(title),
        content: Text(text),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Volver'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(action),
          ),
        ],
      ),
    ) ==
    true;

String _who(RecordMap a) => "${a['name']} · #${a['id']}";
String _debtLabel(int ticket) =>
    ticket < 0 ? 'Saldo inicial' : 'Ticket #$ticket';

Widget _ownerReport(RecordMap data) {
  final aging = data['aging'];
  final people = rows(data['breakdown'] ?? []);
  if (aging == null && people.isEmpty) return const SizedBox.shrink();
  return ExpansionTile(
    tilePadding: EdgeInsets.zero,
    childrenPadding: const EdgeInsets.only(bottom: 8),
    title: const Text('Plazos y equipo'),
    expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (aging is RecordMap) ...[
        _metric('Al corriente', aging['current']),
        _metric('De 1 a 7 días de atraso', aging['week']),
        _metric('De 8 a 30 días', aging['month']),
        _metric('Más de 30 días', aging['older']),
      ],
      if (people.isNotEmpty) ...[
        const Divider(),
        Text('Hoy por operador', style: bold(16)),
        for (final person in people) ...[
          _space,
          Text(person['actor'], style: bold(15)),
          _metric('Fiado', person['charged']),
          _metric('Abonos netos', person['paid']),
        ],
      ],
    ],
  );
}

class CreditBook extends StatefulWidget {
  final Store db;
  // Zero is a valid down payment. Null opens the management screen.
  final int? cash;
  const CreditBook(this.db, {super.key, this.cash});
  @override
  State<CreditBook> createState() => _CreditBookState();
}

class _CreditBookState extends State<CreditBook> {
  Store get db => widget.db;
  PosSync get pos => db.pos!;
  bool get sale => widget.cash != null;
  RecordMap? summary, detail;
  int? selected;
  bool busy = false;
  String? error;
  String search = '';
  bool pastDue = false;
  String get today => detail?['today'] ?? summary!['today'];
  List<RecordMap> get debts => rows(detail!['debts']);
  RecordMap get account => detail!['account'];

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load({int? id}) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
      selected = id;
      detail = null;
    });
    try {
      if (db.pos == null) {
        throw StateError('Fiado requiere una sesión conectada.');
      }
      if (id == null) {
        summary = await pos.creditAccounts();
      } else {
        detail = await pos.creditAccounts(id);
      }
    } catch (e) {
      error = creditError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> write(
    Future<RecordMap> Function() action, {
    bool checkout = false,
    bool sensitive = false,
    bool invitation = false,
    bool receipt = false,
  }) async {
    if (busy || !mounted) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if ((checkout || sensitive) &&
          !await confirmOperator(
            context,
            db,
            'Autorizar movimiento de fiado',
          )) {
        return;
      }
      if (!mounted) return;
      final reply = await action();
      if (!mounted) return;
      setState(() => busy = false);
      if (checkout) {
        final route = ModalRoute.of(context);
        if (route?.isCurrent == true) {
          await showDialog<void>(
            context: context,
            builder: (ctx) => AlertDialog(
              scrollable: true,
              title: const Text('Venta fiada confirmada'),
              content: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text("Ticket #${reply['id']}"),
                  _space,
                  _metric('Efectivo inicial', reply['received']),
                  _metric('Por cobrar', outstanding(reply)),
                  _space,
                  Text("Vence ${creditDate(reply['credit']['due'])}"),
                ],
              ),
              actions: [
                TextButton(
                  onPressed: () => showTicket(ctx, db, reply, fresh: true),
                  child: const Text('Ver ticket'),
                ),
                FilledButton(
                  onPressed: () => Navigator.pop(ctx),
                  child: const Text('Listo'),
                ),
              ],
            ),
          );
        }
        if (!mounted) return;
        if (route?.isCurrent == true) {
          Navigator.pop(context, reply);
        } else if (route != null && route.isActive) {
          Navigator.of(context).removeRoute(route, reply);
        }
        return;
      }
      if (invitation) {
        await showDialog<void>(
          context: context,
          builder: (ctx) => AlertDialog(
            scrollable: true,
            title: const Text('Vincular con Wallet'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(_who(account)),
                _space,
                Text(reply['code'], style: bold(22, ctx.accent)),
                _space,
                Text("Vence el ${date(reply['expires'])}."),
                _space,
                const Text(
                  'Muestra este código solo a la persona titular de la cuenta. Debe introducirlo en su Wallet para consultar su fiado.',
                ),
              ],
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Listo'),
              ),
            ],
          ),
        );
      }
      if (receipt && mounted) {
        await creditProof(
          context,
          db,
          rows(reply['events']),
          reply['account']['balance'],
        );
      }
      if (mounted) await load(id: selected);
    } catch (e) {
      if (!mounted) return;
      if (pos.creditDraft != null || pos.continuityDraft != null) {
        Navigator.of(context).popUntil((route) => route.isFirst);
        return;
      }
      setState(() => error = creditError(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> edit([RecordMap? a]) async {
    var name = a?['name'] as String? ?? '';
    var amount = a == null ? '' : _pesos(a['limit']);
    var blocked = a?['blocked'] as bool? ?? false;
    var bringBalance = false;
    var opening = '', note = '', due = today;
    final confirmed = await showSheetForm<bool>(
      context,
      title: a == null ? 'Nuevo cliente' : 'Editar cuenta',
      builder: (ctx, refresh) {
        final limit = _cents(amount) ?? 0;
        final initial = _cents(opening) ?? 0;
        final valid =
            name.trim().isNotEmpty &&
            (!bringBalance ||
                initial > 0 && initial <= limit && note.trim().isNotEmpty) &&
            limit > 0 &&
            limit >= (a?['balance'] ?? 0) + (a?['reserved'] ?? 0);
        return [
          TextFormField(
            initialValue: name,
            maxLength: 80,
            autocorrect: false,
            enableSuggestions: false,
            decoration: const InputDecoration(
              labelText: 'Nombre o apodo',
              helperText: 'Evita anotar teléfonos y direcciones.',
            ),
            onChanged: (v) => refresh(() => name = v),
          ),
          _space,
          _amount('Límite de fiado', amount, (v) => refresh(() => amount = v)),
          if (a == null) ...[
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Traer saldo anterior'),
              value: bringBalance,
              onChanged: (v) => refresh(() => bringBalance = v),
            ),
            if (bringBalance) ...[
              Text(
                'Pasa la deuda de la libreta sin registrar otra venta ni modificar el inventario o la caja.',
                style: ctx.note,
              ),
              _space,
              _amount(
                'Saldo inicial',
                opening,
                (v) => refresh(() => opening = v),
              ),
              if (initial > limit)
                Text(
                  'El saldo supera el límite de fiado.',
                  style: ctx.alertText,
                ),
              _space,
              _due(due, () async {
                final date = await _chooseDate(ctx, today, due);
                if (ctx.mounted && date != null) refresh(() => due = date);
              }),
              _space,
              _note((v) => refresh(() => note = v), initial: note),
            ],
          ],
          if (a != null) ...[
            _space,
            _metric('Saldo actual', a['balance']),
            if ((a['reserved'] ?? 0) > 0)
              _metric('Cupo reservado', a['reserved']),
            if (limit < a['balance'] + (a['reserved'] ?? 0))
              Text(
                (a['reserved'] ?? 0) > 0
                    ? 'El límite debe cubrir el saldo y la reserva.'
                    : 'El límite debe cubrir el saldo actual.',
                style: ctx.alertText,
              ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Bloquear nuevas compras fiadas'),
              subtitle: const Text('Los abonos seguirán disponibles.'),
              value: blocked,
              onChanged: (v) => refresh(() => blocked = v),
            ),
          ],
          _space,
          FilledButton(
            onPressed: valid ? () => Navigator.pop(ctx, true) : null,
            child: Text(a == null ? 'Crear cuenta' : 'Guardar cambios'),
          ),
        ];
      },
    );
    if (confirmed == true && mounted) {
      if (bringBalance &&
          !await _confirm(
            context,
            '¿Registrar saldo anterior?',
            '${name.trim()} comenzará con una deuda de ${money(_cents(opening)!)} con vencimiento el ${creditDate(due)}. Comprueba que no esté registrada en otra cuenta.',
            'Registrar saldo',
          )) {
        return;
      }
      await write(
        () => pos.manageCredit({
          'action': a == null ? 'create' : 'update',
          'name': name.trim(),
          'limit': _cents(amount),
          if (bringBalance)
            'opening': {
              'amount': _cents(opening),
              'due': due,
              'note': note.trim(),
            },
          if (a != null) ...{
            'id': a['id'],
            'version': a['version'],
            'blocked': blocked,
          },
        }),
      );
    }
  }

  Future<void> checkout(RecordMap a) async {
    FocusScope.of(context).unfocus();
    final totalAmount = total(db.lines);
    var cash = widget.cash == 0 ? '' : _pesos(widget.cash!);
    final start = DateTime.parse(today);
    var day = posDate(DateTime(start.year, start.month, start.day + 7));
    final confirmed = await showSheetForm<bool>(
      context,
      title: 'Vender fiado',
      builder: (ctx, refresh) {
        final initial = cash.trim().isEmpty ? 0 : _cents(cash);
        final pending = totalAmount - (initial ?? 0);
        final issue = initial == null
            ? 'Escribe el importe con hasta dos decimales.'
            : creditBlock(a, pending);
        return [
          Text(_who(a), style: bold(18)),
          _space,
          _metric('Compra', totalAmount),
          _metric('Saldo anterior', a['balance']),
          if ((a['reserved'] ?? 0) > 0)
            _metric('Cupo reservado', a['reserved']),
          _metric('Límite', a['limit']),
          _space,
          _amount(
            'Efectivo recibido ahora',
            cash,
            (v) => refresh(() => cash = v),
          ),
          _space,
          _due(day, () async {
            final value = await _chooseDate(ctx, today, day);
            if (ctx.mounted && value != null) refresh(() => day = value);
          }),
          _space,
          if (issue != null)
            Text(issue, style: ctx.alertText)
          else ...[
            _metric('Se fía', pending, alert: true),
            _metric('Nuevo saldo', a['balance'] + pending),
            _space,
            Text(
              'Entrega la mercancía al recibir la confirmación. Solo entra a caja el efectivo recibido.',
              style: ctx.note,
            ),
          ],
          _space,
          FilledButton(
            onPressed: issue == null ? () => Navigator.pop(ctx, true) : null,
            child: const Text('Confirmar venta fiada'),
          ),
        ];
      },
    );
    if (confirmed == true) {
      await write(
        () => pos.sellOnCredit(a, day, _cents(cash) ?? 0),
        checkout: true,
      );
    }
  }

  Future<void> pay([RecordMap? debt]) async {
    final a = account;
    final int max = debt?['outstanding'] ?? a['balance'];
    var amount = '';
    final ok = await showSheetForm<bool>(
      context,
      title: 'Registrar abono',
      builder: (ctx, refresh) {
        final value = _cents(amount) ?? 0;
        return [
          Text(_who(a), style: bold(18)),
          _space,
          _metric('Saldo de la cuenta', a['balance']),
          if (debt != null) _metric(_debtLabel(debt['ticket']), max),
          _space,
          Text(
            debt == null
                ? 'Se cubren primero los saldos con vencimiento más próximo.'
                : "Vence el ${creditDate(debt['due'])}.",
            style: ctx.note,
          ),
          _space,
          _amount(
            'Efectivo recibido',
            amount,
            (v) => refresh(() => amount = v),
          ),
          _space,
          if (value > max)
            Text('El abono supera el saldo pendiente.', style: ctx.alertText)
          else
            _metric(
              'Saldo de la cuenta después del abono',
              a['balance'] - value,
            ),
          _space,
          Text(
            '${db.till} · Confirma una vez recibido el dinero.',
            style: ctx.note,
          ),
          _space,
          FilledButton(
            onPressed: value > 0 && value <= max
                ? () => Navigator.pop(ctx, true)
                : null,
            child: Text(
              value > 0
                  ? 'Confirmar abono de ${money(value)}'
                  : 'Confirmar abono',
            ),
          ),
        ];
      },
    );
    if (ok == true) {
      await write(
        () => pos.payCredit(a, _cents(amount)!, ticket: debt?['ticket']),
        receipt: true,
      );
    }
  }

  Future<void> changeDebt(RecordMap debt, String action) async {
    final a = account;
    final adjust = action == 'adjust';
    var due = debt['due'] as String, amount = '', note = '';
    final ok = await showSheetForm<bool>(
      context,
      title: adjust ? 'Condonar deuda' : 'Cambiar fecha de pago',
      builder: (ctx, refresh) {
        final value = _cents(amount) ?? 0;
        final valid =
            note.trim().isNotEmpty &&
            (adjust
                ? value > 0 && value <= debt['outstanding']
                : due != debt['due']);
        return [
          Text(_who(a), style: bold(18)),
          _space,
          _metric(_debtLabel(debt['ticket']), debt['outstanding']),
          _space,
          if (adjust) ...[
            _amount(
              'Importe a condonar',
              amount,
              (v) => refresh(() => amount = v),
            ),
            _space,
            Text(
              'El saldo disminuye sin recibir efectivo. Esta condonación queda en el historial.',
              style: ctx.alertText,
            ),
          ] else
            _due(due, () async {
              final value = await _chooseDate(ctx, today, due);
              if (ctx.mounted && value != null) refresh(() => due = value);
            }),
          _space,
          _note((v) => refresh(() => note = v)),
          _space,
          FilledButton(
            onPressed: valid ? () => Navigator.pop(ctx, true) : null,
            child: Text(adjust ? 'Condonar ${money(value)}' : 'Guardar fecha'),
          ),
        ];
      },
    );
    if (ok == true) {
      await write(
        () => pos.manageCredit({
          'action': action,
          'id': a['id'],
          'version': a['version'],
          'ticket': debt['ticket'],
          if (adjust) 'amount': _cents(amount) else 'due': due,
          'note': note.trim(),
        }),
        sensitive: adjust,
      );
    }
  }

  Future<void> link() async {
    final a = account;
    final pending = a['invitePending'] == true;
    final unlink = pending || a['linked'] == true;
    final ok = await _confirm(
      context,
      pending
          ? '¿Cancelar el código?'
          : unlink
          ? '¿Desvincular Wallet?'
          : '¿Generar un código?',
      pending
          ? 'Ya no se podrá usar el código para vincular a ${_who(a)} con Wallet.'
          : unlink
          ? 'Esta Wallet dejará de consultar la cuenta de ${_who(a)}. El saldo se conserva.'
          : 'Comprueba que ${_who(a)} solicitó consultar su saldo y movimientos en Wallet.',
      pending
          ? 'Cancelar código'
          : unlink
          ? 'Desvincular'
          : 'Generar código',
    );
    if (ok) {
      await write(
        () => pos.manageCredit({
          'action': unlink ? 'unlink' : 'invite',
          'id': a['id'],
          'version': a['version'],
        }),
        invitation: !unlink,
      );
    }
  }

  Future<void> reverse(RecordMap event) async {
    final a = account;
    String? reason;
    final approved = await showSheetForm<bool>(
      context,
      title: 'Revertir el último abono',
      builder: (ctx, refresh) => [
        Text(_who(a), style: bold(18)),
        _space,
        _metric(_debtLabel(event['ticket']), -event['amount']),
        Text(
          "Movimiento #${event['id']} · ${date(event['at'])}",
          style: ctx.note,
        ),
        _space,
        Text(
          "Solo se revierte este importe y el saldo vuelve a aumentar. Entrega el efectivo cuando ${db.till} confirme el movimiento.",
          style: ctx.alertText,
        ),
        _space,
        DropdownButtonFormField<String>(
          isExpanded: true,
          decoration: const InputDecoration(labelText: 'Motivo'),
          initialValue: reason,
          items: [
            for (final label in reversalReasons)
              DropdownMenuItem(value: label, child: Text(label)),
          ],
          onChanged: (v) => refresh(() => reason = v),
        ),
        _space,
        FilledButton(
          onPressed: reason != null ? () => Navigator.pop(ctx, true) : null,
          child: Text("Revertir ${money(-event['amount'])}"),
        ),
      ],
    );
    if (approved == true) {
      await write(
        () => pos.reverseCredit(a, event, reason!),
        receipt: true,
        sensitive: true,
      );
    }
  }

  Future<void> earlier() async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final page = await pos.creditAccounts(selected, detail!['next']);
      if (page['account']['version'] != account['version']) {
        throw const PosFailure(409);
      }
      detail = {
        ...page,
        if (detail!.containsKey('reversible'))
          'reversible': detail!['reversible'],
        'events': [...rows(detail!['events']), ...rows(page['events'])],
      };
    } catch (e) {
      error = creditError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> enable(bool value) async {
    final ok = await _confirm(
      context,
      value ? '¿Activar fiado?' : '¿Pausar fiado?',
      value
          ? '${db.shop['name']} podrá entregar productos con saldo pendiente. El negocio asume el riesgo de cobro.'
          : 'Se detendrán las nuevas ventas fiadas. Podrás seguir registrando abonos.',
      value ? 'Activar' : 'Pausar',
    );
    if (ok) {
      await write(
        () => pos.manageCredit({'action': 'enable', 'enabled': value}),
      );
    }
  }

  Widget list(RecordMap data) {
    final query = normalizeSearch(search);
    final accounts = rows(data['accounts'])
        .where(
          (a) =>
              (!pastDue || a['overdue'] > 0) &&
              normalizeSearch(_who(a)).contains(query),
        )
        .toList();
    final enabled = data['enabled'] == true;
    return ListView.builder(
      padding: const EdgeInsets.all(16),
      itemCount: accounts.length + 1,
      itemBuilder: (ctx, index) {
        if (index == 0) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _card([
                Text(db.shop['name'], style: bold(18)),
                if (sale) ...[
                  _metric('Venta por entregar', total(db.lines)),
                ],
                if (!sale && db.isOwner) ...[
                  _space,
                  _metric('Por cobrar', data['balance']),
                  _metric(
                    'Vencido',
                    data['overdue'],
                    alert: data['overdue'] > 0,
                  ),
                  _space,
                  _metric('Fiado hoy', data['chargedToday']),
                  _metric('Abonos de hoy', data['paidToday']),
                  _ownerReport(data),
                ],
                if (db.isOwner && (!sale || !enabled))
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    value: enabled,
                    onChanged: enable,
                    title: const Text('Permitir ventas fiadas'),
                  ),
                if (!enabled)
                  Text(
                    'Fiado en pausa. Se conservan las cuentas y puedes recibir abonos.',
                    style: ctx.alertText,
                  ),
                if (db.isOwner && !sale)
                  OutlinedButton.icon(
                    onPressed: edit,
                    icon: const Icon(Icons.person_add_outlined),
                    label: const Text('Nuevo cliente'),
                  ),
              ]),
              if (!sale || enabled) ...[
                TextFormField(
                  initialValue: search,
                  decoration: const InputDecoration(
                    prefixIcon: Icon(Icons.search),
                    labelText: 'Buscar por nombre o número',
                  ),
                  onChanged: (v) => setState(() => search = v),
                ),
                if (!sale)
                  Align(
                    alignment: Alignment.centerLeft,
                    child: FilterChip(
                      selected: pastDue,
                      label: const Text('Solo vencidas'),
                      onSelected: (v) => setState(() => pastDue = v),
                    ),
                  ),
                if (accounts.isEmpty) const Text('Sin cuentas para mostrar.'),
              ],
            ],
          );
        }
        if (sale && !enabled) return const SizedBox.shrink();
        final a = accounts[index - 1];
        final blocked = a['blocked'] == true;
        final overdue = a['overdue'] > 0;
        final available =
            (a['limit'] - a['balance'] - (a['reserved'] ?? 0)) as int;
        return ListTile(
          tileColor: ctx.surface,
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 14,
            vertical: 4,
          ),
          title: Text(_who(a), style: bold(16)),
          subtitle: Text(
            [
              if (blocked) 'Bloqueada',
              if (a['disputed'] == true) 'Aclaración pendiente',
              if ((a['reserved'] ?? 0) > 0) "Reservado ${money(a['reserved'])}",
              if (overdue) "Vencido ${money(a['overdue'])}",
              if (!blocked && !overdue && a['nextDue'] != null)
                "Vence ${creditDate(a['nextDue'])}",
              "Saldo ${money(a['balance'])}",
              'Disponible ${money(available)}',
              if (db.isOwner && !sale && a['lastPayment'] is int)
                "Último abono ${date(a['lastPayment'])}",
            ].join(' · '),
            style: blocked || overdue ? ctx.alertText : ctx.note,
          ),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => sale ? checkout(a) : load(id: a['id']),
        );
      },
    );
  }

  Widget details() {
    final a = account;
    final events = rows(detail!['events']);
    final reversible = detail!.containsKey('reversible')
        ? events
              .where((e) => e['id'] is int && e['id'] == detail!['reversible'])
              .firstOrNull
        : events.firstOrNull;
    final canPay = db.can('sell') && a['balance'] > 0;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        _card([
          Text(_who(a), style: bold(20)),
          Text(db.shop['name'], style: context.note),
          _space,
          _metric('Saldo por cobrar', a['balance']),
          if ((a['reserved'] ?? 0) > 0)
            _metric('Cupo reservado', a['reserved']),
          _metric('Vencido', a['overdue'], alert: a['overdue'] > 0),
          _metric('Límite', a['limit']),
          if (db.isOwner && a['lastPayment'] is int)
            Text("Último abono ${date(a['lastPayment'])}", style: context.note),
          _space,
          if (a['blocked'] == true)
            Text('Nuevas compras bloqueadas.', style: context.alertText),
          if (canPay) ...[
            if (!db.open)
              Text(
                'Abre la caja para registrar un abono.',
                style: context.alertText,
              ),
            FilledButton(
              onPressed: db.open ? pay : null,
              child: const Text('Registrar abono'),
            ),
          ],
          if (db.isOwner) ...[
            OutlinedButton(
              onPressed: () => edit(a),
              child: const Text('Editar cuenta'),
            ),
            TextButton.icon(
              onPressed: link,
              icon: const Icon(Icons.account_balance_wallet_outlined),
              label: Text(
                a['invitePending'] == true
                    ? 'Cancelar código de Wallet'
                    : a['linked'] == true
                    ? 'Desvincular Wallet'
                    : 'Vincular con Wallet',
              ),
            ),
          ],
        ]),
        if (db.continuity && db.isOwner) ...accountTools(),
        Text('Saldos por cobrar', style: bold(18)),
        _space,
        if (debts.isEmpty) const Text('Sin saldos pendientes.'),
        for (final d in debts)
          _card([
            _metric(_debtLabel(d['ticket']), d['outstanding']),
            Text(
              "Fiado original ${money(d['original'])} · Vence ${creditDate(d['due'])}",
              style: context.note,
            ),
            Wrap(
              spacing: 8,
              children: [
                if (canPay && db.open)
                  TextButton(
                    onPressed: () => pay(d),
                    child: Text(
                      d['ticket'] < 0
                          ? 'Abonar al saldo inicial'
                          : 'Abonar a este ticket',
                    ),
                  ),
                if (db.isOwner) ...[
                  TextButton(
                    onPressed: () => changeDebt(d, 'reschedule'),
                    child: const Text('Cambiar fecha'),
                  ),
                  TextButton(
                    onPressed: () => changeDebt(d, 'adjust'),
                    child: const Text('Condonar'),
                  ),
                ],
              ],
            ),
          ]),
        _space,
        Text('Últimos movimientos', style: bold(18)),
        _space,
        if (events.isEmpty) const Text('Sin movimientos.'),
        if (reversible != null &&
            reversible['kind'] == 'Abono' &&
            db.isOwner &&
            db.open)
          TextButton(
            onPressed: () => reverse(reversible),
            child: const Text('Revertir el último abono'),
          ),
        for (final e in events)
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(
              "${e['kind']} · ${money(e['amount'])}",
              style: bold(16),
            ),
            subtitle: Text(
              [
                if (e['ticket'] != null) _debtLabel(e['ticket']),
                "Saldo ${money(e['balance'])}",
                date(e['at']),
                if ((e['box'] ?? '') != '') e['box'],
                if ((e['actor'] ?? '') != '') e['actor'],
                if ((e['note'] ?? '') != '') e['note'],
              ].join(' · '),
            ),
            trailing: const {'Abono', 'Reverso'}.contains(e['kind'])
                ? IconButton(
                    tooltip: 'Ver comprobante',
                    icon: const Icon(Icons.receipt_long_outlined),
                    onPressed: () =>
                        creditProof(context, db, [e], e['balance']),
                  )
                : null,
          ),
        if (detail!['next'] != null)
          OutlinedButton(
            onPressed: earlier,
            child: const Text('Ver movimientos anteriores'),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !busy && selected == null,
    onPopInvokedWithResult: (popped, _) {
      if (!popped && !busy && selected != null) load();
    },
    child: Scaffold(
      appBar: AppBar(
        title: Text(sale ? 'Vender fiado' : 'Fiado'),
        actions: [
          if (sale && db.isOwner && summary?['enabled'] == true)
            IconButton(
              onPressed: busy ? null : edit,
              tooltip: 'Nuevo cliente',
              icon: const Icon(Icons.person_add_outlined),
            ),
          if (db.continuity && db.isOwner && !sale)
            IconButton(
              onPressed: busy ? null : openPrepared,
              tooltip: 'Cupos sin conexión',
              icon: const Icon(Icons.offline_pin_outlined),
            ),
          IconButton(
            onPressed: busy ? null : () => load(id: selected),
            tooltip: 'Actualizar cuentas',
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
                : error != null
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(error!, style: context.alertText),
                          _space,
                          FilledButton(
                            onPressed: () => load(id: selected),
                            child: const Text('Actualizar cuentas'),
                          ),
                        ],
                      ),
                    ),
                  )
                : selected == null
                ? list(summary!)
                : details(),
          ),
        ),
      ),
    ),
  );
}

// Proofs use the branch, receipt IDs and amounts, never customer identity.
Future<void> creditProof(
  BuildContext context,
  Store db,
  List<RecordMap> events,
  int balance,
) async {
  final last = events.first;
  final reverse = last['kind'] == 'Reverso';
  final title = reverse ? 'Abono revertido' : 'Abono registrado';
  final amount = events.fold<int>(
    0,
    (sum, e) => sum + (e['amount'] as int).abs(),
  );
  final lines = [
    "${db.shop['name']} · ${last['box']}",
    date(last['at']),
    '${reverse ? "Efectivo a devolver" : "Efectivo recibido"} · ${money(amount)}',
    for (final e in events.reversed)
      "Movimiento #${e['id']} · ${_debtLabel(e['ticket'])} · ${money((e['amount'] as int).abs())}",
    'Saldo de la cuenta al registrar · ${money(balance)}',
  ];
  await showPointSheet<void>(
    context,
    builder: (ctx) => PointSheet(
      title: title,
      footer: FilledButton(
        onPressed: () => Navigator.pop(ctx),
        child: const Text('Listo'),
      ),
      children: [
        for (final line in lines)
          Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(line)),
        OutlinedButton.icon(
          onPressed: () async {
            try {
              final doc = pw.Document();
              doc.addPage(
                pw.MultiPage(
                  build: (_) => [
                    pw.Header(text: 'Cobrario · $title'),
                    for (final line in lines)
                      pw.Padding(
                        padding: const pw.EdgeInsets.only(bottom: 8),
                        child: pw.Text(line),
                      ),
                    pw.Text(ticketFooter),
                  ],
                ),
              );
              await Printing.sharePdf(
                bytes: await doc.save(),
                filename: "Cobrario-abono-${last['id']}.pdf",
              );
            } catch (_) {
              if (ctx.mounted) {
                ScaffoldMessenger.of(ctx).showSnackBar(
                  const SnackBar(
                    content: Text('No se pudo compartir el comprobante.'),
                  ),
                );
              }
            }
          },
          icon: const Icon(Icons.picture_as_pdf_outlined),
          label: const Text('Compartir comprobante'),
        ),
      ],
    ),
  );
}

String creditRefundSummary(RecordMap refund) {
  final int cancelled = refund['waivedReduction'] ?? 0;
  final int credit = (refund['creditReduction'] ?? 0) - cancelled;
  final int cash = refund['payments']?['Efectivo'] ?? 0;
  return [
    if (credit > 0) 'Se descuenta de la deuda ${money(credit)}',
    if (cancelled > 0) 'Condonación cancelada ${money(cancelled)}',
    'Efectivo a devolver ${money(cash)}',
  ].join(' · ');
}

class CreditRecovery extends StatefulWidget {
  final PosSync pos;
  final VoidCallback done;
  final Future<void> Function(bool)? leave;
  const CreditRecovery(this.pos, {super.key, required this.done, this.leave});

  @override
  State<CreditRecovery> createState() => _CreditRecoveryState();
}

class _CreditRecoveryState extends State<CreditRecovery> {
  late final draft = widget.pos.creditDraft!;
  String? message;
  bool busy = false;
  bool get sale => draft['path'] == 'sales';
  bool get refund => draft['path'] == 'refunds';
  bool get reverse => draft['body']['action'] == 'reverse';
  Future<void> recover() async {
    if (busy) return;
    setState(() => busy = true);
    final db = widget.pos.store;
    try {
      final result = await widget.pos.recoverCredit(
        authorize: () => confirmOperator(context, db, 'Confirmar movimiento'),
      );
      if (!mounted) return;
      if (!sale && !refund) {
        await creditProof(
          context,
          db,
          rows(result['events']),
          result['account']['balance'],
        );
      } else {
        await showDialog<void>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(
              sale ? 'Venta fiada confirmada' : 'Devolución confirmada',
            ),
            content: Text(
              sale
                  ? "Ticket #${result['id']} · ${money(result['total'])}"
                  : creditRefundSummary(result['refund']),
            ),
            actions: [
              if (sale)
                TextButton(
                  onPressed: () => showTicket(ctx, db, result),
                  child: const Text('Ver ticket'),
                ),
              FilledButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Listo'),
              ),
            ],
          ),
        );
      }
      if (mounted) widget.done();
    } catch (e) {
      if (!mounted) return;
      if (widget.pos.creditDraft == null) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(creditError(e))));
        widget.done();
        return;
      }
      setState(() => message = creditError(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Fiado por confirmar')),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          _card([
            Text(
              "${widget.pos.store.shop['name']} · ${draft['body']['box']}",
              style: context.note,
            ),
            _space,
            _metric(
              sale
                  ? 'Venta'
                  : refund
                  ? 'Devolución'
                  : reverse
                  ? 'Reverso'
                  : 'Abono',
              draft['amount'],
            ),
            if (sale) _metric('Efectivo inicial', draft['body']['received']),
            _space,
            Text(
              'Verifica el movimiento original con internet. Evita entregar mercancía, recibir o devolver dinero otra vez.',
              style: context.alertText,
            ),
            _space,
            SelectableText(
              "Referencia ${draft['body']['requestId']}",
              style: context.small,
            ),
            if (message != null) Text(message!, style: context.errorText),
            _space,
            FilledButton(
              onPressed: busy ? null : recover,
              child: Text(
                busy
                    ? 'Verificando…'
                    : 'Consultar y confirmar el intento original',
              ),
            ),
            if (widget.leave != null)
              TextButton(
                onPressed: busy ? null : () => widget.leave!(true),
                child: const Text('Cerrar sesión'),
              ),
          ]),
        ],
      ),
    ),
  );
}
