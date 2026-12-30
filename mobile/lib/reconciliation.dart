part of 'business_views.dart';

class _Reconcile extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const _Reconcile(this.db, this.save);
  @override
  State<_Reconcile> createState() => _ReconcileState();
}

String _variance(int diff) => diff == 0
    ? 'Cuadra'
    : diff > 0
    ? 'Sobran ${money(diff)}'
    : 'Faltan ${money(-diff)}';

class _ReconcileState extends State<_Reconcile> {
  DateTime day = today(), serverDay = today();
  ReviewedPayments? reviewed;
  int query = 0;
  bool loading = false, useServerDay = true;
  String? problem;
  int? box;
  final amounts = {for (final m in methods) m: TextEditingController()};
  late Map<String, int> expected;
  RecordMap? deposit;
  bool imported = false;
  List<RecordMap> get previous => widget.db.reviews
      .where((r) => r['day'] == day.millisecondsSinceEpoch && r['box'] == box)
      .toList();

  @override
  void initState() {
    super.initState();
    load(defaultDay: true);
  }

  Future<void> load({bool defaultDay = false}) async {
    final request = ++query;
    useServerDay = defaultDay;
    problem = null;
    reviewed = null;
    if (widget.db.pos != null) {
      loading = true;
      try {
        final data = await widget.db.reviewPayments(
          defaultDay ? null : day,
          box,
        );
        if (!mounted || request != query) return;
        if (defaultDay) serverDay = data.date;
        day = data.date;
        reviewed = data;
        expected = data.expected;
      } catch (_) {
        if (!mounted || request != query) return;
        problem = 'No se pudieron comprobar los importes completos. Sincroniza la caja y vuelve a consultar antes de conciliar.';
      } finally {
        if (mounted && request == query) setState(() => loading = false);
      }
      if (problem != null) return;
    } else {
      expected = widget.db.expectedPayments(day, box);
    }
    final review = previous.firstOrNull;
    imported = review?['imported'] == true;
    deposit = widget.db.demoDeposit(day, box);
    for (final m in methods) {
      amounts[m]!.text = review == null
          ? ''
          : (review['actual'][m] / 100).toStringAsFixed(2);
    }
  }

  @override
  void dispose() {
    for (final c in amounts.values) {
      c.dispose();
    }
    super.dispose();
  }

  void select(DateTime selected, int? register) {
    FocusScope.of(context).unfocus();
    setState(() {
      day = selected;
      box = register;
      load();
    });
  }

  String decimal(int amount) => (amount / 100).toStringAsFixed(2);

  void importReport() {
    FocusScope.of(context).unfocus();
    setState(() {
      imported = true;
      for (final method in methods.skip(1)) {
        final missing = method == 'Tarjeta' && deposit?['settled'] == false
            ? deposit!['amount'] as int
            : 0;
        amounts[method]!.text = decimal(expected[method]! - missing);
      }
    });
  }

  Widget report(Map<String, int> actual) {
    final d = deposit;
    if (d == null) {
      return Text(
        'Reporte demo · Sin depósitos pendientes.',
        style: context.note,
      );
    }
    final settled = d['settled'] == true;
    final matches = actual['Tarjeta'] == expected['Tarjeta'];
    final pending = actual['Tarjeta'] == expected['Tarjeta']! - d['amount'];
    return _panel([
      Text(
        settled
            ? 'Depósito recibido'
            : matches
            ? 'Depósito por confirmar'
            : 'Depósito pendiente',
        style: bold(16, settled ? context.accent : context.warning),
      ),
      _item("Ticket #${d['id']} · ${tillName(d['box'])}", money(d['amount'])),
      if (!settled && pending)
        OutlinedButton(
          onPressed: () => setState(
            () => amounts['Tarjeta']!.text = decimal(expected['Tarjeta']!),
          ),
          child: const Text('Marcar como recibido'),
        )
      else if (!settled && matches)
        Text(
          'Guarda la revisión para confirmar el depósito.',
          style: context.note,
        )
      else if (!matches)
        Text(
          'El importe capturado difiere del reporte. Impórtalo de nuevo para restaurarlo.',
          style: context.note,
        ),
    ]);
  }

  Future<void> saveReview(Map<String, int> actual) async {
    if (loading) return;
    FocusScope.of(context).unfocus();
    try {
      widget.db.reconcile(
        day,
        box,
        actual,
        imported: imported,
        reviewed: reviewed,
      );
    } on StateError catch (e) {
      setState(() => problem = e.message);
      return;
    }
    final pos = widget.db.pos;
    if (pos != null) {
      final request = pos.queue.last['body']['requestId'];
      setState(() => loading = true);
      if (await widget.db.save()) await pos.sync();
      if (!mounted) return;
      setState(() {
        loading = false;
        if (pos.staleReview?['requestId'] == request) {
          problem = pos.reviewMessage;
        } else if (pos.queue.any((op) => op['body']['requestId'] == request) ||
            pos.storageFailed) {
          problem = 'Revisión pendiente de confirmar. Sincroniza la caja antes de volver a consultar.';
        }
      });
      if (problem != null) return;
    } else {
      setState(() => deposit = widget.db.demoDeposit(day, box));
      widget.save();
    }
    _notify(
      context,
      'Revisión guardada · ${box == null ? tillName(null) : widget.db.tillAt(box!)}',
    );
  }

  void seeReview(RecordMap review) {
    showSheetForm<void>(
      context,
      title: 'Revisión guardada',
      builder: (ctx, _) => [
        Text(
          "${review['box'] == null ? tillName(null) : widget.db.tillAt(review['box'])} · ${date(review['at'])}",
          style: context.note,
        ),
        if (review['reported'] != null) ...[
          _gap,
          Text("Ticket #${review['reported']} · ${money(review['amount'])}"),
          Text(
            review['settled'] ? 'Depósito recibido' : 'Depósito pendiente',
            style: context.note,
          ),
        ],
        for (final m in methods) ...[
          const Divider(height: 28),
          _item(m, _variance(review['actual'][m] - review['expected'][m])),
          Text(
            "Esperado ${money(review['expected'][m])} · Real ${money(review['actual'][m])}",
            style: context.note,
          ),
        ],
        _gap,
        FilledButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Cerrar'),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    if (loading || problem != null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Conciliación de pagos')),
        body: SafeArea(
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: loading
                  ? const CircularProgressIndicator()
                  : Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(problem!, style: context.note),
                        _gap,
                        FilledButton(
                          onPressed: () => setState(() {
                            load(defaultDay: useServerDay);
                          }),
                          child: const Text('Volver a consultar'),
                        ),
                      ],
                    ),
            ),
          ),
        ),
      );
    }
    final actual = <String, int>{};
    for (final entry in amounts.entries) {
      final text = entry.value.text.trim();
      if (RegExp(r'^-?\d{1,12}([.,]\d{1,2})?$').hasMatch(text)) {
        actual[entry.key] = asCents(text);
      }
    }
    final complete = actual.length == methods.length;
    final reviews = previous;
    final last = reviews.firstOrNull;
    final unchanged =
        last != null &&
        (last['imported'] == true) == imported &&
        methods.every(
          (m) =>
              last['actual'][m] == actual[m] &&
              last['expected'][m] == expected[m],
        );
    final differences = methods
        .where((m) => actual.containsKey(m) && actual[m] != expected[m])
        .length;
    final formatted = DateFormat('dd/MM/yyyy').format(day);
    final tomorrow = DateTime(day.year, day.month, day.day + 1);
    return Scaffold(
      appBar: AppBar(title: const Text('Conciliación de pagos')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          children: [
            Row(
              children: [
                IconButton(
                  onPressed: () =>
                      select(DateTime(day.year, day.month, day.day - 1), box),
                  tooltip: 'Día anterior',
                  icon: const Icon(Icons.chevron_left),
                ),
                Expanded(
                  child: Text(
                    day == serverDay ? 'Hoy · $formatted' : formatted,
                    style: bold(16),
                    textAlign: TextAlign.center,
                  ),
                ),
                IconButton(
                  onPressed: tomorrow.isAfter(serverDay)
                      ? null
                      : () => select(tomorrow, box),
                  tooltip: 'Día siguiente',
                  icon: const Icon(Icons.chevron_right),
                ),
                if (day != serverDay)
                  TextButton(
                    onPressed: () => select(serverDay, box),
                    child: const Text('Hoy'),
                  ),
              ],
            ),
            DropdownButtonFormField<int>(
              isExpanded: true,
              key: ValueKey(box),
              initialValue: box ?? -1,
              decoration: const InputDecoration(labelText: 'Caja'),
              items: [
                DropdownMenuItem(value: -1, child: Text(tillName(null))),
                for (int i = 0; i < widget.db.shop['open'].length; i++)
                  DropdownMenuItem(value: i, child: Text(widget.db.tillAt(i))),
              ],
              onChanged: (i) => select(day, i == -1 ? null : i),
            ),
            _gap,
            Text(
              'Compara lo recibido con los cobros menos devoluciones del día, sin fondo de caja ni gastos.',
              style: context.note,
            ),
            if (last != null)
              Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Text(
                  "Última revisión · ${date(last['at'])}",
                  style: bold(14),
                ),
              ),
            _gap,
            if (widget.db.pos == null)
              OutlinedButton.icon(
                onPressed: importReport,
                icon: const Icon(Icons.file_download_outlined),
                label: const Text('Importar reporte demo'),
              ),
            if (imported) ...[
              const SizedBox(height: 8),
              report(actual),
              if (actual['Efectivo'] == null)
                Text('Captura el efectivo por separado.', style: context.note),
              _gap,
            ] else
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  onPressed: () => setState(() {
                    for (final m in methods) {
                      amounts[m]!.text = (expected[m]! / 100).toStringAsFixed(
                        2,
                      );
                    }
                  }),
                  icon: const Icon(Icons.done_all),
                  label: const Text('Usar importes esperados'),
                ),
              ),
            _panel([
              for (final m in methods) ...[
                _item(m, 'Esperado ${money(expected[m]!)}'),
                const SizedBox(height: 6),
                TextField(
                  key: ValueKey('real-$m'),
                  controller: amounts[m],
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                    signed: true,
                  ),
                  textInputAction: m == methods.last
                      ? TextInputAction.done
                      : TextInputAction.next,
                  decoration: InputDecoration(
                    labelText: 'Real · $m',
                    prefixText: r'$ ',
                    errorText: amounts[m]!.text.isNotEmpty && actual[m] == null
                        ? 'Usa hasta dos decimales'
                        : null,
                    helperText: actual[m] == null
                        ? null
                        : _variance(actual[m]! - expected[m]!),
                    helperStyle: TextStyle(
                      color: actual[m] == expected[m]
                          ? context.muted
                          : context.warning,
                    ),
                    isDense: true,
                  ),
                  onChanged: (_) => setState(() {}),
                ),
                if (m != methods.last) _gap,
              ],
              const Divider(height: 28),
              _item(
                'Total esperado',
                money(expected.values.reduce((a, b) => a + b)),
              ),
              if (complete) ...[
                _item(
                  'Total real',
                  money(actual.values.reduce((a, b) => a + b)),
                ),
                _item(
                  'Diferencia neta',
                  money(
                    methods.fold<int>(
                      0,
                      (acc, m) => acc + actual[m]! - expected[m]!,
                    ),
                  ),
                  color: differences == 0 ? context.ink : context.warning,
                ),
                Text(
                  differences == 0
                      ? 'Todos los métodos cuadran'
                      : differences == 1
                      ? '1 método con diferencia'
                      : '$differences métodos con diferencias',
                  style: bold(
                    15,
                    differences == 0 ? context.accent : context.warning,
                  ),
                ),
              ] else
                Text(
                  'Completa cada importe. Escribe 0 si no hubo cobros.',
                  style: context.note,
                ),
            ]),
            _gap,
            FilledButton(
              onPressed: complete && !unchanged
                  ? () => saveReview(actual)
                  : null,
              child: Text(unchanged ? 'Revisión guardada' : 'Guardar revisión'),
            ),
            if (widget.db.truncated(['reviews']))
              Text(
                'Solo se muestran las revisiones recientes.',
                style: context.note,
              ),
            if (reviews.isNotEmpty) ...[
              _gap,
              Text('Revisiones del día', style: bold(18)),
              for (final r in reviews)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(date(r['at'])),
                  subtitle: Text(
                    methods.every((m) => r['actual'][m] == r['expected'][m])
                        ? 'Sin diferencias'
                        : 'Con diferencias',
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => seeReview(r),
                ),
            ],
          ],
        ),
      ),
    );
  }
}
