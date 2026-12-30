import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'push.dart';
import 'team.dart';
import 'theme.dart';

/// Only the server can price a coupon, grant a trial or change entitlements.
/// These actions intentionally stay out of the offline sales queue.
class SubscriptionPage extends StatefulWidget {
  final Store db;
  const SubscriptionPage(this.db, {super.key});

  @override
  State<SubscriptionPage> createState() => _SubscriptionPageState();
}

class _SubscriptionPageState extends State<SubscriptionPage> {
  final code = TextEditingController();
  final scroll = ScrollController();
  bool busy = false;
  String? error;
  String? selected;
  RecordMap? account;
  RecordMap? quote;
  String? requestId;
  String? cancelId;
  String? savedTrial;
  String get trialKey => 'point.trial.v1/${widget.db.pos!.key}';

  String couponHash(String id, String value) =>
      value.isEmpty ? '' : sha256.convert(utf8.encode('$id/$value')).toString();

  // Store only the intent and salted coupon digest, outside the offline queue.
  void recoverTrial() {
    if (account?['sandbox'] != true) return;
    final raw = widget.db.pos!.prefs.getString(trialKey);
    if (raw == null) return;
    final pending = jsonDecode(raw) as RecordMap;
    if (!['Pro', 'Plus'].contains(pending['plan']) ||
        pending['months'] is! int ||
        pending['months'] < 1 ||
        pending['months'] > 12 ||
        pending['due'] is! int ||
        pending['due'] < 0 ||
        pending['rateVersion'] is! int ||
        pending['rateVersion'] < 1 ||
        pending['requestId'] is! String ||
        pending['couponHash'] is! String ||
        !RegExp(r'^[0-9a-f-]{36}$').hasMatch(pending['requestId']) ||
        !RegExp(r'^(?:[0-9a-f]{64})?$').hasMatch(pending['couponHash'])) {
      throw const FormatException();
    }
    requestId = pending['requestId'];
    selected = pending['plan'];
    quote = pending;
    savedTrial = raw;
  }

  Future<void> clearTrial() async {
    final prefs = widget.db.pos!.prefs;
    if (savedTrial != null && prefs.getString(trialKey) == savedTrial) {
      if (!await prefs.remove(trialKey)) {
        throw StateError(
          'Revisa tu suscripción y el almacenamiento del dispositivo.',
        );
      }
    }
    savedTrial = null;
  }

  @override
  void initState() {
    super.initState();
    run();
  }

  @override
  void dispose() {
    code.dispose();
    scroll.dispose();
    super.dispose();
  }

  void invalidate() {
    error = null;
    quote = null;
    requestId = null;
    savedTrial = null;
  }

  Future<void> run([String? action, RecordMap? payload]) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final db = widget.db;
      db.requireOwner();
      if (db.pos == null) throw const PosFailure(403);
      if (action == 'activate') {
        final prefs = db.pos!.prefs;
        if (prefs.getString(trialKey) != savedTrial) {
          throw StateError('Otra activación está pendiente. Consulta tu plan.');
        }
        final attempt = jsonEncode({
          'requestId': requestId,
          'plan': payload!['plan'],
          'due': payload['due'],
          'months': payload['months'],
          'rateVersion': payload['rateVersion'],
          'couponHash': couponHash(requestId!, payload['code']),
        });
        if (savedTrial != null && savedTrial != attempt) {
          throw StateError('Escribe el mismo cupón de la solicitud original.');
        }
        if (savedTrial == null && !await prefs.setString(trialKey, attempt)) {
          await prefs.reload();
          throw StateError(
            'No se envió la solicitud. Revisa el almacenamiento.',
          );
        }
        savedTrial = attempt;
      }
      final result = await db.pos!.api.request(
        action == null ? 'subscription' : 'subscription/$action',
        payload,
      );
      if (!mounted) return;
      if (action == 'quote') {
        quote = result;
        requestId = subscriptionRequestId();
      } else {
        if (result['plan'] is! String || result['plans'] is! List) {
          throw const PosFailure(502);
        }
        if (action == 'activate') await clearTrial();
        if (!mounted) return;
        account = result;
        cancelId = null;
        selected = null;
        code.clear();
        invalidate();
        recoverTrial();
        if (action != null) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                result['commercial'] == true
                    ? 'Consulta la vigencia actualizada de tu plan.'
                    : result['nextPlan'] == null
                    ? "Plan ${result['plan']} activo. Sin cargos reales."
                    : "Conservas ${result['plan']} hasta el fin del periodo. Después sigue ${result['nextPlan']}.",
              ),
            ),
          );
          if (scroll.hasClients) scroll.jumpTo(0);
        }
      }
    } on PosFailure catch (e) {
      if (action == 'activate' && [400, 409, 422].contains(e.status)) {
        try {
          await clearTrial();
        } catch (_) {
          error = 'Revisa el almacenamiento y consulta tu plan.';
          return;
        }
      }
      if (e.status == 409 ||
          e.status == 403 ||
          e.status == 422 ||
          e.status == 400) {
        invalidate();
      }
      error = switch (e.status) {
        409 when action == 'cancel' =>
          'La vigencia cambió. Consulta el plan antes de confirmar.',
        409 => 'El cupón ya no está disponible o el precio cambió. Vuelve a calcular el total.',
        403 => 'La cuenta o el servidor no permiten esta operación.',
        400 || 422 => 'Revisa el plan y el código del cupón.',
        _ => e.toString(),
      };
    } on StateError catch (e) {
      error = e.message;
    } catch (_) {
      error = 'No se pudo comprobar la suscripción. Revisa el almacenamiento e inténtalo de nuevo.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> cancel() async {
    final commercial = account?['commercial'] == true;
    final until = account?['paidThrough'];
    final through = account?['throughId'];
    if (commercial && (until is! int || through is! int)) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: const Text('¿Volver a Esencial?'),
        content: Text(
          commercial
              ? 'Conservas todos los periodos pagados hasta el ${date(until)}. Después pasarás a Esencial. El cambio no solicita un reembolso ni cancela cargos contratados fuera de Cobrario.'
              : 'Conservas el periodo actual en todas las sucursales. Al vencer Plus se pausan el catálogo público y los pedidos nuevos. Conservas el inventario, el diseño y los pedidos anteriores.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Conservar plan'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Volver a Esencial'),
          ),
        ],
      ),
    );
    if (ok == true && mounted) {
      await run('cancel', {
        if (commercial) ...{
          'requestId': cancelId ??= subscriptionRequestId(),
          'throughId': through,
          'untilMs': until,
        },
      });
    }
  }

  Future<void> review() async {
    FocusScope.of(context).unfocus();
    await run('quote', {'plan': selected, 'code': code.text.trim()});
    final offer = quote;
    if (!mounted || offer == null) return;
    final months = offer['months'];
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: Text("Activar ${offer['plan']}"),
        content: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if ((offer['code'] ?? '') != '') Text("Cupón · ${offer['code']}"),
            Text("Precio mensual · ${money(offer['price'])} MXN"),
            if (offer['rateVersion'] is int)
              Text("Tarifa ${offer['plan']} v${offer['rateVersion']}"),
            if (offer['starts'] is int)
              Text("Inicio · ${date(offer['starts'])}"),
            Text(
              '$months ${months == 1 ? 'mes' : 'meses'} · Hasta ${date(offer['until'])}',
            ),
            const SizedBox(height: 14),
            Text(
              "Total de prueba · ${money(offer['due'])} MXN",
              style: bold(18, context.accent),
            ),
            const SizedBox(height: 8),
            Text(
              account?['plan'] == 'Plus' && offer['plan'] == 'Pro'
                  ? 'Pro empieza al terminar Plus. Entonces se pausan el catálogo y los pedidos nuevos. Conservas el seguimiento de los anteriores.'
                  : 'Simulación sin cargos ni renovación automática para todas tus sucursales.',
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Editar'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Confirmar simulación'),
          ),
        ],
      ),
    );
    if (!mounted) return;
    if (ok == true) {
      await confirmOffer();
    } else {
      setState(invalidate);
    }
  }

  Future<void> confirmOffer() async {
    final offer = quote!;
    await run('activate', {
      'plan': offer['plan'],
      'code': offer['code'] ?? code.text.trim().toUpperCase(),
      'rateVersion': offer['rateVersion'] ?? 1,
      'due': offer['due'],
      'months': offer['months'],
      'requestId': requestId,
    });
  }

  Widget plan(RecordMap p) {
    final name = p['name'];
    final current = name == account!['plan'];
    final chosen = name == selected;
    final allow = account!['sandbox'] == true;
    final feature = switch (name) {
      'Pro' => '3,000 avisos mensuales de pedidos y stock bajo. Ventas por día y hora e informes PDF.',
      'Plus' => 'Tienda personalizada exclusiva con dirección propia por sucursal, catálogo público, QR, pedidos en línea y estadísticas. Comparte tu enlace en redes o imprime el QR en bolsas y tarjetas. Incluye Pro, 12,000 avisos mensuales con cortes y devoluciones, comparación de sucursales y caja en red local.',
      _ => '300 avisos mensuales de pedidos. Escaneo, ventas sin red durante tu sesión, lector de PC y productos más y menos vendidos.',
    };
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Material(
        color: chosen ? context.pale : context.surface,
        borderRadius: BorderRadius.circular(16),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                spacing: 12,
                children: [
                  Text(
                    '$name${current ? " · Actual" : ""}',
                    style: bold(18, current ? context.success : null),
                  ),
                  Text(
                    p['price'] == 0 ? 'Gratis' : "${money(p['price'])} / mes",
                    style: bold(16),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                "$feature Historial de ventas en inventario de hasta ${p['days']} días.",
                style: context.note,
              ),
              if (allow && name != 'Esencial') ...[
                const SizedBox(height: 8),
                if (chosen) ...[
                  TextField(
                    controller: code,
                    enabled:
                        !busy &&
                        (quote == null ||
                            (quote?['couponHash'] as String? ?? '').isNotEmpty),
                    autocorrect: false,
                    enableSuggestions: false,
                    textCapitalization: TextCapitalization.characters,
                    decoration: InputDecoration(
                      labelText:
                          (quote?['couponHash'] as String? ?? '').isNotEmpty
                          ? 'Cupón de la solicitud original'
                          : 'Cupón (opcional)',
                      prefixIcon: const Icon(Icons.local_offer_outlined),
                    ),
                    onChanged: (_) {
                      if (quote == null) setState(invalidate);
                    },
                  ),
                  if (error != null) Text(error!, style: context.errorText),
                  const SizedBox(height: 8),
                  if (quote == null)
                    FilledButton(
                      onPressed: busy ? null : review,
                      child: const Text('Revisar total'),
                    )
                  else ...[
                    Text(
                      "Confirmación de ${quote!['plan']} por ${money(quote!['due'])} MXN",
                      style: context.note,
                    ),
                    FilledButton(
                      onPressed: busy ? null : confirmOffer,
                      child: const Text('Reintentar confirmación'),
                    ),
                    TextButton(
                      onPressed: busy ? null : () => run(),
                      child: const Text('Verificar mi plan'),
                    ),
                  ],
                ] else
                  OutlinedButton(
                    onPressed: busy || quote != null
                        ? null
                        : () => setState(() {
                            selected = name;
                            invalidate();
                          }),
                    child: Text(current ? 'Ampliar periodo' : 'Elegir $name'),
                  ),
              ] else if (allow &&
                  !current &&
                  account!['cancelAtEnd'] != true &&
                  account!['nextPlan'] == null)
                TextButton(
                  onPressed: busy || quote != null ? null : cancel,
                  child: const Text('Volver a Esencial'),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Widget movement(RecordMap payment) {
    return Container(
      margin: const EdgeInsets.only(top: 12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: context.pale,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Último movimiento de tu plan', style: bold(15, context.accent)),
          const SizedBox(height: 6),
          Wrap(
            spacing: 12,
            runSpacing: 4,
            children: [
              Text("${payment['plan']} · Tarifa v${payment['rateVersion']}"),
              Text("${money(payment['gross'])} MXN", style: bold(15)),
            ],
          ),
          Text("Cobro del ${payment['day']} UTC", style: context.note),
          if (payment['refunded'] > 0)
            Text(
              "Reembolso acumulado de ${money(payment['refunded'])} MXN. Este pago dejó de dar acceso al plan.",
            )
          else if (payment['starts'] is int && payment['until'] is int)
            Text(
              "Del ${date(payment['starts'])} al ${date(payment['until'])} en tu horario local.",
              style: context.note,
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final data = account;
    return Scaffold(
      appBar: AppBar(title: const Text('Suscripción')),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 620),
            child: ListView(
              controller: scroll,
              padding: const EdgeInsets.all(16),
              children: [
                if (data != null) ...[
                  Text("Plan ${data['plan']}", style: bold(24)),
                  if (data['until'] != null)
                    Text("Vigente hasta ${date(data['until'])}"),
                  if (data['nextPlan'] != null)
                    Text(
                      "Al terminar el periodo pasarás a ${data['nextPlan']}.",
                      style: bold(14, context.accent),
                    ),
                  const SizedBox(height: 8),
                  Text(
                    data['sandbox'] == true
                        ? 'Simulación sin cargos ni renovación automática. Precios en MXN por negocio.'
                        : data['commercial'] == true
                        ? 'Precios en MXN por negocio. Cobrario verifica cada pago por separado y no hace cargos automáticos.'
                        : 'Precios en MXN por negocio. La activación está deshabilitada en este servidor.',
                    style: context.note,
                  ),
                  Text(
                    'Al vencer conservas tus pedidos anteriores y el acceso a fiado para consultar saldos y registrar abonos.',
                    style: context.note,
                  ),
                  if (data['commercial'] == true) ...[
                    if (data['lastPayment'] is RecordMap)
                      movement(data['lastPayment']),
                    if (data['scheduled'] is RecordMap &&
                        data['nextPlan'] == null)
                      Text(
                        "El siguiente periodo de ${data['scheduled']['plan']} comienza el ${date(data['scheduled']['starts'])}.",
                      ),
                    if (data['paidThrough'] is int && data['throughId'] is int)
                      if (data['cancelAtEnd'] == true)
                        Text(
                          "Cambio a Esencial registrado para el ${date(data['paidThrough'])}.",
                          style: bold(14, context.accent),
                        )
                      else
                        TextButton(
                          onPressed: busy ? null : cancel,
                          child: const Text('Volver a Esencial'),
                        ),
                    OutlinedButton(
                      onPressed: busy ? null : () => run(),
                      child: const Text('Consultar plan vigente'),
                    ),
                  ],
                  const SizedBox(height: 16),
                ],
                if (busy) const LinearProgressIndicator(),
                if (error != null && selected == null) ...[
                  Text(error!, style: context.errorText),
                  OutlinedButton(
                    onPressed: busy ? null : () => run(),
                    child: const Text('Reintentar'),
                  ),
                ],
                if (data != null)
                  for (final p in rows(data['plans'])) plan(p),
                if (data != null && widget.db.pos != null)
                  PushPreferences(
                    widget.db.pos!.api,
                    key: ValueKey(data['plan']),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
