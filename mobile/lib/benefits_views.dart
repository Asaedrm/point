import 'package:material_ui/material_ui.dart';

import 'scan_view.dart';
import 'stock_tools.dart';
import 'store.dart';
import 'team.dart';
import 'theme.dart';
import 'wallet.dart';
import 'warranty_fields.dart';

part 'warranty_views.dart';

const _gap = SizedBox(height: 14);

Widget _panel(List<Widget> children) => Builder(
  builder: (context) => Container(
    padding: const EdgeInsets.all(16),
    margin: const EdgeInsets.only(bottom: 14),
    decoration: BoxDecoration(
      color: context.surface,
      borderRadius: BorderRadius.circular(16),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: children,
    ),
  ),
);

Future<T?> _sheet<T>(
  BuildContext context,
  List<Widget> Function(BuildContext, StateSetter) items,
) => showModalBottomSheet<T>(
  context: context,
  showDragHandle: true,
  useSafeArea: true,
  isScrollControlled: true,
  builder: (ctx) => StatefulBuilder(
    builder: (ctx, refresh) => SafeArea(
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          20,
          0,
          20,
          20 + MediaQuery.viewInsetsOf(ctx).bottom,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: items(ctx, refresh),
        ),
      ),
    ),
  ),
);

Future<String?> _scanCode(BuildContext context, {bool wallet = false}) {
  var done = false;
  String? error;
  return _sheet<String>(
    context,
    (ctx, refresh) => [
      Text(
        wallet ? 'Escanear Cobrario Wallet' : 'Escanear ticket',
        style: bold(21),
      ),
      _gap,
      SizedBox(
        height: 280,
        child: ScanView(
          qr: true,
          hint: wallet
              ? 'QR personal de Cobrario Wallet'
              : 'QR de cambios y devoluciones',
          onRead: (code) {
            if (done) return;
            if (wallet ? isWalletCode(code) : isReceipt(code)) {
              done = true;
              Navigator.pop(ctx, code);
            } else {
              refresh(
                () => error = wallet
                    ? 'Usa el QR personal de Cobrario Wallet.'
                    : 'Usa el QR al pie del ticket.',
              );
            }
          },
        ),
      ),
      if (error != null) Text(error!, style: context.errorText),
      _gap,
      TextButton(
        onPressed: () => Navigator.pop(ctx),
        child: const Text('Cancelar'),
      ),
    ],
  );
}

class RewardPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const RewardPage(this.db, {super.key, required this.save});
  @override
  State<RewardPage> createState() => _RewardPageState();
}

class _RewardPageState extends State<RewardPage> {
  Store get db => widget.db;
  RewardBalance? balance;
  bool busy = false;
  String? error, success;

  Future<void> settings() async {
    final config = db.rewards;
    bool enabled = config['enabled'];
    var price = (config['step'] / 100).toStringAsFixed(2);
    var points = config['threshold'].toString();
    var selected = db.gift;
    String? warning;
    final ok = await _sheet<bool>(
      context,
      (ctx, refresh) => [
        Text('Programa de puntos', style: bold(22)),
        Text(db.shop['name'], style: context.note),
        SwitchListTile(
          title: const Text('Programa activo'),
          value: enabled,
          contentPadding: EdgeInsets.zero,
          onChanged: (value) => refresh(() => enabled = value),
        ),
        TextFormField(
          initialValue: price,
          onChanged: (text) => price = text.trim(),
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: const InputDecoration(
            labelText: 'Importe por punto',
            prefixText: r'$ ',
            suffixText: 'MXN',
          ),
        ),
        _gap,
        TextFormField(
          initialValue: points,
          onChanged: (text) => points = text.trim(),
          keyboardType: TextInputType.number,
          decoration: const InputDecoration(labelText: 'Puntos para canjear'),
        ),
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: selected != null ? thumbnail(selected!) : null,
          title: Text('Producto de regalo', style: context.note),
          subtitle: Text(
            selected?['name'] ?? 'Elegir producto',
            style: bold(16),
          ),
          trailing: const Icon(Icons.chevron_right),
          onTap: () async {
            FocusScope.of(ctx).unfocus();
            final p = await chooseStockProduct(ctx, db);
            if (ctx.mounted && p != null) refresh(() => selected = p);
          },
        ),
        Text(
          'Los cambios aplican a nuevas ventas. Los tickets anteriores conservan sus puntos.',
          style: context.note,
        ),
        if (warning != null) Text(warning!, style: context.errorText),
        _gap,
        FilledButton(
          onPressed: () {
            try {
              final step = RegExp(r'^\d{1,6}([.,]\d{1,2})?$').hasMatch(price)
                  ? asCents(price)
                  : 0;
              if (selected == null) throw StateError('Elige el regalo.');
              db.configureRewards(
                enabled,
                step,
                int.tryParse(points, radix: 10) ?? 0,
                selected!,
              );
              Navigator.pop(ctx, true);
            } on StateError catch (e) {
              refresh(() => warning = e.message);
            }
          },
          child: const Text('Guardar programa'),
        ),
      ],
    );
    if (!mounted || ok != true) return;
    widget.save();
    setState(clear);
  }

  Future<void> lookup({bool scan = false}) async {
    if (busy) return;
    String input = '';
    final key = GlobalKey<FormState>();
    final code = scan
        ? await _scanCode(context, wallet: true)
        : await _sheet<String>(
            context,
            (ctx, _) => [
              Text('Consultar puntos', style: bold(21)),
              _gap,
              Form(
                key: key,
                child: TextFormField(
                  autofocus: true,
                  obscureText: true,
                  autocorrect: false,
                  enableSuggestions: false,
                  autofillHints: null,
                  keyboardType: TextInputType.phone,
                  maxLength: 24,
                  decoration: const InputDecoration(
                    labelText: 'Celular de Wallet',
                    hintText: '10 dígitos',
                  ),
                  validator: (v) =>
                      phoneKey(v ?? '').isEmpty ? 'Revisa el celular.' : null,
                  onChanged: (text) => input = text,
                ),
              ),
              Text(
                'El número solo se usa para consultar el saldo de esta sucursal.',
                style: context.note,
              ),
              _gap,
              FilledButton(
                onPressed: () {
                  if (key.currentState!.validate()) Navigator.pop(ctx, input);
                },
                child: const Text('Ver saldo'),
              ),
            ],
          );
    if (!mounted || code == null) return;
    setState(() {
      clear();
      busy = true;
    });
    try {
      final result = await db.rewardBalance(code);
      if (mounted) setState(() => balance = result);
    } on StateError catch (e) {
      error = e.message;
    } catch (_) {
      error = 'Sin conexión con Cobrario Wallet. Vuelve a consultar.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  void clear() {
    balance = null;
    success = error = null;
  }

  Future<void> redeem() async {
    if (busy) return;
    final pending = db.pendingRedemption;
    final product = pending?['product'] ?? db.gift?['name'];
    final points = pending?['points'] ?? db.rewards['threshold'];
    if (pending == null) {
      final ok = await _sheet<bool>(
        context,
        (ctx, _) => [
          Text('Confirmar canje', style: bold(21)),
          _gap,
          Text('1 × $product', style: bold(18)),
          Text(
            'Se descontarán ${rewardPoints(points)} y una unidad del inventario. El cliente no paga nada.',
          ),
          _gap,
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Confirmar canje'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
        ],
      );
      if (!mounted || ok != true) return;
    }
    setState(() {
      busy = true;
      success = error = null;
    });
    final access = balance;
    balance = null;
    try {
      final left = await db.redeemReward(access);
      if (!mounted) return;
      success = 'Canje registrado · Saldo de ${rewardPoints(left)}';
      widget.save();
    } on StateError catch (e) {
      error = e.message;
    } catch (_) {
      error = 'No hubo respuesta de Cobrario Wallet. Comprueba la conexión.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final config = db.rewards;
    final product = db.gift;
    final int requiredPoints = config['threshold'];
    final balancePoints = balance?.points;
    final stock = product == null ? 0 : db.available(product);
    final pending = db.pendingRedemption;
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Recompensas'),
          actions: [
            if (db.canManage)
              IconButton(
                tooltip: 'Configurar programa',
                onPressed: busy || pending != null ? null : settings,
                icon: const Icon(Icons.tune),
              ),
          ],
        ),
        body: SafeArea(
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              _panel([
                Text(
                  config['enabled']
                      ? '1 punto por cada ${money(config['step'])}'
                      : 'Programa pausado',
                  style: bold(19),
                ),
                Text(db.shop['name'], style: context.note),
                const Divider(height: 28),
                Row(
                  children: [
                    if (product != null) ...[
                      thumbnail(product),
                      const SizedBox(width: 12),
                    ],
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            product?['name'] ?? 'Sin producto',
                            style: bold(16),
                          ),
                          Text(
                            "${rewardPoints(requiredPoints)} · $stock ${stock == 1 ? 'disponible' : 'disponibles'}",
                            style: context.note,
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ]),
              if (error != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 14),
                  child: Semantics(
                    liveRegion: true,
                    child: Text(error!, style: context.errorText),
                  ),
                ),
              if (success != null)
                _panel([Text(success!, style: bold(16, context.success))]),
              if (busy)
                const LinearProgressIndicator()
              else if (pending != null)
                _panel([
                  Text('Canje pendiente', style: bold(17)),
                  Text(
                    "1 × ${pending['product']} · ${rewardPoints(pending['points'])}",
                  ),
                  Text(
                    'Confirma el resultado antes de entregar el regalo. El reintento usa el mismo folio.',
                    style: context.note,
                  ),
                  _gap,
                  FilledButton(
                    onPressed: redeem,
                    child: const Text('Reintentar canje'),
                  ),
                ])
              else if (balancePoints != null)
                _panel([
                  Text('Saldo en esta sucursal', style: context.note),
                  Text(
                    rewardPoints(balancePoints),
                    style: bold(26, context.accent),
                  ),
                  _gap,
                  LinearProgressIndicator(
                    value: (balancePoints / requiredPoints).clamp(0, 1),
                    color: context.accent,
                    backgroundColor: context.pale,
                    minHeight: 7,
                    borderRadius: BorderRadius.circular(4),
                  ),
                  _gap,
                  if (balancePoints < requiredPoints)
                    Text(
                      requiredPoints - balancePoints == 1
                          ? 'Falta 1 punto para el regalo.'
                          : 'Faltan ${requiredPoints - balancePoints} puntos para el regalo.',
                    )
                  else if (stock == 0)
                    Text(
                      'Sin unidades vigentes del regalo.',
                      style: context.errorText,
                    )
                  else if (config['enabled'])
                    FilledButton(
                      onPressed: redeem,
                      child: Text('Canjear ${rewardPoints(requiredPoints)}'),
                    ),
                  TextButton(
                    onPressed: () => setState(clear),
                    child: const Text('Cerrar consulta'),
                  ),
                ])
              else ...[
                FilledButton.icon(
                  onPressed: () => lookup(scan: true),
                  icon: const Icon(Icons.qr_code_scanner),
                  label: const Text('Escanear Wallet'),
                ),
                OutlinedButton.icon(
                  onPressed: lookup,
                  icon: const Icon(Icons.phone_android),
                  label: const Text('Consultar por celular'),
                ),
              ],
              _gap,
              Text('Canjes de la sucursal', style: bold(18)),
              _gap,
              if (db.redemptions.isEmpty)
                Text(
                  'Todavía no se han entregado regalos.',
                  style: context.note,
                ),
              for (final entry in db.redemptions)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(entry['product']),
                  subtitle: Text("${date(entry['at'])} · ${entry['box']}"),
                  trailing: Text("${entry['points']} pts.", style: bold(14)),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
