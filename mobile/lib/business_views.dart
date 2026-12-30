import 'package:flutter/services.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import 'package:printing/printing.dart';

import 'business.dart';
import 'measured_amount.dart';
import 'account_settings.dart';
import 'subscription.dart';
import 'shop_views.dart';
import 'shop_media.dart';
import 'quotes.dart';
import 'quotes_views.dart';
import 'stocktake_views.dart';
import 'labels_views.dart';
import 'growth.dart';
import 'scan_view.dart';
import 'benefits_views.dart';
import 'ticket.dart';
import 'team.dart';
import 'invoice.dart';
import 'stock_tools.dart';
import 'point_sheet.dart';
import 'store.dart';
import 'theme.dart';

part 'purchases.dart';
part 'growth_views.dart';
part 'growth_insights.dart';
part 'team_views.dart';
part 'invoice_views.dart';
part 'reconciliation.dart';

const _gap = SizedBox(height: 16);

Widget _panel(List<Widget> children) => Material(
  borderRadius: BorderRadius.circular(16),
  child: Padding(
    padding: const EdgeInsets.all(16),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: children,
    ),
  ),
);

Widget _item(String title, String value, {Color? color, bool strong = false}) =>
    Builder(
      builder: (context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Wrap(
          spacing: 8,
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Text(title, style: strong ? bold(18) : context.note),
            Text(
              value,
              style: strong ? bold(21, context.accent) : bold(16, color),
            ),
          ],
        ),
      ),
    );

String? _required(String? v) =>
    v == null || v.trim().isEmpty ? 'Campo obligatorio' : null;
String? _amountError(String? raw) {
  final v = raw?.trim() ?? '';
  return RegExp(r'^\d{1,8}([.,]\d{1,2})?$').hasMatch(v) && asCents(v) > 0
      ? null
      : 'Importe mayor a cero';
}

void _notify(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(content: Text(message), duration: const Duration(seconds: 2)),
    );
}

class BusinessMenu extends StatelessWidget {
  final Store db;
  final VoidCallback save;
  final VoidCallback? onSell;
  final VoidCallback? localSettings;
  final Future<void> Function()? onRevoked;
  const BusinessMenu(
    this.db, {
    super.key,
    required this.save,
    this.onSell,
    this.localSettings,
    this.onRevoked,
  });
  @override
  Widget build(BuildContext context) {
    final pending = db.canManage
        ? db.orders.where((o) => o['status'] == 'Pendiente').length
        : 0;
    final requests = db.isOwner
        ? db.approvals.where((r) => r['status'] == 'Pendiente').length
        : 0;
    Widget entry(IconData icon, String title, String subtitle, Widget page) =>
        ListTile(
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 4,
          ),
          leading: Icon(icon, color: context.accent),
          title: Text(title, style: bold(16)),
          subtitle: Text(subtitle, style: context.note),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => Navigator.push(
            context,
            MaterialPageRoute<void>(builder: (_) => page),
          ),
        );
    Widget section(String name, List<Widget> list) => Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(name, style: bold(16)),
          const SizedBox(height: 8),
          Material(
            color: context.surface,
            borderRadius: BorderRadius.circular(16),
            clipBehavior: Clip.antiAlias,
            child: Column(
              children: [
                for (final (i, item) in list.indexed) ...[
                  if (i != 0) const Divider(height: 1, indent: 56),
                  item,
                ],
              ],
            ),
          ),
        ],
      ),
    );
    return SingleChildScrollView(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(child: Text('Mi negocio', style: bold(25))),
              const ThemeButton(),
            ],
          ),
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(db.actor, style: bold(16)),
            subtitle: Text(
              db.pos == null
                  ? '${db.role} · Perfil demo'
                  : '${db.role} · ${db.shop['name']}',
              style: context.note,
            ),
            trailing: db.pos != null
                ? null
                : TextButton(
                    onPressed: () => _chooseOperator(context, db, save),
                    child: const Text('Cambiar operador'),
                  ),
          ),
          if (localSettings != null)
            section('Operación', [
              ListTile(
                leading: Icon(
                  Icons.point_of_sale_outlined,
                  color: context.accent,
                ),
                title: Text('Sucursal y caja', style: bold(16)),
                subtitle: const Text(
                  'La PC administra el turno. Las demás herramientas estarán disponibles al cerrarlo y sincronizar.',
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: localSettings,
              ),
            ])
          else
            PanelColumns(
              first: [
                if (db.isOwner)
                  section('Dirección', [
                    if (db.pos != null)
                      entry(
                        Icons.location_on_outlined,
                        'Datos del negocio',
                        'Dirección y ubicación de esta sucursal',
                        BusinessProfilePage(db.pos!.api, db.shop['name']),
                      ),
                    entry(
                      Icons.store_mall_directory_outlined,
                      'Modo propietario',
                      requests > 0
                          ? '$requests por autorizar'
                          : db.pos == null
                          ? 'Todas las sucursales'
                          : db.shop['name'],
                      _OwnerPage(db, save),
                    ),
                    if (db.pos != null)
                      entry(
                        Icons.people_outline,
                        'Equipo y permisos',
                        'Cuentas y sucursales',
                        _Accounts(db),
                      )
                    else
                      entry(
                        Icons.people_outline,
                        'Equipo y permisos',
                        '${db.team.where((e) => e['active']).length} perfiles activos',
                        _TeamPage(db, save),
                      ),
                    if (db.pos != null)
                      entry(
                        Icons.card_membership_outlined,
                        'Suscripción',
                        'Comparar planes y aplicar un cupón',
                        SubscriptionPage(db),
                      ),
                    entry(
                      Icons.history,
                      'Auditoría',
                      'Revisar movimientos',
                      _AuditPage(db),
                    ),
                  ]),
                section('Pedidos y tienda', [
                  entry(
                    Icons.shopping_bag_outlined,
                    pickupTitle,
                    'Pedidos de tienda · ${db.awaitingPickup.length} abiertos',
                    _PickupPage(db, save),
                  ),
                  if (db.canManage)
                    entry(
                      Icons.storefront_outlined,
                      shopChannel,
                      db.pos != null
                          ? 'Tienda personalizada · Plus'
                          : db.storefront['open']
                          ? 'Catálogo y enlace de compra'
                          : 'Tienda en pausa',
                      StoreSettings(db, save),
                    ),
                ]),
                if (db.canManage)
                  section('Planificación', [
                    entry(
                      Icons.insights_outlined,
                      forecastTitle,
                      'Proyección de compras',
                      _ForecastPage(db, save),
                    ),
                    entry(
                      Icons.question_answer_outlined,
                      'Asistente de negocio',
                      'Consulta ventas e inventario',
                      _AdvisorPage(db, save),
                    ),
                  ]),
              ],
              second: [
                if (db.pos != null && onRevoked != null)
                  section('Mi cuenta', [
                    entry(
                      Icons.phonelink_lock,
                      'Verificación en dos pasos',
                      'Configurar mi aplicación de autenticación',
                      TwoFactorPage(
                        db.pos!.api,
                        onRevoked: onRevoked!,
                        canLeave: () =>
                            db.cart.isEmpty &&
                            db.pos!.pending == 0 &&
                            db.pendingRedemption == null,
                      ),
                    ),
                  ]),
                section('Operación', [
                  entry(
                    Icons.request_quote_outlined,
                    'Cotizaciones',
                    '${db.openQuotes.length} vigentes',
                    QuotesPage(db, save: save, onLoad: onSell ?? () {}),
                  ),
                  if (db.canManage) ...[
                    entry(
                      Icons.fact_check_outlined,
                      'Conteo físico',
                      'Escanear y revisar diferencias',
                      StocktakePage(db, save: save),
                    ),
                    entry(
                      Icons.barcode_reader,
                      'Etiquetas de barras',
                      'Imprimir precios y códigos',
                      LabelsPage(db),
                    ),
                  ],
                  entry(
                    Icons.bookmark_border,
                    'Apartados',
                    '${db.openLayaways.length} activos',
                    LayawaysPage(db, save: save),
                  ),
                  if (!posUrl.startsWith('https://'))
                    entry(
                      Icons.description_outlined,
                      'Facturación',
                      '${db.invoices.length} emitidas · Demo',
                      _BillingPage(db, save),
                    ),
                  if (db.canManage) ...[
                    entry(
                      Icons.sell_outlined,
                      'Promociones',
                      '${db.activePromotions.length} activas',
                      PromotionsPage(db, save: save),
                    ),
                    entry(
                      Icons.local_shipping_outlined,
                      'Compras y proveedores',
                      pending == 1
                          ? '1 pedido pendiente'
                          : '$pending pedidos pendientes',
                      _Purchases(db, save),
                    ),
                    entry(
                      Icons.event_available_outlined,
                      'Lotes y mermas',
                      '${db.expiringLots.length} alertas de caducidad',
                      LotsPage(db, save: save),
                    ),
                  ],
                ]),
                section('Cobrario Wallet', [
                  entry(
                    Icons.redeem_outlined,
                    'Recompensas',
                    'Consultar puntos y canjear regalos',
                    RewardPage(db, save: save),
                  ),
                  entry(
                    Icons.verified_outlined,
                    'Garantías',
                    'Verificar ticket y solicitudes',
                    WarrantyPage(db, save: save),
                  ),
                ]),
                if (db.canManage)
                  section('Finanzas', [
                    entry(
                      Icons.trending_up,
                      'Gastos y rentabilidad',
                      'Utilidad de hoy · ${money(db.profit().net)}',
                      _Finances(db, save),
                    ),
                    entry(
                      Icons.fact_check_outlined,
                      'Conciliación de pagos',
                      'Revisar por día y caja',
                      _Reconcile(db, save),
                    ),
                  ]),
              ],
            ),
          if (db.pos == null)
            Text(
              'Cobrario · Datos de prueba en MXN',
              style: context.note,
              textAlign: TextAlign.center,
            ),
        ],
      ),
    );
  }
}

class _Legend extends StatelessWidget {
  final String name;
  final Color color;
  const _Legend(this.name, this.color);
  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      ColoredBox(color: color, child: const SizedBox.square(dimension: 9)),
      const SizedBox(width: 5),
      Text(name, style: TextStyle(color: context.muted, fontSize: 12)),
    ],
  );
}

class _Finances extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  final bool month;
  const _Finances(this.db, this.save, {this.month = false});
  @override
  State<_Finances> createState() => _FinancesState();
}

class _FinancesState extends State<_Finances> {
  late bool month = widget.month;

  Future<void> add() async {
    final key = GlobalKey<FormState>();
    var category = expenseCategories.first, concept = '';
    var amount = 0;
    final confirmed = await showSheetForm<bool>(
      context,
      title: 'Nuevo gasto',
      builder: (ctx, _) => [
        Form(
          key: key,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextFormField(
                decoration: const InputDecoration(labelText: 'Concepto'),
                textCapitalization: TextCapitalization.sentences,
                maxLength: 100,
                textInputAction: TextInputAction.next,
                validator: _required,
                onSaved: (v) => concept = v!,
              ),
              DropdownButtonFormField<String>(
                isExpanded: true,
                initialValue: category,
                decoration: const InputDecoration(labelText: 'Categoría'),
                items: [
                  for (final c in expenseCategories)
                    DropdownMenuItem(value: c, child: Text(c)),
                ],
                onChanged: (v) => category = v!,
              ),
              _gap,
              TextFormField(
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: const InputDecoration(
                  labelText: 'Importe',
                  prefixText: r'$ ',
                ),
                validator: _amountError,
                onSaved: (v) => amount = asCents(v!),
              ),
              _gap,
              Text(
                'Se registra hoy como gasto operativo de la sucursal. No modifica el efectivo en caja.',
                style: context.note,
              ),
              _gap,
              FilledButton(
                onPressed: () {
                  if (!key.currentState!.validate()) return;
                  key.currentState!.save();
                  Navigator.pop(ctx, true);
                },
                child: const Text('Guardar gasto'),
              ),
            ],
          ),
        ),
      ],
    );
    if (!mounted || confirmed != true) return;
    setState(() => widget.db.addExpense(category, concept, amount));
    widget.save();
    _notify(context, 'Gasto registrado');
  }

  @override
  Widget build(BuildContext context) {
    final profit = widget.db.profit(month: month);
    final net = profit.net;
    final margin = profit.sales > 0 ? 100 * net / profit.sales : null;
    return Scaffold(
      appBar: AppBar(title: const Text('Gastos y rentabilidad')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            SegmentedButton<bool>(
              showSelectedIcon: false,
              segments: const [
                ButtonSegment(value: false, label: Text('Hoy')),
                ButtonSegment(value: true, label: Text('Este mes')),
              ],
              selected: {month},
              onSelectionChanged: (s) => setState(() => month = s.first),
            ),
            _gap,
            _panel([
              Text('Utilidad estimada', style: context.note),
              Align(
                alignment: Alignment.centerLeft,
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    money(net),
                    style: bold(32, net < 0 ? context.warning : context.ink),
                  ),
                ),
              ),
              if (margin != null)
                Text(
                  'Margen operativo de ${margin.toStringAsFixed(1)} %',
                  style: context.note,
                ),
              if (profit.sales > 0 && net >= 0) ...[
                const SizedBox(height: 16),
                ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: SizedBox(
                    height: 10,
                    child: Row(
                      children: [
                        if (net > 0)
                          Expanded(
                            flex: net,
                            child: ColoredBox(
                              color: context.accent,
                              child: SizedBox.expand(),
                            ),
                          ),
                        if (profit.costs > 0)
                          Expanded(
                            flex: profit.costs,
                            child: const ColoredBox(
                              color: Color(0xffa7c0ff),
                              child: SizedBox.expand(),
                            ),
                          ),
                        if (profit.shrinkage > 0)
                          Expanded(
                            flex: profit.shrinkage,
                            child: const ColoredBox(
                              color: Color(0xffcc635a),
                              child: SizedBox.expand(),
                            ),
                          ),
                        if (profit.rewardsCost > 0)
                          Expanded(
                            flex: profit.rewardsCost,
                            child: const ColoredBox(
                              color: Color(0xff168277),
                              child: SizedBox.expand(),
                            ),
                          ),
                        if (profit.spent > 0)
                          Expanded(
                            flex: profit.spent,
                            child: const ColoredBox(
                              color: Color(0xfff5ad4f),
                              child: SizedBox.expand(),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                Wrap(
                  spacing: 12,
                  children: [
                    _Legend('Utilidad', context.accent),
                    const _Legend('Costo', Color(0xffa7c0ff)),
                    if (profit.shrinkage > 0)
                      const _Legend('Mermas', Color(0xffcc635a)),
                    if (profit.rewardsCost > 0)
                      const _Legend('Canjes', Color(0xff168277)),
                    const _Legend('Gastos', Color(0xfff5ad4f)),
                  ],
                ),
              ],
              const Divider(height: 28),
              _item('Ventas netas', money(profit.sales)),
              _item('Costo de lo vendido', money(-profit.costs)),
              if (profit.shrinkage > 0)
                _item('Mermas', money(-profit.shrinkage)),
              if (profit.rewardsCost > 0)
                _item('Costo de canjes', money(-profit.rewardsCost)),
              _item('Gastos operativos', money(-profit.spent)),
            ]),
            const SizedBox(height: 8),
            Text(
              'Se descuentan las devoluciones de las ventas del periodo. Las compras se reflejan al vender los productos.',
              style: context.note,
            ),
            _gap,
            Wrap(
              alignment: WrapAlignment.spaceBetween,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                Text('Gastos (${profit.expenses.length})', style: bold(19)),
                TextButton.icon(
                  onPressed: add,
                  icon: const Icon(Icons.add),
                  label: const Text('Nuevo gasto'),
                ),
              ],
            ),
            if (profit.expenses.isEmpty)
              Text('Sin gastos en este periodo.', style: context.note)
            else
              _panel([
                for (final (i, exp) in profit.expenses.indexed) ...[
                  if (i > 0) const Divider(height: 24),
                  _item(exp['concept'], money(exp['total'])),
                  Text(
                    "${exp['category']} · ${date(exp['at'])}",
                    style: context.note,
                  ),
                ],
              ]),
          ],
        ),
      ),
    );
  }
}
