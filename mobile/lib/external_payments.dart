import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'catalog_csv.dart';
import 'categories.dart' show inventoryKey;
import 'counter_catalog.dart' show readCsvFile;
import 'counter_common.dart';
import 'counter_printer.dart';
import 'point_sheet.dart';
import 'shared_screen.dart';
import 'store.dart';
import 'team.dart';
import 'theme.dart';

const statementTemplate =
    'medio,referencia,importe\nTransferencia,TR-000123,120.50\nTarjeta,T-123456,48.00';

CatalogPreview readStatement(String source) {
  final lines = source
      .replaceFirst(RegExp('^\uFEFF'), '')
      .replaceFirst(RegExp(r'[\r\n]+$'), '')
      .split(RegExp(r'\r\n|\r|\n'));
  if (lines.length < 2 || lines.length > 501) {
    throw const FormatException('Usa entre 1 y 500 movimientos.');
  }
  final sep = lines.first.contains(';')
      ? ';'
      : lines.first.contains('\t')
      ? '\t'
      : ',';
  final cols = csvFields(lines.first, sep).map(inventoryKey).toList();
  if (cols.length != 3 ||
      !{'medio', 'referencia', 'importe'}.every(cols.contains)) {
    throw const FormatException(
      'Conserva solo medio, referencia e importe. Omite nombres y datos de cuenta.',
    );
  }
  final items = <RecordMap>[], errors = <RecordMap>[], seen = <String>{};
  for (var i = 1; i < lines.length; i++) {
    try {
      final cells = csvFields(lines[i], sep);
      if (cells.length != 3) {
        throw const FormatException('Revisa las tres columnas.');
      }
      final row = Map<String, String>.fromIterables(cols, cells);
      final method = switch (inventoryKey(row['medio']!)) {
        'transferencia' || 'spei' => 'Transferencia',
        'tarjeta' || 'terminal' || 'terminal externa' => 'Tarjeta',
        _ => throw const FormatException('Indica Transferencia o Tarjeta.'),
      };
      final ref = row['referencia']!;
      if (!validReference(ref)) {
        throw const FormatException(
          'Referencia de 3 a 80 caracteres, sin espacios.',
        );
      }
      if (!seen.add(ref.toUpperCase())) {
        throw const FormatException('Referencia repetida.');
      }
      final cents = counterMoney(row['importe']!);
      if (cents == null || cents <= 0) {
        throw const FormatException('Revisa el importe en pesos.');
      }
      items.add({'method': method, 'reference': ref, 'amount': cents});
    } on FormatException catch (e) {
      errors.add({'row': i, 'message': e.message});
    }
  }
  return CatalogPreview(items, errors);
}

Future<RecordMap?> collectExternal(BuildContext context, Store db) async {
  var method = 'Transferencia', ref = '';
  var verified = false;
  final amount = total(db.lines);
  final ok = await showSheetForm<bool>(
    context,
    title: 'Pago externo',
    builder: (ctx, refresh) => [
      Text(money(amount), style: bold(26, ctx.accent)),
      counterGap,
      const Text(
        'Comprueba el importe y la referencia en tu banco o terminal. Una captura de pantalla no acredita el pago.',
      ),
      for (final kind in ['Transferencia', 'Tarjeta'])
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: Icon(
            method == kind
                ? Icons.radio_button_checked
                : Icons.radio_button_off,
            color: ctx.accent,
          ),
          title: Text(externalMethod(kind)),
          onTap: () => refresh(() {
            method = kind;
            verified = false;
          }),
        ),
      TextFormField(
        maxLength: 80,
        autocorrect: false,
        enableSuggestions: false,
        decoration: InputDecoration(
          labelText: 'Referencia de operación',
          helperText: 'Sin datos de tarjeta, nombres ni cuentas.',
          helperMaxLines: 2,
          errorText: ref.isNotEmpty && !validReference(ref.trim())
              ? 'Usa 3 a 80 letras, números o . - _ /'
              : null,
          errorMaxLines: 2,
        ),
        onChanged: (v) => refresh(() {
          ref = v;
          verified = false;
        }),
      ),
      CheckboxListTile(
        contentPadding: EdgeInsets.zero,
        controlAffinity: ListTileControlAffinity.leading,
        title: Text(
          "Verifiqué ${money(amount)} en ${method == 'Transferencia' ? 'mi banco' : 'la terminal'}",
        ),
        subtitle: const Text('La conciliación con el extracto es posterior.'),
        value: verified,
        onChanged: (v) => refresh(() => verified = v == true),
      ),
      counterGap,
      FilledButton(
        onPressed: verified && validReference(ref.trim())
            ? () => Navigator.pop(ctx, true)
            : null,
        child: const Text('Registrar pago externo'),
      ),
    ],
  );
  if (!context.mounted || ok != true) return null;
  if (db.discounts.isNotEmpty &&
      !await confirmOperator(context, db, 'Autorizar descuento')) {
    return null;
  }
  if (!context.mounted || amount != total(db.lines)) return null;
  final ticket = await db.pos!.externalSale(method, ref, verified: verified);
  if (context.mounted && ModalRoute.isCurrentOf(context) == true) {
    await showSheetForm<void>(
      context,
      title: 'Pago externo registrado',
      builder: (ctx, refresh) => [
        Text("Ticket #${ticket['id']} · ${money(amount)}", style: bold(19)),
        counterGap,
        Text("${externalMethod(method)} · $ref"),
        const Text(
          'Verificación manual. Pendiente de conciliar con el extracto.',
        ),
        counterGap,
        printerControl(db, sale: ticket, fresh: true),
        counterGap,
        FilledButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Listo'),
        ),
      ],
    );
  }
  return ticket;
}

class ExternalPayments extends StatefulWidget {
  final Store db;
  const ExternalPayments(this.db, {super.key});
  @override
  State<ExternalPayments> createState() => _ExternalState();
}

class _ExternalState extends State<ExternalPayments> {
  PosSync get pos => widget.db.pos!;
  RecordMap? report, checked;
  List<RecordMap> items = [], errors = [];
  bool busy = false, unmatched = true;
  String? problem, notice;

  @override
  void initState() {
    super.initState();
    run(load);
  }

  Future<void> run(Future<void> Function() cb) async {
    if (busy || !mounted) return;
    setState(() {
      busy = true;
      notice = problem = null;
    });
    try {
      await cb();
    } catch (e) {
      if (mounted && pos.continuityDraft != null) {
        Navigator.of(context).popUntil((r) => r.isFirst);
      } else {
        problem = e is PosFailure && e.status == 409
            ? 'Cambió el estado de una referencia. Vuelve a revisar el extracto.'
            : counterError(e);
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> load() async {
    items = [];
    errors = [];
    checked = null;
    report = await pos.continuityList();
  }

  Future<void> inspect(String raw) async {
    checked = null;
    items = [];
    errors = [];
    final preview = readStatement(raw);
    if (!preview.valid) {
      errors = preview.errors;
      return;
    }
    final data = await pos.continuityList(statement: preview.items);
    errors = rows(data['errors']);
    if (errors.isNotEmpty) return;
    if (data['valid'] != true ||
        data['count'] != preview.items.length ||
        data['tickets'] is! List ||
        data['tickets'].length != preview.items.length ||
        data['total'] !=
            preview.items.fold<int>(0, (s, e) => s + (e['amount'] as int))) {
      throw const PosFailure(502);
    }
    items = preview.items;
    checked = data;
  }

  Future<void> paste() async {
    var value = '';
    final csv = await showSheetForm<String>(
      context,
      title: 'Pegar extracto',
      builder: (ctx, refresh) => [
        const Text(
          'Copia solo las columnas medio, referencia e importe. Conserva los ceros a la izquierda.',
        ),
        counterGap,
        TextFormField(
          minLines: 4,
          maxLines: 8,
          autocorrect: false,
          enableSuggestions: false,
          onChanged: (v) => value = v,
        ),
        counterGap,
        FilledButton(
          onPressed: () => Navigator.pop(ctx, value),
          child: const Text('Comparar con ventas'),
        ),
      ],
    );
    if (csv != null) await run(() => inspect(csv));
  }

  Future<void> reconcile() async {
    final data = checked;
    if (data == null ||
        items.isEmpty ||
        !await confirmCounter(
          context,
          '¿Conciliar extracto?',
          "${data['count']} operaciones por ${money(data['total'])}. Cada referencia solo se puede conciliar una vez.",
          'Confirmar conciliación',
        )) {
      return;
    }
    await run(() async {
      final reply = await pos.continuityChange({
        'action': 'match',
        'rows': items,
      });
      notice =
          "Conciliación #${reply['id']} · ${reply['count']} operaciones por ${money(reply['total'])}.";
      await load();
    });
  }

  @override
  Widget build(BuildContext context) {
    final movements = rows(report?['external'] ?? []);
    final filtered = movements
        .where((r) => !unmatched || r['matchedAt'] == null)
        .toList();
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Pagos externos'),
          actions: [
            IconButton(
              tooltip: 'Actualizar pagos',
              onPressed: busy ? null : () => run(load),
              icon: const Icon(Icons.refresh),
            ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 740),
              child: busy
                  ? const Center(child: CircularProgressIndicator())
                  : ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        Text(widget.db.shop['name'], style: bold(18)),
                        const Text(
                          'Los pagos verificados manualmente quedan pendientes hasta compararlos con un extracto.',
                        ),
                        counterGap,
                        if (problem != null)
                          Text(problem!, style: context.alertText),
                        if (notice != null)
                          Text(notice!, style: bold(16, context.success)),
                        if (report?['canReconcile'] == true &&
                            widget.db.can('finance'))
                          counterCard([
                            Text('Conciliar con extracto', style: bold(17)),
                            const Text(
                              'CSV UTF-8 de tu banco o terminal. Hasta 500 pagos en pesos sin nombres ni datos bancarios.',
                            ),
                            ExpansionTile(
                              tilePadding: EdgeInsets.zero,
                              title: const Text('Ver plantilla'),
                              children: [
                                const SelectableText(statementTemplate),
                                TextButton(
                                  onPressed: () => Clipboard.setData(
                                    const ClipboardData(
                                      text: statementTemplate,
                                    ),
                                  ),
                                  child: const Text('Copiar plantilla'),
                                ),
                              ],
                            ),
                            FilledButton.icon(
                              onPressed: () => run(() async {
                                final csv = await readCsvFile();
                                if (csv != null) await inspect(csv);
                              }),
                              icon: const Icon(Icons.upload_file),
                              label: const Text('Abrir extracto CSV'),
                            ),
                            TextButton(
                              onPressed: paste,
                              child: const Text('Pegar extracto'),
                            ),
                            if (errors.isNotEmpty) ...[
                              Text(
                                'No se concilió ninguna operación.',
                                style: context.alertText,
                              ),
                              for (final e in errors)
                                Text("Fila ${e['row'] + 1} · ${e['message']}"),
                            ],
                            if (checked != null) ...[
                              counterMetric(
                                "${items.length} referencias",
                                checked!['total'],
                              ),
                              ExpansionTile(
                                initiallyExpanded: items.length <= 5,
                                tilePadding: EdgeInsets.zero,
                                title: const Text('Coincidencias'),
                                children: [
                                  for (final (i, e) in items.indexed)
                                    ListTile(
                                      contentPadding: EdgeInsets.zero,
                                      title: Text(
                                        "Ticket #${checked!['tickets'][i]} · ${money(e['amount'])}",
                                      ),
                                      subtitle: Text(
                                        "${e['method']} · ${e['reference']}",
                                      ),
                                    ),
                                ],
                              ),
                              FilledButton(
                                onPressed: reconcile,
                                child: const Text('Conciliar referencias'),
                              ),
                            ],
                          ]),
                        Text('Últimos movimientos', style: bold(18)),
                        Align(
                          alignment: Alignment.centerLeft,
                          child: FilterChip(
                            label: const Text('Solo sin conciliar'),
                            selected: unmatched,
                            onSelected: (v) => setState(() => unmatched = v),
                          ),
                        ),
                        if (movements.length == 500)
                          const Text('Se muestran hasta 500 operaciones.'),
                        if (filtered.isEmpty)
                          const Text('Sin pagos para mostrar.'),
                        for (final e in filtered)
                          counterCard([
                            counterMetric(
                              "Ticket #${e['ticket']}",
                              e['amount'],
                            ),
                            Text(
                              "${externalMethod(e['method'])} · ${e['reference']}",
                            ),
                            Text(
                              "${e['box']} · ${date(e['at'])}",
                              style: context.note,
                            ),
                            Text(
                              e['matchedAt'] == null
                                  ? 'Verificación manual'
                                  : "Conciliado con extracto · ${date(e['matchedAt'])}",
                              style: bold(
                                14,
                                e['matchedAt'] == null
                                    ? context.warning
                                    : context.success,
                              ),
                            ),
                            if ((e['refunded'] ?? 0) > 0)
                              Text(
                                "Devoluciones registradas · ${money(e['refunded'])}. Revisa el reembolso en el banco o terminal.",
                                style: context.note,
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
