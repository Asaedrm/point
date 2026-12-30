import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:qr_flutter/qr_flutter.dart';

import 'store.dart';
import 'team.dart';
import 'theme.dart';
import 'point_sheet.dart';
import 'counter_common.dart';
import 'shared_screen.dart';
import 'lan_register.dart';
import 'provider_actions.dart';

class ProviderDesk extends StatefulWidget {
  final Store db;
  final int? initialTicket;
  final bool services;
  const ProviderDesk(
    this.db, {
    super.key,
    this.initialTicket,
    this.services = false,
  });
  @override
  State<ProviderDesk> createState() => _ProviderDeskState();
}

class _ProviderDeskState extends State<ProviderDesk> {
  Store get db => widget.db;
  late final pos = db.pos!;
  late final commands = ProviderCommands(request);
  final scroll = ScrollController();
  final ticket = TextEditingController();
  int? initial;
  RecordMap? summary, detail;
  bool busy = false;
  String status = '', error = '';
  bool get owner => summary?['owner'] == true;
  bool get enabled => summary?['enabled'] == true;
  bool get services => widget.services;
  List<RecordMap> get jobs => detail != null
      ? rows(detail!['jobs'])
      : rows(summary?['jobs'] ?? [])
            .where((j) => services == (j['ticket'] == null))
            .toList();
  @override
  void initState() {
    super.initState();
    final id = widget.initialTicket;
    initial = id;
    if (id != null) ticket.text = pos.providerTicket(id).toString();
    refresh();
  }

  @override
  void dispose() {
    scroll.dispose();
    ticket.dispose();
    super.dispose();
  }

  String date(int ms) =>
      DateTime.fromMillisecondsSinceEpoch(ms).toString().substring(0, 16);
  Future<RecordMap> request(String path, RecordMap body) async {
    if (!mounted || pos != db.pos) throw const PosFailure(401);
    pos.requireActive();
    db.requirePermission('sell');
    if (path == 'providers' &&
        (pos.pending > 0 ||
            pos.refreshing ||
            pos.syncing ||
            pos.storageFailed ||
            db.cart.isNotEmpty ||
            db.wallet != null ||
            db.shop['lanActive'] == true ||
            LanRegister.unresolved(pos))) {
      throw StateError(
        'Termina o pausa el ticket y sincroniza la caja antes de continuar.',
      );
    }
    final out = await pos.api.request(path, body);
    pos.requireActive();
    return out;
  }

  Future<void> run(Future<void> Function() fn) async {
    if (busy || !mounted) return;
    setState(() {
      busy = true;
      error = status = '';
    });
    try {
      await fn();
    } catch (e) {
      error = e is PosFailure && e.status == 409
          ? 'Verifica el folio, el saldo y las operaciones previas. Actualiza antes de repetir.'
          : counterError(e);
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
        });
        if (scroll.hasClients && (error.isNotEmpty || status.isNotEmpty)) {
          scroll.jumpTo(0);
        }
      }
    }
  }

  Future<void> load([int? id]) async {
    final item = await commands.recover();
    if (item != null) {
      status =
          'Solicitud recuperada · #${item['id']} · ${providerStatus(item)}';
    }
    final first = await request('providers-list', {});
    summary = first;
    detail = null;
    if (!enabled) {
      throw StateError('Este negocio no tiene proveedor de pruebas.');
    }
    if (id != null) detail = await request('providers-list', {'ticket': id});
  }

  Future<void> refresh() => run(() async {
    if (initial != null) {
      await pos.sync();
      if (pos.pending > 0) {
        throw StateError('Espera a que se sincronice la venta y actualiza.');
      }
      ticket.text = pos.providerTicket(initial!).toString();
      initial = null;
    }
    await load(int.tryParse(ticket.text));
  });
  Future<void> more() => run(() async {
    final result = await request('providers-list', {
      'before': summary!['next'],
    });
    summary = {
      ...result,
      'jobs': [...rows(summary!['jobs']), ...rows(result['jobs'])],
    };
  });
  Future<void> send(RecordMap body) => run(() async {
    final action = body['action'];
    if (['topup', 'bill', 'fund', 'cancel'].contains(action) &&
        !await confirmOperator(context, db, 'Autorizar operación de prueba')) {
      return;
    }
    if (!mounted) return;
    if (['topup', 'bill', 'collect'].contains(action)) {
      body = {...body, 'box': db.till, 'shiftId': db.requireShift()};
    }
    final result = await commands.submit(body);
    if (!mounted) return;
    if (action == 'link') {
      final url = providerLink(pos.api, result['token']);
      return present('Autofactura · Un uso', url, qr: true);
    }
    if (action == 'revoke') {
      status = 'Se invalidó el enlace.';
      return;
    }
    final j = result['item'] as RecordMap;
    status = '#${j['id']} · ${providerStatus(j)}';
    if (action == 'collect') await pos.refresh();
    await load(detail?['ticket']);
    if (mounted && action == 'collect') {
      await present('Comprobante', providerReceipt(j));
    }
  });
  Future<void> present(String title, String text, {bool qr = false}) =>
      showSheetForm<void>(
        context,
        title: title,
        builder: (ctx, refresh) => [
          if (qr) ...[
            const Text(
              'Enlace privado válido durante 15 minutos. Al generar otro se invalida el anterior.',
            ),
            counterGap,
            Center(
              child: QrImageView(
                data: text,
                size: 192,
                backgroundColor: Colors.white,
              ),
            ),
            counterGap,
          ],
          SelectableText(text),
          counterGap,
          FilledButton(
            onPressed: () async {
              await Clipboard.setData(ClipboardData(text: text));
              if (ctx.mounted) Navigator.pop(ctx);
            },
            child: Text(qr ? 'Copiar enlace' : 'Copiar texto'),
          ),
          OutlinedButton(
            onPressed: () async {
              try {
                if (await const MethodChannel('point/share')
                        .invokeMethod<bool>('text', text) ==
                    true) {
                  return;
                }
              } catch (_) {}
              if (ctx.mounted) {
                ScaffoldMessenger.of(ctx).showSnackBar(
                  const SnackBar(
                    content: Text('Copia el texto para compartirlo.'),
                  ),
                );
              }
            },
            child: const Text('Compartir'),
          ),
        ],
      );
  Future<void> document(int id) => run(() async {
    final result = await request('providers-list', {'download': id});
    if (mounted) await present('XML de prueba #$id', result['xml']);
  });

  Widget field(
    String label,
    String value,
    ValueChanged<String> onChange, {
    bool numeric = false,
    int max = 50,
    String? hint,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextFormField(
      initialValue: value,
      onChanged: onChange,
      maxLength: max,
      autocorrect: false,
      decoration: InputDecoration(
        labelText: label,
        hintText: hint,
        counterText: '',
      ),
      keyboardType: numeric
          ? const TextInputType.numberWithOptions(decimal: true)
          : TextInputType.text,
    ),
  );
  Widget select(
    String label,
    String value,
    Map<String, String> options,
    ValueChanged<String> change,
  ) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: DropdownButtonFormField<String>(
      initialValue: value,
      isExpanded: true,
      decoration: InputDecoration(labelText: label),
      items: [
        for (final e in options.entries)
          DropdownMenuItem(value: e.key, child: Text(e.value)),
      ],
      onChanged: (v) {
        if (v != null) change(v);
      },
    ),
  );
  Future<void> service(String action) async {
    var reference = '',
        amount = action == 'fund' ? '500' : '50',
        fee = '0',
        scenario = 'ok';
    final title = action == 'fund'
        ? 'Fondear saldo'
        : action == 'topup'
        ? 'Recarga celular'
        : 'Pago de agua';
    final data = await showSheetForm<RecordMap>(
      context,
      title: title,
      builder: (ctx, change) {
        final quote = serviceQuote(action, reference, amount, fee, scenario);
        return [
          Text(
            action == 'fund'
                ? r'Fondeo ficticio de $10 a $10,000. Elige una referencia nueva de al menos seis caracteres.'
                : action == 'topup'
                ? 'Usa 550000 y cuatro dígitos. Una recarga por número cada 30 minutos.'
                : r'Usa PRUEBA- y al menos tres dígitos. Comisión de $5.00.',
          ),
          counterGap,
          field(
            action == 'topup' ? 'Celular de prueba' : 'Referencia única',
            reference,
            (v) => change(() => reference = v),
            hint: action == 'topup' ? '5500001234' : 'PRUEBA-001',
            max: action == 'topup' ? 10 : 50,
            numeric: action == 'topup',
          ),
          if (action == 'topup')
            select('Importe', amount, {
              for (final n in servicePrices) '$n': money(n * 100),
            }, (v) => change(() => amount = v))
          else
            field(
              'Importe en pesos',
              amount,
              (v) => change(() => amount = v),
              numeric: true,
            ),
          if (action == 'fund')
            field(
              'Costo de fondeo',
              fee,
              (v) => change(() => fee = v),
              numeric: true,
            ),
          select('Respuesta de prueba', scenario, {
            'ok': 'Aceptada',
            'pending': 'Pendiente de consulta',
            'rejected': 'Rechazada',
          }, (v) => change(() => scenario = v)),
          FilledButton(
            onPressed: quote == null ? null : () => Navigator.pop(ctx, quote),
            child: const Text('Revisar operación'),
          ),
        ];
      },
    );
    if (!mounted || data == null) return;
    final details = action == 'fund'
        ? 'Costo total ${money(data['amount'] + data['fee'])}. No cambia el efectivo de caja.'
        : 'Total a recibir ${money(data['cash'])}. Aparta el efectivo. Regístralo al recibir el folio.';
    final accepted = await confirmCounter(
      context,
      title,
      '${data['reference']}\nImporte ${money(data['amount'])}\n$details',
      'Confirmar simulación',
    );
    if (accepted && mounted) await send(data);
  }

  Future<void> invoice() async {
    final receiver = {...sampleReceiver};
    final result = await showSheetForm<bool>(
      context,
      title: 'Facturar en caja',
      builder: (ctx, change) => [
        const Text(
          'Solo datos ficticios. El nombre debe empezar por «PRUEBA ».',
        ),
        counterGap,
        select('RFC de prueba', receiver['rfc']!, {
          for (final k in ['AAA010101AAA', 'XAXX010101000', 'XEXX010101000'])
            k: k,
        }, (v) => receiver['rfc'] = v),
        field(
          'Nombre fiscal',
          receiver['name']!,
          (v) => receiver['name'] = v,
          max: 120,
        ),
        field(
          'Código postal',
          receiver['zip']!,
          (v) => receiver['zip'] = v,
          numeric: true,
          max: 5,
        ),
        field(
          'Régimen fiscal',
          receiver['regime']!,
          (v) => receiver['regime'] = v,
          numeric: true,
          max: 3,
        ),
        field(
          'Uso del CFDI',
          receiver['usage']!,
          (v) => receiver['usage'] = v,
          max: 4,
        ),
        FilledButton(
          onPressed: () => Navigator.pop(ctx, true),
          child: const Text('Generar XML de prueba'),
        ),
      ],
    );
    if (result == true && mounted) {
      await send({
        'action': 'invoice',
        'ticket': detail!['ticket'],
        'receiver': receiver,
      });
    }
  }

  Future<void> cancel(RecordMap j) async {
    var reason = '02', replacement = '';
    final confirmed = await showSheetForm<bool>(
      context,
      title: 'Cancelar #${j['id']}',
      builder: (ctx, change) => [
        const Text(
          'Cancela primero los pagos y notas relacionados. Esto no modifica el inventario ni el efectivo.',
        ),
        counterGap,
        select('Motivo', reason, {
          '01': '01 · Con sustitución',
          '02': '02 · Sin relación',
          '03': '03 · No realizada',
          '04': '04 · Incluida en global',
        }, (v) => change(() => reason = v)),
        if (reason == '01')
          field(
            'Folio sustituto',
            replacement,
            (v) => replacement = v,
            hint: 'PRUEBA-000001',
            max: 80,
          ),
        FilledButton(
          onPressed: () => Navigator.pop(ctx, true),
          child: const Text('Confirmar cancelación'),
        ),
      ],
    );
    if (confirmed == true && mounted) {
      await send({
        'action': 'cancel',
        'ticket': j['ticket'],
        'parent': j['id'],
        'reason': reason,
        'replacement': replacement,
      });
    }
  }

  Widget action(String label, VoidCallback call) => OutlinedButton(
    onPressed: busy ? null : call,
    child: Text(label, textAlign: TextAlign.center),
  );
  Widget primary(String label, VoidCallback call) => FilledButton(
    onPressed: busy ? null : call,
    child: Text(label, textAlign: TextAlign.center),
  );
  Widget account(RecordMap a) => counterCard([
    counterMetric('Disponible', a['available']),
    counterMetric('En consulta', a['reserved']),
    counterMetric('Por cobrar', a['toCollect']),
    counterMetric('Margen neto', a['margin']),
    ExpansionTile(
      tilePadding: EdgeInsets.zero,
      title: const Text('Cómo se calcula'),
      children: [
        counterMetric('Efectivo registrado', a['collected']),
        counterMetric('Consumos', a['spent']),
        counterMetric('Costo de fondeo', a['fees']),
        Text(
          'Fondeado ${money(a['funded'])} · Rechazos ${a['failed']}. Falta descontar gastos de atención.',
          style: context.note,
        ),
      ],
    ),
  ]);
  Widget fiscal(RecordMap d) => counterCard([
    Text(
      "Ticket #${d['ticket']} · ${money(d['amount'])}",
      style: bold(18, context.ink),
    ),
    counterGap,
    Text(
      d['credit']
          ? 'Pago diferido · Registra los abonos en Fiado y vuelve aquí para documentarlos.'
          : 'Contado',
    ),
    if ((d['waived'] ?? 0) > 0)
      Text('Condonado ${money(d['waived'])}. Revisa el ajuste con tu asesor.'),
    if ((d['review'] as List).isNotEmpty)
      Text(
        "Abonos revertidos. Revisa la cancelación de #${d['review'].join(', #')}.",
      ),
    if (d['active'] == null &&
        d['returned'] != true &&
        !jobs.any(
          (j) => j['state'] == 'pending' && j['action'] == 'invoice',
        )) ...[
      counterGap,
      primary('Facturar en caja', invoice),
      if (d['selfService'] == true) ...[
        action(
          'Generar enlace de autofactura',
          () => send({'action': 'link', 'ticket': d['ticket']}),
        ),
        action(
          'Invalidar enlace',
          () => send({'action': 'revoke', 'ticket': d['ticket']}),
        ),
      ],
    ],
    for (final task in rows(d['tasks'])) ...[
      const Divider(),
      Text("${task['label']} · ${date(task['at'])} · ${money(task['amount'])}"),
      action(
        task['action'] == 'refund'
            ? 'Generar nota de devolución'
            : 'Documentar pago',
        () => send({
          'action': task['action'],
          'ticket': d['ticket'],
          'parent': task['parent'],
          'event': task['event'],
        }),
      ),
    ],
  ]);
  Widget job(RecordMap j) => counterCard([
    Text("#${j['id']} · ${j['label']}", style: bold(16, context.ink)),
    Text("${providerStatus(j)} · ${date(j['at'])}"),
    Text(money(j['cash'] > 0 ? j['cash'] : j['amount'])),
    if (j['folio'] != null) SelectableText(j['folio'], style: context.note),
    if (j['ticket'] != null && detail == null)
      action('Ver ticket #${j['ticket']}', () {
        ticket.text = j['ticket'].toString();
        refresh();
      }),
    if (j['state'] == 'pending')
      action(
        'Consultar resultado',
        () => send({'action': 'lookup', 'id': j['id']}),
      ),
    if (j['state'] == 'accepted') ...[
      if (j['ticket'] != null) ...[
        action('Ver XML', () => document(j['id'])),
        if (detail != null &&
            owner &&
            j['cancelledBy'] == null &&
            j['action'] != 'cancel')
          action('Solicitar cancelación', () => cancel(j)),
      ] else if (j['cash'] > 0 && j['movement'] == null) ...[
        if (db.open)
          primary(
            'Recibí ${money(j['cash'])} en ${db.till}',
            () => send({
              'action': 'collect',
              'id': j['id'],
              'cash': j['cash'],
              'confirmed': true,
            }),
          )
        else
          const Text('Abre la caja para registrar el efectivo.'),
      ] else
        action('Comprobante', () => present('Comprobante', providerReceipt(j))),
    ],
  ]);
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(services ? 'Recargas y servicios' : 'Facturación'),
      actions: [
        IconButton(
          onPressed: busy ? null : refresh,
          tooltip: 'Actualizar',
          icon: const Icon(Icons.refresh),
        ),
      ],
    ),
    body: SafeArea(
      child: ListView(
        controller: scroll,
        padding: const EdgeInsets.all(16),
        children: [
          Text('Entorno de prueba', style: bold(20, context.ink)),
          Text(
            services
                ? 'Solo referencias ficticias. No se envía dinero.'
                : 'XML sin timbrado ni valor fiscal. Solo datos ficticios.',
          ),
          counterGap,
          if (busy) const LinearProgressIndicator(),
          if (error.isNotEmpty) Text(error, style: context.alertText),
          if (status.isNotEmpty) Text(status),
          if (enabled) ...[
            if (services) ...[
              if (summary?['account'] != null) account(summary!['account']),
              if (db.open) ...[
                primary('Recarga celular', () => service('topup')),
                action('Pago de agua', () => service('bill')),
              ] else
                const Text('Abre una caja para recargas y pagos.'),
              if (owner)
                action('Fondear saldo de prueba', () => service('fund')),
              Text(
                'Si falta la respuesta, consulta el mismo folio. El efectivo se registra como entrada de caja, separado de las ventas.',
                style: context.note,
              ),
            ] else ...[
              TextField(
                controller: ticket,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(
                  labelText: 'Número de ticket',
                ),
              ),
              action('Buscar ticket', refresh),
              if (detail != null) ...[
                fiscal(detail!),
                action('Ver todos', () {
                  ticket.clear();
                  run(() => load());
                }),
              ],
            ],
            counterGap,
            Text(
              services ? 'Historial de operaciones' : 'Documentos de prueba',
              style: bold(18, context.ink),
            ),
            counterGap,
            for (final j in jobs) job(j),
            if (jobs.isEmpty) const Text('Sin registros en esta vista.'),
            if (summary?['next'] != null && detail == null)
              action('Ver anteriores', more),
          ],
        ],
      ),
    ),
  );
}
