import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import 'business.dart' show expenseCategories;
import 'catalog_csv.dart';
import 'counter_common.dart';
import 'credit_views.dart';
import 'counter_printer.dart';
import 'point_sheet.dart';
import 'shared_screen.dart';
import 'store.dart';
import 'team.dart';
import 'theme.dart';
import 'ticket.dart';

const _kinds = {'in': 'Entrada', 'out': 'Retiro', 'expense': 'Gasto de caja'};
const _ages = {
  'current': 'Al corriente',
  'week': 'Atraso de 1 a 7 días',
  'month': 'Atraso de 8 a 30 días',
  'older': 'Más de 30 días',
};
String _difference(int value) => value == 0
    ? 'Sin diferencia'
    : value > 0
    ? 'Sobrante ${money(value)}'
    : 'Faltante ${money(-value)}';

Future<void> cashProof(
  BuildContext context,
  Store db,
  RecordMap data, {
  bool printable = true,
}) async {
  final cut = data['kind'] == null;
  final title = cut ? 'Corte de caja' : _kinds[data['kind']]!;
  final String box = data[cut ? 'name' : 'box'] ?? db.till;
  List<String> pieces(dynamic raw) {
    if (raw is! Map) return [];
    return [
      for (final value in cashValues)
        if ((raw['$value'] ?? 0) > 0) "${money(value)} × ${raw['$value']}",
    ];
  }

  final lines = [
    "#${data['id']} · $box",
    "${data['actor'] ?? db.actor} · ${date(data['at'])}",
    if (cut) ...[
      if (data['firstCount'] is int)
        "Primer conteo ${money(data['firstCount'])}",
      ...pieces(data['firstPieces']),
      "Conteo final ${money(data['count'])}",
      ...pieces(data['pieces']),
      "Esperado ${money(data['expected'])}",
      _difference(data['difference']),
    ] else ...[
      "${data['concept']}",
      if (data['category'] != null) "${data['category']}",
      "${data['kind'] == 'in' ? 'Entra a caja' : 'Sale de caja'} ${money(data['amount'])}",
    ],
    "Turno ${data['shiftId']}",
  ];
  await showSheetForm<void>(
    context,
    title: title,
    builder: (ctx, refresh) => [
      for (final line in lines)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Text(line),
        ),
      if (printable) ...[
        counterGap,
        printerControl(db, box: box, title: title, lines: lines),
      ],
      counterGap,
      FilledButton(
        onPressed: () => Navigator.pop(ctx),
        child: const Text('Listo'),
      ),
    ],
  );
}

class CashDesk extends StatefulWidget {
  final Store db;
  final Future<void> Function()? choose;
  final bool allBoxes;
  final String? initialBox, initialDay;
  const CashDesk(
    this.db, {
    super.key,
    this.choose,
    this.allBoxes = false,
    this.initialBox,
    this.initialDay,
  });
  @override
  State<CashDesk> createState() => _DeskState();
}

class _DeskState extends State<CashDesk> {
  Store get db => widget.db;
  PosSync get pos => db.pos!;
  late String branch = pos.api.branch!;
  late String? box = widget.initialBox ?? (widget.allBoxes ? null : db.till);
  Object? actor;
  String? age, from, to, error;
  RecordMap? data;
  bool busy = false;
  bool get current => branch == pos.api.branch;
  bool get selected => current && box == db.till;
  bool get access => db.can('tills');
  @override
  void initState() {
    super.initState();
    from = to = widget.initialDay;
    if (access) load();
  }

  Future<void> load() async {
    if (!mounted || busy || !access) return;
    setState(() {
      busy = true;
      error = null;
      data = null;
    });
    try {
      data = await pos.cashList(
        box: box,
        from: from,
        to: to,
        actor: actor,
        age: age,
        branch: current ? null : pos.api.select(branch),
      );
    } catch (e) {
      error = counterError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> shared(bool enabled) async {
    if (!await confirmCounter(
      context,
      enabled ? '¿Compartir el equipo?' : '¿Usar equipo individual?',
      enabled
          ? 'La sucursal se bloqueará tras cinco minutos sin uso. Fiado, descuentos y salidas de efectivo pedirán la contraseña del operador. Para desbloquear hace falta internet.'
          : 'Todos los equipos de esta sucursal dejarán de pedir la confirmación adicional y de bloquearse por inactividad.',
      enabled ? 'Activar' : 'Desactivar',
    )) {
      return;
    }
    if (!mounted) return;
    if (!enabled &&
        !await confirmOperator(context, db, 'Confirmar cambio de seguridad')) {
      return;
    }
    if (!mounted) return;
    setState(() => busy = true);
    try {
      await pos.counterChange({'action': 'shared', 'enabled': enabled});
      error = null;
    } catch (e) {
      error = counterError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> move(String kind) async {
    var raw = '', concept = '', category = expenseCategories.first;
    final yes = await showSheetForm<bool>(
      context,
      title: _kinds[kind]!,
      builder: (ctx, refresh) {
        final amount = counterMoney(raw) ?? 0;
        return [
          Text("${db.actor} · ${db.till}", style: bold(16)),
          Text(switch (kind) {
            'in' => 'Efectivo que entra a la caja fuera de una venta.',
            'out' => 'Efectivo para entregar o resguardar. No se registrará como gasto.',
            _ => 'Se descontará de la caja y quedará en gastos una sola vez.',
          }, style: ctx.note),
          counterGap,
          TextFormField(
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: const InputDecoration(
              labelText: 'Importe',
              prefixText: r'$ ',
            ),
            onChanged: (v) => refresh(() => raw = v),
          ),
          counterGap,
          TextFormField(
            maxLength: 100,
            decoration: InputDecoration(
              labelText: kind == 'in'
                  ? 'Origen del efectivo'
                  : 'Concepto o destino',
            ),
            onChanged: (v) => refresh(() => concept = v),
          ),
          if (kind == 'expense')
            DropdownButtonFormField<String>(
              initialValue: category,
              decoration: const InputDecoration(labelText: 'Categoría'),
              items: [
                for (final c in expenseCategories)
                  DropdownMenuItem(value: c, child: Text(c)),
              ],
              onChanged: (v) => refresh(() => category = v!),
            ),
          counterGap,
          FilledButton(
            onPressed: amount > 0 && concept.trim().isNotEmpty
                ? () => Navigator.pop(ctx, true)
                : null,
            child: Text('Confirmar ${money(amount)}'),
          ),
        ];
      },
    );
    if (yes != true || !mounted) return;
    if (kind != 'in' &&
        !await confirmOperator(
          context,
          db,
          'Autorizar ${_kinds[kind]!.toLowerCase()}',
        )) {
      return;
    }
    await commit(
      () => pos.cashAction(
        kind,
        amount: counterMoney(raw),
        concept: concept,
        category: kind == 'expense' ? category : null,
      ),
    );
  }

  Future<void> commit(Future<RecordMap> Function() action) async {
    if (!mounted || busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = await action();
      if (!mounted) return;
      setState(() => busy = false);
      if (result['recount'] == true) {
        await showDialog<void>(
          context: context,
          builder: (ctx) => AlertDialog(
            scrollable: true,
            title: const Text('Vuelve a contar'),
            content: const Text(
              'El primer conteo quedó registrado. Cuenta de nuevo los billetes y monedas antes de cerrar el turno.',
            ),
            actions: [
              FilledButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Entendido'),
              ),
            ],
          ),
        );
      } else {
        await cashProof(context, db, result);
      }
      await load();
    } catch (e) {
      if (!mounted) return;
      if (pos.counterDraft != null) {
        Navigator.of(context).popUntil((route) => route.isFirst);
        return;
      }
      setState(() => error = counterError(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> count(int? firstId) async {
    final pieces = await Navigator.push<Map<String, int>>(
      context,
      MaterialPageRoute(
        builder: (_) => BlindCount(box: db.till, recount: firstId != null),
      ),
    );
    if (pieces != null) {
      await commit(
        () => pos.cashAction('count', pieces: pieces, firstId: firstId),
      );
    }
  }

  Future<void> filter() async {
    var branchId = branch,
        register = box,
        operator = actor,
        bucket = age,
        start = from,
        end = to;
    final branches = rows(pos.profile['branches']),
        actors = rows(data?['actors'] ?? []);
    final today = DateTime.parse(data?['today'] ?? posDate(DateTime.now()));
    final ok = await showSheetForm<bool>(
      context,
      title: 'Filtrar historial',
      builder: (ctx, refresh) {
        final sameBranch = branchId == pos.api.branch;
        Future<void> chooseDate(bool first) async {
          final day = await showDatePicker(
            context: ctx,
            firstDate: DateTime(2000),
            lastDate: today,
            initialDate: DateTime.parse(
              (first ? start : end) ?? posDate(today),
            ),
            cancelText: 'Cancelar',
            confirmText: 'Elegir',
          );
          if (day != null && ctx.mounted) {
            refresh(() {
              if (first) {
                start = posDate(day);
                end ??= posDate(today);
              } else {
                end = posDate(day);
                start ??= end;
              }
            });
          }
        }

        return [
          if (db.isOwner && branches.length > 1) ...[
            DropdownButtonFormField<String>(
              initialValue: branchId,
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Sucursal'),
              items: [
                for (final b in branches)
                  DropdownMenuItem<String>(
                    value: b['id'],
                    child: Text(b['name']),
                  ),
              ],
              onChanged: (v) => refresh(() {
                branchId = v!;
                register = null;
                operator = null;
              }),
            ),
            counterGap,
          ],
          if (sameBranch) ...[
            DropdownButtonFormField<String>(
              initialValue: register ?? '',
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Caja'),
              items: [
                const DropdownMenuItem(
                  value: '',
                  child: Text('Todas las cajas'),
                ),
                for (final b in db.shop['tills'])
                  DropdownMenuItem<String>(value: b, child: Text(b)),
              ],
              onChanged: (v) => refresh(() => register = v == '' ? null : v),
            ),
            counterGap,
          ],
          if (db.isOwner) ...[
            if (branchId == branch && actors.isNotEmpty) ...[
              DropdownButtonFormField<Object>(
                initialValue: operator ?? '',
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Operador'),
                items: [
                  const DropdownMenuItem(
                    value: '',
                    child: Text('Todo el equipo'),
                  ),
                  for (final a in actors)
                    DropdownMenuItem<Object>(
                      value: a['id'],
                      child: Text(a['name']),
                    ),
                ],
                onChanged: (v) => refresh(() => operator = v == '' ? null : v),
              ),
              counterGap,
            ],
            DropdownButtonFormField<String>(
              initialValue: bucket ?? '',
              isExpanded: true,
              decoration: const InputDecoration(
                labelText: 'Antigüedad de cartera',
              ),
              items: [
                const DropdownMenuItem(
                  value: '',
                  child: Text('Todos los saldos'),
                ),
                for (final e in _ages.entries)
                  DropdownMenuItem(value: e.key, child: Text(e.value)),
              ],
              onChanged: (v) => refresh(() => bucket = v == '' ? null : v),
            ),
            counterGap,
          ],
          OutlinedButton(
            onPressed: () => chooseDate(true),
            child: Text(
              "Desde · ${start == null ? 'Hoy' : creditDate(start!)}",
            ),
          ),
          OutlinedButton(
            onPressed: () => chooseDate(false),
            child: Text("Hasta · ${end == null ? 'Hoy' : creditDate(end!)}"),
          ),
          if (start != null && end != null && start!.compareTo(end!) > 0)
            Text(
              'La fecha inicial debe ir antes de la final.',
              style: ctx.alertText,
            ),
          counterGap,
          FilledButton(
            onPressed:
                start != null && end != null && start!.compareTo(end!) > 0
                ? null
                : () => Navigator.pop(ctx, true),
            child: const Text('Ver resultados'),
          ),
          TextButton(
            onPressed: () {
              branchId = pos.api.branch!;
              register = db.till;
              operator = null;
              bucket = start = end = null;
              Navigator.pop(ctx, true);
            },
            child: const Text('Hoy en mi caja'),
          ),
        ];
      },
    );
    if (ok == true && mounted) {
      branch = branchId;
      box = register;
      actor = operator;
      age = bucket;
      from = start;
      to = end;
      await load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final report = data;
    final summary = report?['summary'];
    final cuts = rows(report?['cuts'] ?? []),
        movements = rows(report?['movements'] ?? []);
    final selectedBranch = rows(pos.profile['branches'])
        .where((b) => b['id'] == branch)
        .firstOrNull;
    final selectedOperator = rows(report?['actors'] ?? [])
        .where((a) => a['id'] == actor)
        .firstOrNull;
    final int? first = selected ? (report?['firstId']) : null;
    final pending = selected && report?['pendingFirst'] == true;
    final editable =
        access &&
        db.open &&
        db.cart.isEmpty &&
        db.wallet == null &&
        pos.pending == 0;
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Caja'),
          actions: [
            if (access)
              IconButton(
                tooltip: 'Actualizar caja',
                onPressed: busy ? null : load,
                icon: const Icon(Icons.refresh),
              ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 760),
              child: busy
                  ? const Center(child: CircularProgressIndicator())
                  : ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        if (error != null) ...[
                          Text(error!, style: context.alertText),
                          counterGap,
                        ],
                        counterCard([
                          Text(
                            "${db.shop['name']} · ${db.till}",
                            style: bold(18),
                          ),
                          Text(
                            "${db.actor} · ${db.open ? 'Turno abierto' : 'Caja cerrada'}",
                            style: context.note,
                          ),
                          if (widget.choose != null)
                            TextButton.icon(
                              onPressed: () async {
                                await widget.choose!();
                                if (mounted) {
                                  box = db.till;
                                  branch = pos.api.branch!;
                                  actor = null;
                                  from = to = age = null;
                                  setState(() {});
                                  await load();
                                }
                              },
                              icon: const Icon(Icons.swap_horiz),
                              label: Text(
                                db.open
                                    ? 'Cambiar de caja'
                                    : 'Abrir o cambiar caja',
                              ),
                            ),
                          if (access && db.open) ...[
                            if (!editable)
                              Text(
                                'Termina o pausa la venta y sincroniza los pendientes para mover efectivo o cerrar.',
                                style: context.alertText,
                              ),
                            if (!selected)
                              TextButton(
                                onPressed: () {
                                  branch = pos.api.branch!;
                                  box = db.till;
                                  actor = null;
                                  from = to = age = null;
                                  load();
                                },
                                child: const Text('Volver a mi caja'),
                              )
                            else if (report != null) ...[
                              if (first == null && !pending)
                                Wrap(
                                  spacing: 8,
                                  runSpacing: 4,
                                  children: [
                                    for (final e in _kinds.entries)
                                      if (e.key != 'expense' ||
                                          db.can('finance'))
                                        OutlinedButton(
                                          onPressed: editable
                                              ? () => move(e.key)
                                              : null,
                                          child: Text(e.value),
                                        ),
                                  ],
                                ),
                              if (pos.preparedCredit.any(
                                (r) => r['box'] == box,
                              )) ...[
                                Text(
                                  'Sincroniza los folios y libera el cupo reservado antes del corte.',
                                  style: context.alertText,
                                ),
                                OutlinedButton(
                                  onPressed: () async {
                                    await Navigator.push(
                                      context,
                                      MaterialPageRoute<void>(
                                        builder: (_) => ReservedSales(db),
                                      ),
                                    );
                                    if (mounted) await load();
                                  },
                                  child: const Text('Revisar cupos'),
                                ),
                              ] else if (pending && first == null)
                                Text(
                                  'Otro operador inició el conteo. Debe terminarlo desde su cuenta.',
                                  style: context.alertText,
                                )
                              else ...[
                                if (first != null)
                                  Text(
                                    'Falta el segundo conteo para cerrar el turno.',
                                    style: context.alertText,
                                  ),
                                counterGap,
                                FilledButton.icon(
                                  onPressed: editable
                                      ? () => count(first)
                                      : null,
                                  icon: const Icon(Icons.calculate_outlined),
                                  label: Text(
                                    first == null
                                        ? 'Contar y cerrar turno'
                                        : 'Segundo conteo',
                                  ),
                                ),
                              ],
                            ],
                          ],
                        ]),
                        if (access) ...[
                          ListTile(
                            contentPadding: EdgeInsets.zero,
                            title: Text('Historial de caja', style: bold(18)),
                            trailing: TextButton.icon(
                              onPressed: filter,
                              icon: const Icon(Icons.tune),
                              label: const Text('Filtros'),
                            ),
                          ),
                          Text(
                            [
                              selectedBranch?['name'] ?? branch,
                              box ?? 'Todas las cajas',
                              if (from == null)
                                'Hoy'
                              else
                                '${creditDate(from!)} – ${creditDate(to!)}',
                              if (selectedOperator != null)
                                selectedOperator['name'],
                              if (age != null) _ages[age],
                            ].join(' · '),
                            style: context.note,
                          ),
                          counterGap,
                          if (db.isOwner &&
                              cuts.any((c) => c['difference'] != 0)) ...[
                            Text(
                              'Hay cortes con diferencias. Revisa los dos conteos en cada comprobante.',
                              style: context.alertText,
                            ),
                            counterGap,
                          ],
                          if (db.isOwner &&
                              actor != null &&
                              report?['partialAttribution'] == true) ...[
                            Text(
                              'Hay cobros o devoluciones anteriores sin operador. Selecciona Todo el equipo para ver los totales.',
                              style: context.alertText,
                            ),
                            counterGap,
                          ],
                          if (summary is RecordMap && db.isOwner)
                            counterCard([
                              counterMetric('Vendido', summary['sold']),
                              counterMetric('Cobrado', summary['collected']),
                              if (summary['cash'] is int)
                                counterMetric(
                                  'Efectivo cobrado',
                                  summary['cash'],
                                ),
                              counterMetric('Fiado nuevo', summary['charged']),
                              counterMetric(
                                'Abonos recuperados',
                                summary['paid'],
                              ),
                              const Divider(),
                              counterMetric('Entradas', summary['incoming']),
                              counterMetric('Retiros', summary['outgoing']),
                              counterMetric(
                                'Gastos de caja',
                                summary['expenses'],
                              ),
                              counterMetric(
                                'Diferencia',
                                summary['difference'],
                                alert: summary['difference'] != 0,
                              ),
                              const Divider(),
                              Text(
                                'Cartera al cierre del periodo',
                                style: bold(16),
                              ),
                              counterMetric('Por cobrar', summary['balance']),
                              counterMetric(
                                'Vencido',
                                summary['overdue'],
                                alert: summary['overdue'] > 0,
                              ),
                            ]),
                          if (report != null &&
                              cuts.isEmpty &&
                              movements.isEmpty)
                            const Text(
                              'Sin movimientos ni cortes en el periodo.',
                            ),
                          if (report?['truncated'] == true)
                            Text(
                              'Se muestran hasta 500 registros por lista. Acota las fechas para ver el resto. El resumen incluye todo el periodo.',
                              style: context.alertText,
                            ),
                          for (final c in cuts)
                            ListTile(
                              contentPadding: EdgeInsets.zero,
                              title: Text("Corte #${c['id']} · ${c['name']}"),
                              subtitle: Text(
                                "${date(c['at'])} · ${c['actor']}\n${_difference(c['difference'])}",
                                style: c['difference'] != 0
                                    ? context.alertText
                                    : context.note,
                              ),
                              trailing: const Icon(Icons.receipt_long_outlined),
                              onTap: () =>
                                  cashProof(context, db, c, printable: current),
                            ),
                          for (final m in movements)
                            ListTile(
                              contentPadding: EdgeInsets.zero,
                              title: Text(
                                "${_kinds[m['kind']]} · ${money(m['amount'])}",
                              ),
                              subtitle: Text(
                                "${m['concept']} · ${m['actor']} · ${date(m['at'])}",
                              ),
                              trailing: const Icon(Icons.receipt_long_outlined),
                              onTap: () =>
                                  cashProof(context, db, m, printable: current),
                            ),
                        ],
                        counterGap,
                        counterCard([
                          Text('Equipo de caja', style: bold(18)),
                          counterGap,
                          printerControl(db),
                          if (db.isOwner)
                            SwitchListTile(
                              contentPadding: EdgeInsets.zero,
                              title: const Text('Equipo compartido'),
                              subtitle: const Text(
                                'Bloqueo tras 5 minutos y confirmación de operaciones sensibles.',
                              ),
                              value: db.sharedRegister,
                              onChanged: shared,
                            ),
                          if (db.sharedRegister)
                            OutlinedButton.icon(
                              onPressed: SharedScreen.of(context)?.lock,
                              icon: const Icon(Icons.lock_outline),
                              label: const Text('Bloquear ahora'),
                            ),
                        ]),
                      ],
                    ),
            ),
          ),
        ),
      ),
    );
  }
}

class BlindCount extends StatefulWidget {
  final String box;
  final bool recount;
  const BlindCount({super.key, required this.box, this.recount = false});
  @override
  State<BlindCount> createState() => _CountState();
}

class _CountState extends State<BlindCount> {
  final pieces = <String, int>{};
  bool confirmed = false;
  int get total => countedCash(pieces);

  Widget group(String title, Iterable<int> values) => LayoutBuilder(
    builder: (context, constraints) {
      final width = constraints.maxWidth;
      final columns =
          width >= 288 && MediaQuery.textScalerOf(context).scale(16) <= 18;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 12, bottom: 8),
            child: Text(title, style: bold(17)),
          ),
          Wrap(
            spacing: 12,
            runSpacing: 8,
            children: [
              for (final value in values)
                SizedBox(
                  width: columns ? (width - 12) / 2 : width,
                  child: Row(
                    children: [
                      Expanded(
                        child: ExcludeSemantics(
                          child: Text(
                            value >= 100 ? '\$${value ~/ 100}' : '$value ¢',
                            style: bold(16),
                          ),
                        ),
                      ),
                      SizedBox(
                        width: columns ? (width < 320 ? 78 : 90) : 114,
                        child: Semantics(
                          label: 'Piezas de ${money(value)}',
                          child: TextFormField(
                            key: ValueKey(value),
                            initialValue: pieces['$value']?.toString() ?? '',
                            textAlign: TextAlign.center,
                            decoration: const InputDecoration(
                              hintText: '0',
                              isDense: true,
                              contentPadding: EdgeInsets.symmetric(
                                vertical: 14,
                                horizontal: 6,
                              ),
                            ),
                            textInputAction: value == cashValues.last
                                ? TextInputAction.done
                                : TextInputAction.next,
                            keyboardType: TextInputType.number,
                            inputFormatters: [
                              FilteringTextInputFormatter.digitsOnly,
                              LengthLimitingTextInputFormatter(5),
                            ],
                            onChanged: (raw) => setState(() {
                              pieces['$value'] = int.tryParse(raw) ?? 0;
                            }),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ],
      );
    },
  );

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.recount ? 'Segundo conteo' : 'Contar efectivo'),
    ),
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 540),
          child: Column(
            children: [
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    Text(widget.box, style: bold(18)),
                    Text(
                      'Cuenta también el fondo inicial. Anota cuántas piezas tienes de cada valor.',
                      style: context.note,
                    ),
                    group('Billetes', cashValues.where((v) => v >= 2000)),
                    group('Monedas', cashValues.where((v) => v < 2000)),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    counterMetric('Efectivo contado', total),
                    counterGap,
                    FilledButton(
                      onPressed: confirmed
                          ? null
                          : () async {
                              final value = total;
                              final approved = await confirmCounter(
                                context,
                                widget.recount
                                    ? '¿Cerrar con el segundo conteo?'
                                    : '¿Confirmar el conteo?',
                                'Contaste ${money(value)} en ${widget.box}. El registro no se podrá editar.',
                                'Confirmar conteo',
                              );
                              if (!context.mounted ||
                                  !approved ||
                                  confirmed ||
                                  value != total) {
                                return;
                              }
                              confirmed = true;
                              Navigator.pop(context, {'100': 0, ...pieces});
                            },
                      child: const Text('Revisar conteo'),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

class CounterRecovery extends StatefulWidget {
  final Store db;
  final VoidCallback done;
  final Future<void> Function(bool)? leave;
  const CounterRecovery(this.db, {super.key, required this.done, this.leave});
  @override
  State<CounterRecovery> createState() => _RecoveryState();
}

class _RecoveryState extends State<CounterRecovery> {
  late final draft = widget.db.pos!.counterDraft!;
  bool busy = false;
  String? error;
  Future<void> retry() async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final record = await widget.db.pos!.recoverCounter(
        authorize: () =>
            confirmOperator(context, widget.db, 'Confirmar reintento'),
      );
      if (!mounted) return;
      setState(() => busy = false);
      if (draft['path'] == 'sales') {
        await showTicket(context, widget.db, record);
      } else if (record['recount'] == true) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'El primer conteo se guardó. Haz el segundo desde Caja.',
            ),
          ),
        );
      } else {
        await cashProof(context, widget.db, record);
      }
      if (mounted) widget.done();
    } catch (e) {
      if (!mounted) return;
      if (widget.db.pos!.counterDraft == null) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(counterError(e))));
        widget.done();
      } else {
        setState(() => error = counterError(e));
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final body = draft['body'];
    return Scaffold(
      appBar: AppBar(title: const Text('Confirmar operación')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Text(
              "${body['box']} · ${body['external'] != null
                  ? 'Pago externo'
                  : body['containers'] != null
                  ? 'Venta con envases'
                  : draft['path'] == 'sales' && retailTicket(body)
                  ? 'Venta de mostrador'
                  : draft['path'] == 'sales'
                  ? 'Venta con descuento'
                  : _kinds[body['action']] ?? 'Corte de caja'}",
              style: bold(18),
            ),
            if (body['amount'] is int) counterMetric('Importe', body['amount']),
            if (body['containers'] != null) ...[
              counterMetric(
                'Depósito adicional',
                containerTotal(rows(body['containers'])),
              ),
              const Text('No repitas el cobro de mercancía ni el depósito.'),
            ],
            if (body['external'] != null) ...[
              counterMetric(
                externalMethod((body['payments'] as Map).keys.single),
                body['received'],
              ),
              Text("Referencia de pago · ${body['external']['reference']}"),
              const Text('No repitas el cobro en el banco o la terminal.'),
            ],
            counterGap,
            const Text(
              'Consulta el resultado original con internet antes de continuar. No vuelvas a entregar ni recibir dinero. Si falta la operación, se enviará con la misma referencia.',
            ),
            counterGap,
            SelectableText(
              "Referencia ${body['requestId']}",
              style: context.note,
            ),
            if (error != null) Text(error!, style: context.alertText),
            counterGap,
            FilledButton(
              onPressed: busy ? null : retry,
              child: Text(busy ? 'Verificando…' : 'Verificar y reintentar'),
            ),
            if (widget.leave != null)
              TextButton(
                onPressed: busy ? null : () => widget.leave!(true),
                child: const Text('Cerrar sesión'),
              ),
          ],
        ),
      ),
    );
  }
}
