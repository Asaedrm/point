import 'package:material_ui/material_ui.dart';

import 'store.dart';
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
      final result = await db.pos!.api.request(
        action == null ? 'subscription' : 'subscription/$action',
        payload,
      );
      if (!mounted) return;
      if (action == 'quote') {
        quote = result;
        requestId = subscriptionRequestId();
      } else {
        account = result;
        selected = null;
        code.clear();
        invalidate();
        if (action != null) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                "Plan ${result['plan']} activo. Sin cargos reales.",
              ),
            ),
          );
          if (scroll.hasClients) scroll.jumpTo(0);
        }
      }
    } on PosFailure catch (e) {
      if (e.status == 409 || e.status == 403 || e.status == 422) invalidate();
      error = switch (e.status) {
        409 => 'El cupón ya no está disponible o el precio cambió. Vuelve a calcular el total.',
        403 => 'La cuenta o el servidor no permiten esta operación.',
        400 || 422 => 'Revisa el plan y el código del cupón.',
        _ => e.toString(),
      };
    } on StateError catch (e) {
      error = e.message;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> cancel() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: const Text('¿Volver a Esencial?'),
        content: const Text(
          'Todas las sucursales perderán de inmediato el periodo restante y las métricas avanzadas. Tus ventas se conservan.',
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
    if (ok == true && mounted) await run('cancel', {});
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
            Text(
              '$months ${months == 1 ? 'mes' : 'meses'} · Hasta ${date(offer['until'])}',
            ),
            const SizedBox(height: 14),
            Text(
              "Total de prueba · ${money(offer['due'])} MXN",
              style: bold(18, context.accent),
            ),
            const SizedBox(height: 8),
            const Text(
              'Sin cargos ni renovación automática. El periodo empieza al confirmar y sustituye al actual en todas tus sucursales.',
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
      'code': offer['code'] ?? '',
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
      'Pro' =>
        'Descubre qué se vende por día y hora. Comparte las métricas en PDF.',
      'Plus' => 'Incluye Pro, comparación de sucursales en Admin y caja en red local con la app de escritorio.',
      _ => 'Escaneo, ventas sin red durante tu sesión, lector de PC y productos más y menos vendidos.',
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
                    enabled: !busy && quote == null,
                    autocorrect: false,
                    enableSuggestions: false,
                    textCapitalization: TextCapitalization.characters,
                    decoration: const InputDecoration(
                      labelText: 'Cupón (opcional)',
                      prefixIcon: Icon(Icons.local_offer_outlined),
                    ),
                    onChanged: (_) => setState(invalidate),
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
                    child: Text(current ? 'Reiniciar periodo' : 'Elegir $name'),
                  ),
              ] else if (allow && !current)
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
                  const SizedBox(height: 8),
                  Text(
                    data['sandbox'] == true
                        ? 'Simulación sin cargos ni renovación automática. Precios en MXN por negocio.'
                        : 'Precios en MXN por negocio. La activación está deshabilitada en este servidor.',
                    style: context.note,
                  ),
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
              ],
            ),
          ),
        ),
      ),
    );
  }
}
