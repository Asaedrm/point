part of 'credit_views.dart';

const _shareText = MethodChannel('point/share');

Future<String> noticeText(Store db, RecordMap account, String message) async {
  if (account['linked'] != true) return message.trim();
  final info = await db.pos!.api.post('info', {});
  final uri = Uri.parse(info!['url']).replace(fragment: 'fiado');
  return '${message.trim()}\n$uri';
}

Future<void> _shareNotice(BuildContext context, String text) async {
  try {
    if (await _shareText.invokeMethod<bool>('text', text) == true) return;
  } catch (_) {
    // The desktop runner and older mobile builds do not expose the chooser.
  }
  if (!context.mounted) return;
  await showDialog<void>(
    context: context,
    builder: (ctx) => AlertDialog(
      scrollable: true,
      title: const Text('Recordatorio preparado'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Text(
            'No se abrió el selector. Copia el texto y comprueba a quién se lo envías.',
          ),
          _space,
          SelectableText(text),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Cerrar'),
        ),
        FilledButton(
          onPressed: () async {
            await Clipboard.setData(ClipboardData(text: text));
            if (ctx.mounted) Navigator.pop(ctx);
          },
          child: const Text('Copiar texto'),
        ),
      ],
    ),
  );
}

extension _AccountTools on _CreditBookState {
  Future<RecordMap> command(RecordMap data) => pos.continuityChange({
    ...data,
    'account': account['id'],
    'version': account['version'],
  });

  Future<void> consent() async {
    final a = account;
    var agreed = false;
    var from = detail!['startHour'] as int? ?? 9,
        to = detail!['endHour'] as int? ?? 19;
    final opt = await showSheetForm<bool>(
      context,
      title: 'Permiso para recordatorios',
      builder: (ctx, refresh) {
        Widget hour(
          String label,
          int value,
          int start,
          ValueChanged<int> onChange,
        ) => DropdownButtonFormField<int>(
          initialValue: value,
          decoration: InputDecoration(labelText: label),
          items: [
            for (int h = start; h < 24 + start; h++)
              DropdownMenuItem(
                value: h,
                child: Text("${h.toString().padLeft(2, '0')}:00"),
              ),
          ],
          onChanged: (v) => refresh(() => onChange(v!)),
        );
        return [
          Text(_who(a), style: bold(18)),
          _space,
          const Text(
            'Acuerda con la persona en qué horario puedes recordarle un pago. Se prepara como máximo un aviso al día, en hora de la sucursal.',
          ),
          _space,
          hour('Desde', from, 0, (v) => from = v),
          _space,
          hour('Hasta', to, 1, (v) => to = v),
          if (to <= from)
            Text(
              'La hora de término debe ser posterior al inicio.',
              style: ctx.alertText,
            ),
          CheckboxListTile(
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            title: const Text(
              'El cliente me dio permiso para recordarle pagos en este horario.',
            ),
            value: agreed,
            onChanged: (v) => refresh(() => agreed = v == true),
          ),
          FilledButton(
            onPressed: agreed && to > from
                ? () => Navigator.pop(ctx, true)
                : null,
            child: const Text('Guardar autorización'),
          ),
          if (a['consent'] == true)
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Revocar autorización'),
            ),
        ];
      },
    );
    if (opt != null) {
      await write(
        () => command({
          'action': 'consent',
          'enabled': opt,
          'startHour': from,
          'endHour': to,
        }),
      );
    }
  }

  Future<void> remind() async {
    final a = account;
    var text =
        "Hola. Te escribimos de ${db.shop['name']}. Tu saldo pendiente es de ${money(a['balance'])}. Si ya hiciste un pago o tienes dudas, avísanos. Gracias.";
    final ok = await showSheetForm<bool>(
      context,
      title: 'Recordar pago',
      builder: (ctx, refresh) => [
        Text(_who(a), style: bold(18)),
        _space,
        TextFormField(
          initialValue: text,
          minLines: 3,
          maxLines: 6,
          maxLength: 500,
          decoration: const InputDecoration(labelText: 'Mensaje para revisar'),
          onChanged: (v) => refresh(() => text = v),
        ),
        if (a['linked'] == true)
          const Text(
            'Se añadirá un enlace a Wallet. La persona deberá iniciar sesión para abrir su cuenta.',
          ),
        _space,
        Text(
          'Solo se registra la preparación del aviso. Verifica el destinatario en el selector antes de enviar. No guardamos el teléfono.',
          style: ctx.note,
        ),
        _space,
        FilledButton(
          onPressed: text.trim().isEmpty
              ? null
              : () => Navigator.pop(ctx, true),
          child: const Text('Preparar y compartir'),
        ),
      ],
    );
    if (ok != true || !mounted) return;
    await write(() async {
      final message = await noticeText(db, a, text);
      final receipt = await command({
        'action': 'remind',
        'message': text.trim(),
      });
      if (mounted &&
          !pos.counterLocked &&
          ModalRoute.isCurrentOf(context) == true) {
        await _shareNotice(context, message);
      }
      return receipt;
    });
  }

  Future<void> clarify({int? ticket, RecordMap? issue}) async {
    final reply = issue != null;
    final target = ticket ?? issue!['ticket'];
    var text = '';
    final ok = await showSheetForm<bool>(
      context,
      title: reply ? 'Responder aclaración' : 'Abrir aclaración',
      builder: (ctx, refresh) => [
        Text(_debtLabel(target), style: bold(17)),
        if (reply) ...[_space, Text(issue['question'])],
        _space,
        TextFormField(
          minLines: 2,
          maxLines: 4,
          maxLength: 300,
          decoration: InputDecoration(
            labelText: reply
                ? 'Respuesta al cliente'
                : '¿Qué se necesita revisar?',
            helperText: 'Omite datos de contacto y bancarios.',
            helperMaxLines: 2,
          ),
          onChanged: (v) =>
              refresh(() => text = v.trim().replaceAll(RegExp(r'\s+'), ' ')),
        ),
        Text(
          reply
              ? issue['visibleInWallet'] == true
                    ? 'La respuesta se verá en la Wallet vinculada. El saldo no cambia.'
                    : 'Entrega la respuesta en el mostrador. El saldo no cambia.'
              : 'Los recordatorios quedan en pausa mientras haya una aclaración abierta.',
          style: ctx.note,
        ),
        _space,
        FilledButton(
          onPressed: text.isEmpty ? null : () => Navigator.pop(ctx, true),
          child: Text(reply ? 'Responder y cerrar' : 'Registrar aclaración'),
        ),
      ],
    );
    if (ok == true) {
      await write(
        () => command(
          reply
              ? {'action': 'resolve', 'id': issue['id'], 'answer': text}
              : {'action': 'dispute', 'ticket': target, 'question': text},
        ),
      );
    }
  }

  Future<void> reserve() async {
    final a = account;
    final free = a['limit'] - a['balance'] - (a['reserved'] ?? 0);
    var amount = '';
    final first = DateTime.parse(this.today);
    var due = posDate(DateTime(first.year, first.month, first.day + 7));
    final ok = await showSheetForm<bool>(
      context,
      title: 'Reservar cupo sin conexión',
      builder: (ctx, refresh) {
        final cents = _cents(amount) ?? 0;
        return [
          Text(_who(a), style: bold(18)),
          Text("${db.till} · ${db.actor}"),
          _space,
          _metric('Disponible', free),
          _space,
          _amount(
            'Cupo que vas a separar',
            amount,
            (v) => refresh(() => amount = v),
          ),
          _space,
          _due(due, () async {
            final v = await _chooseDate(ctx, this.today, due);
            if (v != null && ctx.mounted) refresh(() => due = v);
          }),
          _space,
          const Text(
            'Durante 4 horas solo este equipo, operador y turno pueden usar el cupo. Al vender se descontarán las existencias locales. Sincroniza y libera la reserva antes del corte.',
          ),
          _space,
          if (cents > free)
            Text('El importe supera lo disponible.', style: ctx.alertText),
          FilledButton(
            onPressed: cents > 0 && cents <= free
                ? () => Navigator.pop(ctx, true)
                : null,
            child: Text('Reservar ${money(cents)}'),
          ),
        ];
      },
    );
    if (ok == true) {
      await write(
        () => command({
          'action': 'reserve',
          'amount': _cents(amount),
          'due': due,
        }),
        sensitive: true,
      );
    }
  }

  Future<void> openPrepared() async {
    await Navigator.push(
      context,
      MaterialPageRoute<void>(builder: (_) => ReservedSales(db)),
    );
    if (mounted) await load(id: selected);
  }

  List<Widget> accountTools() {
    final a = account;
    final cases = rows(detail!['cases'] ?? []);
    final open = cases
        .where((c) => c['answer'] == null)
        .map((c) => c['ticket'])
        .toSet();
    final tickets = <int>{
      for (final d in debts) d['ticket'],
      for (final e in rows(detail!['events']))
        if (e['ticket'] is int) e['ticket'],
    }.difference(open);
    return [
      _card([
        Text('Recordatorios', style: bold(17)),
        if (a['lastNotice'] is int)
          Text(
            "Último aviso preparado · ${date(a['lastNotice'])}",
            style: context.note,
          ),
        if (detail!['canRemind'] == true)
          FilledButton.icon(
            onPressed: remind,
            icon: const Icon(Icons.send_outlined),
            label: const Text('Recordar pago'),
          )
        else
          Text(
            detail!['reminderReason'] ?? 'Recordatorios en pausa.',
            style: context.note,
          ),
        TextButton(
          onPressed: consent,
          child: Text(
            a['consent'] == true
                ? 'Permiso y horario'
                : 'Registrar permiso del cliente',
          ),
        ),
        const Divider(),
        ExpansionTile(
          tilePadding: EdgeInsets.zero,
          title: Text("Aclaraciones · ${open.length} abiertas"),
          initiallyExpanded: open.isNotEmpty,
          children: [
            for (final item in cases)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(
                  "Folio #${item['id']} · ${_debtLabel(item['ticket'])} · ${item['answer'] == null ? 'Abierta' : 'Resuelta'}",
                ),
                subtitle: Text(
                  [
                    date(item['at']),
                    item['visibleInWallet'] == true
                        ? 'Visible en la Wallet del cliente'
                        : 'En mostrador · sin acceso desde Wallet',
                    item['question'],
                    if (item['answer'] != null) item['answer'],
                  ].join('\n'),
                ),
                trailing: item['answer'] == null
                    ? const Icon(Icons.reply)
                    : null,
                onTap: item['answer'] == null
                    ? () => clarify(issue: item)
                    : null,
              ),
            if (tickets.isNotEmpty)
              TextButton(
                onPressed: () async {
                  final chosen = await showSheetForm<int>(
                    context,
                    title: 'Elegir movimiento',
                    builder: (ctx, refresh) => [
                      for (final ticket in tickets)
                        ListTile(
                          title: Text(_debtLabel(ticket)),
                          onTap: () => Navigator.pop(ctx, ticket),
                        ),
                    ],
                  );
                  if (chosen != null && mounted) await clarify(ticket: chosen);
                },
                child: const Text('Abrir aclaración'),
              ),
            if (tickets.isEmpty && cases.isEmpty)
              const Text('Sin compras para aclarar.'),
          ],
        ),
      ]),
      if ((a['reserved'] ?? 0) > 0 ||
          pos.preparedCredit.any((r) => r['account'] == a['id']))
        OutlinedButton.icon(
          onPressed: openPrepared,
          icon: const Icon(Icons.offline_pin_outlined),
          label: const Text('Revisar cupo reservado'),
        )
      else if (db.open &&
          detail!['enabled'] == true &&
          a['disputed'] != true &&
          creditBlock(a, 1) == null)
        OutlinedButton.icon(
          onPressed: reserve,
          icon: const Icon(Icons.cloud_off_outlined),
          label: const Text('Reservar cupo sin conexión'),
        ),
      _space,
    ];
  }
}

class ReservedSales extends StatefulWidget {
  final Store db;
  final bool checkout;
  const ReservedSales(this.db, {super.key, this.checkout = false});
  @override
  State<ReservedSales> createState() => _ReservedState();
}

class _ReservedState extends State<ReservedSales> {
  List<RecordMap> others = [];
  Store get db => widget.db;
  PosSync get pos => db.pos!;
  String? error;
  bool busy = false;
  Future<void> run(Future<void> Function() action) async {
    if (busy || !mounted) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
    } catch (e) {
      if (!mounted) return;
      if (pos.continuityDraft != null) {
        Navigator.of(context).popUntil((r) => r.isFirst);
        return;
      }
      error = counterError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> upload() => run(() async {
    await pos.sync();
    if (pos.pending > 0) {
      throw StateError(
        pos.error ??
            pos.reviewMessage ??
            'Sincroniza los movimientos antes de liberar el cupo.',
      );
    }
    others = await pos.refreshPrepared();
  });

  Future<void> release(RecordMap r) async {
    if (!await _confirm(
      context,
      '¿Liberar cupo?',
      "Se devolverá el cupo no usado de la cuenta #${r['account']}. Confirma que este dispositivo no tenga ventas pendientes.",
      'Liberar cupo',
    )) {
      return;
    }
    await run(() async {
      await pos.continuityChange({
        'action': 'release',
        'id': r['id'],
        'next': r['next'],
      });
    });
  }

  Future<void> spend(RecordMap r) async {
    final amount = total(db.lines);
    if (!await _confirm(
      context,
      '¿Fiar con el cupo reservado?',
      "Cuenta #${r['account']} · ${money(amount)} · Vence ${creditDate(r['due'])}. Confirma el número de cuenta con el cliente. Se guardará un folio provisional en este dispositivo.",
      'Confirmar venta provisional',
    )) {
      return;
    }
    await run(() async {
      final result = await pos.spendPrepared(r['id']);
      if (!mounted) return;
      setState(() => busy = false);
      await provisionalProof(context, db, result);
      if (mounted) Navigator.pop(context, result);
    });
  }

  @override
  Widget build(BuildContext context) {
    final amount = widget.checkout ? total(db.lines) : 0;
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(
          title: Text(
            widget.checkout ? 'Usar cupo sin conexión' : 'Cupos sin conexión',
          ),
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 650),
              child: busy
                  ? const Center(child: CircularProgressIndicator())
                  : ListenableBuilder(
                      listenable: pos,
                      builder: (_, _) => ListView(
                        padding: const EdgeInsets.all(16),
                        children: [
                          Text(
                            "${db.shop['name']} · ${db.till}",
                            style: bold(18),
                          ),
                          _space,
                          if (widget.checkout)
                            _metric('Venta sin anticipo', amount),
                          const Text(
                            'Solo este equipo puede usar y liberar sus cupos. Conserva la aplicación y sus datos hasta sincronizar todos los folios y liberar las reservas.',
                          ),
                          if (error != null)
                            Text(error!, style: context.alertText),
                          _space,
                          if (pos.preparedCredit.isEmpty && others.isEmpty)
                            const Text(
                              'Sin cupos guardados aquí. Sincroniza para revisar otros equipos. Para preparar uno, abre una cuenta desde Fiado con internet.',
                            ),
                          for (final cap in others)
                            _card([
                              Text(
                                "Cuenta #${cap['account']} · ${cap['box']}",
                                style: bold(17),
                              ),
                              Text("Vence el pago ${creditDate(cap['due'])}"),
                              _metric(
                                'Reservado en otro equipo',
                                cap['remaining'],
                              ),
                              const Text(
                                'Sincroniza y libera el cupo desde el equipo y la sesión que lo prepararon.',
                              ),
                            ]),
                          for (final cap in pos.preparedCredit)
                            _card([
                              Text(
                                "Cuenta #${cap['account']} · ${cap['box']}",
                                style: bold(17),
                              ),
                              Text("Vence el pago ${creditDate(cap['due'])}"),
                              Text(
                                "Fin del cupo · ${date(cap['expires'])}",
                                style: context.note,
                              ),
                              _metric('Cupo restante', cap['remaining']),
                              if (pos.unavailableCredit(cap, amount)
                                  case final issue?)
                                Text(issue, style: context.alertText)
                              else if (widget.checkout)
                                FilledButton(
                                  onPressed: () => spend(cap),
                                  child: Text('Fiar ${money(amount)}'),
                                ),
                              if (!widget.checkout)
                                OutlinedButton(
                                  onPressed: pos.pending == 0
                                      ? () => release(cap)
                                      : null,
                                  child: const Text('Liberar cupo'),
                                ),
                            ]),
                          if (pos.provisionalSales.isNotEmpty) ...[
                            Text('Folios por conciliar', style: bold(18)),
                            const Text(
                              'Ante un rechazo, pide al propietario revisar precios, existencias, permisos y turno antes de volver a sincronizar. No vuelvas a cobrar.',
                            ),
                            for (final p in pos.provisionalSales)
                              ListTile(
                                contentPadding: EdgeInsets.zero,
                                title: Text(
                                  provisionalFolio(p['body']['credit']),
                                ),
                                subtitle: Text(
                                  "Cuenta #${p['body']['credit']['id']} · ${money(provisionalAmount(p['body']))}",
                                ),
                                trailing: const Icon(
                                  Icons.receipt_long_outlined,
                                ),
                                onTap: () => provisionalProof(context, db, {
                                  'account': p['body']['credit']['id'],
                                  'provisional': provisionalFolio(
                                    p['body']['credit'],
                                  ),
                                  'total': provisionalAmount(p['body']),
                                  'due': p['body']['credit']['due'],
                                }),
                              ),
                          ],
                          if (!widget.checkout) ...[
                            _space,
                            FilledButton.icon(
                              onPressed: pos.syncing ? null : upload,
                              icon: const Icon(Icons.sync),
                              label: const Text('Sincronizar y revisar cupos'),
                            ),
                          ],
                        ],
                      ),
                    ),
            ),
          ),
        ),
      ),
    );
  }
}

Future<void> provisionalProof(
  BuildContext context,
  Store db,
  RecordMap data,
) async {
  final lines = <String>[
    "Folio ${data['provisional']} · Cuenta #${data['account']}",
    "Fiado ${money(data['total'])} · Sin anticipo",
    "Pago ${creditDate(data['due'])}",
    'Pendiente de sincronizar. Conserva este folio para consultar el ticket definitivo.',
  ];
  await showSheetForm<void>(
    context,
    title: 'Comprobante provisional',
    builder: (ctx, refresh) => [
      for (final line in lines) Text(line),
      _space,
      printerControl(db, title: 'Fiado provisional', lines: lines),
      _space,
      FilledButton(
        onPressed: () => Navigator.pop(ctx),
        child: const Text('Listo'),
      ),
    ],
  );
}

class ContinuityRecovery extends StatefulWidget {
  final Store db;
  final VoidCallback done;
  final Future<void> Function(bool)? leave;
  const ContinuityRecovery(
    this.db, {
    super.key,
    required this.done,
    this.leave,
  });
  @override
  State<ContinuityRecovery> createState() => _CheckState();
}

class _CheckState extends State<ContinuityRecovery> {
  bool busy = false;
  String? error;
  late final body = widget.db.pos!.continuityDraft!['body'];
  Future<void> check() async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final reply = await widget.db.pos!.recoverContinuity(
        authorize: () =>
            confirmOperator(context, widget.db, 'Autorizar movimiento'),
      );
      if (mounted && reply['action'] == 'return') {
        await containerProof(context, widget.db, reply);
        if (mounted) widget.done();
        return;
      }
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              reply['action'] == 'remind'
                  ? 'Aviso preparado. No se compartió automáticamente.'
                  : "Operación #${reply['id']} confirmada.",
            ),
          ),
        );
        widget.done();
      }
    } catch (e) {
      if (!mounted) return;
      if (widget.db.pos!.continuityDraft == null) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(counterError(e))));
        widget.done();
      } else {
        error = counterError(e);
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Confirmar operación')),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text(switch (body['action']) {
            'return' => 'Devolución de envases',
            'configure' => 'Configuración de producto',
            'create' || 'receive' || 'pay' || 'cancel' => 'Compra a proveedor',
            'match' => 'Conciliación de pagos',
            'reserve' => 'Reserva de cupo',
            'release' => 'Liberación de cupo',
            _ => 'Seguimiento de fiado',
          }, style: bold(19)),
          if (body['action'] == 'return') ...[
            _space,
            Text(
              "${body['paid']} con depósito · ${body['pending']} sin depósito",
            ),
            const Text(
              'Verifica el comprobante antes de entregar dinero. No repitas el reembolso.',
            ),
          ],
          _space,
          const Text(
            'Con internet, consulta la referencia antes de continuar. Si el registro ya existe, no se duplicará. No se comparten mensajes automáticamente.',
          ),
          _space,
          SelectableText(
            "Referencia ${body['requestId']}",
            style: context.note,
          ),
          if (error != null) Text(error!, style: context.alertText),
          _space,
          FilledButton(
            onPressed: busy ? null : check,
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
