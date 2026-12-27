import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart' show kReleaseMode;
import 'package:app_links/app_links.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'store.dart';
import 'biometrics.dart';
import 'team.dart';
import 'invoice.dart';
import 'business_views.dart';
import 'benefits_views.dart';
import 'theme.dart';
import 'poster.dart';
import 'ticket.dart';
import 'returns.dart';
import 'sheets.dart';
import 'sales.dart';
import 'quotes_views.dart';
import 'stocktake_views.dart';
import 'labels_views.dart';
import 'desktop_reader.dart';
import 'reader_link.dart';

part 'pos_views.dart';
part 'access_pages.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (kReleaseMode && !posUrl.startsWith('https://')) {
    runApp(
      const MaterialApp(
        home: Scaffold(
          body: Center(
            child: Text('Configura POINT_POS_URL con HTTPS para usar Cobrario.'),
          ),
        ),
      ),
    );
    return;
  }
  final prefs = await SharedPreferences.getInstance();
  if (posUrl.isNotEmpty) {
    runApp(Point.online(prefs, links: AppLinks().stringLinkStream));
    return;
  }
  final items = rows(
    jsonDecode(await rootBundle.loadString('assets/catalog.json')),
  );
  final store = Store(prefs, items);
  await store.save();
  runApp(Point(store, links: AppLinks().stringLinkStream));
}

class Point extends StatelessWidget {
  final Store? store;
  final SharedPreferences? prefs;
  final Stream<String>? links;
  const Point(Store db, {super.key, this.links}) : store = db, prefs = null;
  const Point.online(this.prefs, {super.key, this.links}) : store = null;
  @override
  Widget build(BuildContext context) => PointAppearance(
    prefs: prefs ?? store!.prefs,
    home: store == null
        ? PosGate(prefs!, links: links)
        : Home(store!, links: links),
  );
}

class Home extends StatefulWidget {
  final Store store;
  final Stream<String>? links;
  final Future<void> Function(bool)? leave;
  const Home(this.store, {super.key, this.links, this.leave});
  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> {
  Store get db => widget.store;
  int tab = 0;
  bool lowOnly = false;
  final query = TextEditingController();
  final focus = FocusNode();
  StreamSubscription<String>? invitations;
  Timer? walletTimer;
  Timer? _deferred;
  PosLive? _live;

  void _refreshLive() {
    _deferred?.cancel();
    final pos = db.pos!;
    if (!mounted || pos.locked || !pos.canRetry) return;
    if (pos.refreshing ||
        pos.syncing ||
        db.cart.isNotEmpty ||
        db.wallet != null ||
        db.pendingRedemption != null ||
        ModalRoute.of(context)?.isCurrent != true) {
      _deferred = Timer(const Duration(seconds: 2), _refreshLive);
      return;
    }
    unawaited(
      pos.refresh().then((_) {
        if (mounted) setState(() {});
      }),
    );
  }

  @override
  void initState() {
    super.initState();
    if (!db.canManage) tab = 1;
    invitations = widget.links?.listen(invite);
    if (db.pos != null) {
      db.pos!.addListener(sessionChanged);
      _live = db.pos!.api.listenForChanges(_refreshLive, () {
        if (!mounted) return;
        db.pos!.failure = 401;
        sessionChanged();
      });
      walletTimer = Timer.periodic(const Duration(seconds: 30), (_) {
        final pos = db.pos!;
        if (pos.queue.isNotEmpty && pos.canRetry) unawaited(pos.sync());
        _refreshLive();
      });
      return;
    }
    unawaited(db.syncWallet());
    walletTimer = Timer.periodic(
      const Duration(seconds: 15),
      (_) => unawaited(db.syncWallet()),
    );
  }

  // An external URL may come from another app. Ask before opening the
  // camera or contacting a local device, and never interrupt checkout.
  Future<void> invite(String raw) async {
    if (!mounted || ModalRoute.isCurrentOf(context) != true) return;
    final code = PairCode.parse(raw);
    if (code == null) {
      message('QR no válido. Abre Lector PC y escanea el QR de Cobrario.');
      return;
    }
    final approved = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('¿Vincular con la caja?'),
        content: Text(
          'Cobrario usará la cámara para enviar códigos a ${code.address}. Continúa solo si escaneaste el QR en tu computadora.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Vincular'),
          ),
        ],
      ),
    );
    if (approved != true || !mounted) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(builder: (_) => DesktopReader(invitation: code)),
    );
  }

  void sessionChanged() {
    if (!mounted || db.pos!.stopped || !db.pos!.locked) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || db.pos!.stopped) return;
      widget.leave?.call(true);
      Navigator.of(context).popUntil((route) => route.isFirst);
    });
  }

  @override
  void dispose() {
    db.pos?.removeListener(sessionChanged);
    walletTimer?.cancel();
    _live?.stop();
    _deferred?.cancel();
    invitations?.cancel();
    query.dispose();
    focus.dispose();
    super.dispose();
  }

  void message(String text) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(content: Text(text), duration: const Duration(seconds: 2)),
      );
  }

  void update() {
    setState(() {});
    db.save().then((ok) {
      if (!ok && mounted) message('No se pudo guardar en el dispositivo');
    });
  }

  void go(int index, {bool low = false}) {
    focus.unfocus();
    setState(() {
      tab = index;
      lowOnly = low;
      query.clear();
    });
  }

  Future<void> edit([RecordMap? p]) async {
    if (!db.canManage) return;
    final changed = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => ProductEditor(db, p),
    );
    if (mounted && changed == true) {
      query.clear();
      update();
    }
  }

  Future<void> startReturn({RecordMap? sale, String? code}) async {
    focus.unfocus();
    await Navigator.push(
      context,
      MaterialPageRoute<void>(
        builder: (_) => Returns(db, sale: sale, code: code),
      ),
    );
    if (mounted) setState(() {});
  }

  Future<void> receipt(RecordMap s) async {
    final returned = db.returned(s);
    final confirm = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) => SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Ticket #${s['id']}', style: bold(24)),
              if (s['wallet'] != null || s['walletLinked'] == true)
                Text(
                  s['walletPending'] != null
                      ? 'Envío a Wallet pendiente'
                      : 'Ticket enviado a Wallet',
                ),
              if (s['rewardStep'] != null)
                Text(
                  'Puntos del ticket · ${awardedPoints(s, db.credited(s))}',
                  style: bold(14, context.accent),
                ),
              Text('${date(s['at'])} · ${db.tillAt(s['box'])}'),
              if (s['layawayId'] != null)
                Text(
                  "Apartado A${s['layawayId']} · Anticipos ${money(s['deposit'])}",
                ),
              if (savings(rows(s['lines'])) > 0)
                Text(
                  "Ahorro en promociones · ${money(savings(rows(s['lines'])))}",
                  style: bold(14, context.accent),
                ),
              if (s['exchangeOf'] != null)
                Text(
                  "Cambio de #${s['exchangeOf']} · ${settlement(s['total'] - s['allowance'])} ${money((s['total'] - s['allowance']).abs())}",
                ),
              const Divider(height: 32),
              for (final l in rows(s['lines']))
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text("${l['qty']} × ${l['name']}"),
                  subtitle: l['warrantyDays'] == null
                      ? null
                      : Text(
                          "Garantía · ${db.warrantyStatus(s, l)}\nHasta el ${warrantyDate(s, l)}",
                          style: TextStyle(color: context.muted),
                        ),
                  trailing: Text(money(l['total'])),
                ),
              const Divider(),
              Text('${s['method']} · ${money(s['total'])}', style: bold(20)),
              if (s['method'] == 'Mixto') Text(paymentSummary(paymentsOf(s))),
              const SizedBox(height: 14),
              FilledButton.icon(
                onPressed: () => showTicket(ctx, db, s),
                icon: const Icon(Icons.qr_code),
                label: const Text('Mostrar QR del ticket'),
              ),
              if (!returned)
                OutlinedButton.icon(
                  icon: const Icon(Icons.replay_rounded),
                  label: const Text('Repetir venta'),
                  onPressed: () async {
                    Navigator.pop(ctx);
                    if (await repeatSale(context, db, s, save: update) &&
                        mounted) {
                      go(1);
                    }
                  },
                ),
              if (rows(s['lines']).any((l) => l['warrantyDays'] != null))
                OutlinedButton.icon(
                  icon: const Icon(Icons.verified_user_outlined),
                  label: const Text('Ver garantías'),
                  onPressed: () {
                    Navigator.pop(ctx);
                    Navigator.push(
                      context,
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            WarrantyPage(db, save: update, initialSale: s),
                      ),
                    );
                  },
                ),
              if (!posUrl.startsWith('https://') &&
                  (!returned || db.invoiceFor(s) != null))
                OutlinedButton.icon(
                  icon: const Icon(Icons.description_outlined),
                  label: Text(
                    db.invoiceFor(s) == null
                        ? 'Facturar ticket'
                        : 'Ver factura demo',
                  ),
                  onPressed: () {
                    Navigator.pop(ctx);
                    openInvoice(context, db, s, update);
                  },
                ),
              if (db.refunds(s).isNotEmpty) ...[
                const Divider(),
                for (final event in db.refunds(s)) ...[
                  Text(
                    "Devolución · ${money(event['total'])}",
                    style: bold(15),
                  ),
                  if (s['method'] == 'Mixto')
                    Text(
                      paymentSummary(paymentsOf(event, fallback: s['method'])),
                    ),
                  if (event['replacement'] != null &&
                      db.history.any((t) => t['id'] == event['replacement']))
                    TextButton(
                      onPressed: () => showTicket(
                        ctx,
                        db,
                        db.history.firstWhere(
                          (t) => t['id'] == event['replacement'],
                        ),
                      ),
                      child: Text(
                        "Cambio #${event['replacement']} · ${settlement(event['difference'])} ${money(event['difference'].abs())}",
                      ),
                    ),
                  Text("${date(event['at'])} · ${event['box']}"),
                  for (final item in rows(event['lines']))
                    Text("${item['qty']} × ${item['name']}"),
                  const SizedBox(height: 8),
                ],
                Text(
                  "Saldo · ${money(s['total'] - db.credited(s))}",
                  style: bold(16),
                ),
              ],
              if (returned)
                const Text('Devuelto')
              else if (!db.open)
                const Text('Abre la caja para devolver esta venta')
              else
                TextButton(
                  onPressed: () => Navigator.pop(ctx, true),
                  child: const Text('Devolver o cambiar'),
                ),
            ],
          ),
        ),
      ),
    );
    if (!mounted || confirm != true) return;
    await startReturn(sale: s);
  }

  Future<void> location() async {
    if (db.pos != null) {
      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (_) => _PosLocation(db, update, widget.leave),
      );
      return;
    }
    await showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.all(16),
          children: [
            Text('Sucursal y caja', style: bold(22)),
            if (db.cart.isNotEmpty)
              const Text('Pausa o termina tu venta para cambiar de caja.'),
            for (var i = 0; i < 2; i++) ...[
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(db.state['shops'][i]['name'], style: bold(16)),
              ),
              for (var j = 0; j < 2; j++)
                ListTile(
                  enabled: db.cart.isEmpty,
                  selected: db.branch == i && db.box == j,
                  leading: const Icon(Icons.point_of_sale),
                  title: Text(
                    "Caja 0${j + 1} · ${db.state['shops'][i]['open'][j] ? 'Abierta' : 'Cerrada'}",
                  ),
                  trailing: db.branch == i && db.box == j
                      ? const Icon(Icons.check)
                      : null,
                  onTap: () {
                    db.chooseWallet(null);
                    db.state['branch'] = i;
                    db.state['box'] = j;
                    query.clear();
                    update();
                    Navigator.pop(ctx);
                  },
                ),
            ],
            if (db.canManage)
              OutlinedButton(
                onPressed: () {
                  db.shop['open'][db.box] = !db.open;
                  db.logAction(
                    db.open ? 'Apertura de caja' : 'Cierre de caja',
                    db.till,
                  );
                  update();
                  Navigator.pop(ctx);
                },
                child: Text("${db.open ? 'Cerrar' : 'Abrir'} ${db.till}"),
              ),
          ],
        ),
      ),
    );
  }

  void movements() {
    final list = rows(db.shop['changes']);
    Navigator.push(
      context,
      MaterialPageRoute<void>(
        builder: (_) => Scaffold(
          appBar: AppBar(title: const Text('Movimientos')),
          body: list.isEmpty
              ? const Center(child: Text('Aún no hay movimientos locales'))
              : ListView.builder(
                  itemCount: list.length,
                  itemBuilder: (_, i) {
                    final m = list[i];
                    return ListTile(
                      title: Text(m['name']),
                      subtitle: Text("${m['reason']} · ${date(m['at'])}"),
                      trailing: Text("${m['delta']} uds."),
                    );
                  },
                ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final compact =
        MediaQuery.sizeOf(context).width < 350 ||
        MediaQuery.textScalerOf(context).scale(14) > 17;
    void reader() => Navigator.of(context)
        .push(MaterialPageRoute<void>(builder: (_) => const DesktopReader()));
    const tabs = ['Resumen', 'Vender', 'Inventario', 'Historial', 'Más'];
    // Preserve the destination IDs and center Vender for both role layouts.
    final visible = db.canManage ? const [0, 2, 1, 3, 4] : const [3, 1, 4];
    final units = db.cart.values.fold<int>(0, (sum, n) => sum + n);
    const icons = [
      Icons.dashboard_outlined,
      Icons.shopping_cart_outlined,
      Icons.inventory_2_outlined,
      Icons.receipt_long_outlined,
      Icons.more_horiz,
    ];
    return Scaffold(
      // Sheets handle their own keyboard insets. Keep the camera and cart
      // behind them at full height while the cashier enters an amount.
      resizeToAvoidBottomInset: ModalRoute.isCurrentOf(context) == true,
      appBar: AppBar(
        bottom: db.pos == null
            ? null
            : PreferredSize(
                preferredSize: const Size.fromHeight(50),
                child: _SyncBar(
                  db.pos!,
                  onRefresh: () async {
                    await db.pos!.refresh();
                    if (mounted) setState(() {});
                  },
                  leave: widget.leave,
                ),
              ),
        titleSpacing: 12,
        title: InkWell(
          onTap: location,
          borderRadius: BorderRadius.circular(8),
          child: Row(
            children: [
              Flexible(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      db.shop['name'],
                      style: bold(15),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    Text(
                      "${db.till} · ${db.open ? 'Abierta' : 'Cerrada'}",
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12, color: context.muted),
                    ),
                  ],
                ),
              ),
              const Icon(Icons.expand_more, size: 17),
            ],
          ),
        ),
        actions: [
          if (db.pos == null && (tab == 0 || tab == 1))
            IconButton(
              tooltip: 'Registro en Cobrario Wallet',
              onPressed: () => showWalletSignup(context, db),
              icon: const Icon(Icons.qr_code_rounded),
            ),
          if (tab == 1 || tab == 0)
            if (compact)
              IconButton(
                tooltip: 'Lector PC',
                onPressed: reader,
                icon: const Icon(Icons.computer_outlined),
              )
            else
              TextButton.icon(
                onPressed: reader,
                icon: const Icon(Icons.computer_outlined, size: 19),
                label: const Text('Lector PC'),
              ),
          if (tab == 2)
            PopupMenuButton<String>(
              tooltip: 'Herramientas de inventario',
              icon: const Icon(Icons.inventory_outlined),
              onSelected: (action) async {
                focus.unfocus();
                await Navigator.push(
                  context,
                  MaterialPageRoute<void>(
                    builder: (_) => action == 'conteo'
                        ? StocktakePage(db, save: update)
                        : LabelsPage(db),
                  ),
                );
                if (mounted) setState(() {});
              },
              itemBuilder: (_) => const [
                PopupMenuItem(value: 'conteo', child: Text('Conteo físico')),
                PopupMenuItem(
                  value: 'etiquetas',
                  child: Text('Etiquetas de barras'),
                ),
              ],
            ),
          if (tab == 2)
            IconButton(
              tooltip: 'Movimientos',
              icon: const Icon(Icons.swap_horiz),
              onPressed: movements,
            ),
          if (db.canManage)
            IconButton(
              tooltip: 'Stock bajo',
              onPressed: () => go(2, low: true),
              icon: Badge(
                isLabelVisible: db.low.isNotEmpty,
                label: Text('${db.low.length}'),
                child: const Icon(Icons.notifications_none_outlined),
              ),
            ),
          const SizedBox(width: 8),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxWidth: switch (tab) {
                1 => 1500,
                0 || 4 => 1180,
                _ => 960,
              },
            ),
            child: switch (tab) {
              0 => Dashboard(
                db,
                onSell: () => go(1),
                onStock: () => go(2, low: true),
                edit: edit,
              ),
              1 => SaleDesk(
                db,
                key: db.pos == null ? null : ObjectKey(db.shop),
                save: update,
                selectBox: location,
                onReturn: (code) => startReturn(code: code),
              ),
              3 => history(),
              4 => BusinessMenu(db, save: update, onSell: () => go(1)),
              _ => catalog(),
            },
          ),
        ),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: visible.indexOf(tab),
        onDestinationSelected: (i) => go(visible[i]),
        destinations: [
          for (final i in visible)
            NavigationDestination(
              icon: i == 1
                  ? Badge.count(
                      isLabelVisible: tab != 1 && units > 0,
                      count: units,
                      backgroundColor: context.ink,
                      textColor: context.surface,
                      offset: const Offset(3, -3),
                      child: Container(
                        height: 32,
                        width: compact ? 48 : 60,
                        decoration: BoxDecoration(
                          color: tab == 1 ? null : context.accent,
                          borderRadius: BorderRadius.circular(18),
                        ),
                        child: Icon(
                          tab == 1 ? Icons.shopping_cart_rounded : icons[i],
                          size: 22,
                          color: tab == 1
                              ? context.accent
                              : context.scheme.onPrimary,
                        ),
                      ),
                    )
                  : Icon(icons[i]),
              tooltip: i == 1 && tab != 1 && units > 0
                  ? 'Volver al ticket · $units uds.'
                  : tabs[i],
              label: tabs[i],
            ),
        ],
      ),
    );
  }

  Widget search(String label) => TextField(
    controller: query,
    focusNode: focus,
    textInputAction: TextInputAction.search,
    onChanged: (_) => setState(() {}),
    decoration: InputDecoration(
      hintText: label,
      prefixIcon: Icon(Icons.search),
      suffixIcon: query.text.isEmpty
          ? null
          : IconButton(
              onPressed: () => setState(query.clear),
              icon: const Icon(Icons.clear),
            ),
    ),
  );
  Widget searchTools(String label, Widget actions) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 16, 16, 10),
    child: LayoutBuilder(
      builder: (context, box) {
        if (box.maxWidth >= 620 &&
            MediaQuery.textScalerOf(context).scale(16) <= 20) {
          return Row(
            children: [
              Expanded(child: search(label)),
              const SizedBox(width: 16),
              actions,
            ],
          );
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [search(label), const SizedBox(height: 8), actions],
        );
      },
    ),
  );

  Widget catalog() {
    final q = query.text.toLowerCase().trim();
    final products = (lowOnly ? db.low : db.products)
        .where(
          (p) => "${p['name']} ${p['code']} ${p['category']}"
              .toLowerCase()
              .contains(q),
        )
        .toList();
    return Column(
      children: [
        searchTools(
          'Nombre o código',
          Wrap(
            spacing: 12,
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              FilterChip(
                selected: lowOnly,
                onSelected: (v) => setState(() => lowOnly = v),
                label: const Text('Stock bajo'),
              ),
              TextButton.icon(
                onPressed: () => edit(),
                icon: const Icon(Icons.add),
                label: const Text('Producto'),
              ),
            ],
          ),
        ),
        Expanded(
          child: products.isEmpty
              ? const Center(child: Text('No hay coincidencias'))
              : ListView.separated(
                  key: ValueKey(tab),
                  keyboardDismissBehavior:
                      ScrollViewKeyboardDismissBehavior.onDrag,
                  itemCount: products.length,
                  separatorBuilder: (_, _) =>
                      const Divider(height: 1, indent: 72),
                  itemBuilder: (_, i) {
                    final p = products[i];
                    return ListTile(
                      tileColor: context.surface,
                      leading: thumbnail(p),
                      title: Text(p['name'], style: bold(15)),
                      subtitle: Text(
                        db.available(p) < p['stock']
                            ? "${p['code']} · ${db.available(p)} de ${p['stock']} disponibles"
                            : "${p['code']} · ${p['stock']} uds.",
                        style: TextStyle(
                          color: db.available(p) <= p['min']
                              ? context.warning
                              : context.muted,
                        ),
                      ),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => edit(p),
                    );
                  },
                ),
        ),
      ],
    );
  }

  Widget history() {
    final q = query.text.toLowerCase().trim();
    final list = db.history
        .where(
          (s) =>
              q.isEmpty ||
              (s['method'] == 'Mixto' &&
                  paymentsOf(s).keys.any((m) => m.toLowerCase().contains(q))) ||
              "#${s['id']} ${s['method']} ${rows(s['lines']).map((l) => l['name']).join(' ')}"
                  .toLowerCase()
                  .contains(q),
        )
        .toList();
    return Column(
      children: [
        searchTools(
          'Ticket, producto o método de pago',
          FilledButton.icon(
            onPressed: () => startReturn(),
            icon: const Icon(Icons.qr_code_scanner),
            label: const Text('Devolver o cambiar con QR'),
          ),
        ),
        Expanded(
          child: list.isEmpty
              ? const Center(child: Text('Sin ventas'))
              : ListView.builder(
                  itemCount: list.length,
                  itemBuilder: (_, i) {
                    final s = list[i];
                    final hasExchange = db
                        .refunds(s)
                        .any((e) => e['replacement'] != null);
                    return ListTile(
                      tileColor: context.surface,
                      leading: const Icon(Icons.receipt_long_outlined),
                      title: Text(
                        "#${s['id']} · ${hasExchange
                            ? (db.returned(s) ? 'Con cambio' : 'Cambio parcial')
                            : db.returned(s)
                            ? 'Devuelto'
                            : db.credited(s) > 0
                            ? 'Devolución parcial'
                            : s['exchangeOf'] != null
                            ? "Cambio #${s['exchangeOf']}"
                            : s['method']}",
                      ),
                      subtitle: Text(date(s['at'])),
                      trailing: Text(
                        money(s['total'] - db.credited(s)),
                        style: bold(16),
                      ),
                      onTap: () => receipt(s),
                    );
                  },
                ),
        ),
      ],
    );
  }
}

class Dashboard extends StatelessWidget {
  final Store db;
  final VoidCallback onSell, onStock;
  final void Function(RecordMap) edit;
  const Dashboard(
    this.db, {
    super.key,
    required this.onSell,
    required this.onStock,
    required this.edit,
  });
  @override
  Widget build(BuildContext context) {
    final now = today(),
        week = now.subtract(Duration(days: now.weekday - 1)),
        month = DateTime(now.year, now.month);
    final sales = db.history
        .where((s) => !db.returned(s))
        .map(db.netSale)
        .toList();
    List<RecordMap> from(DateTime date) =>
        sales.where((s) => s['at'] >= date.millisecondsSinceEpoch).toList();
    final current = from(now), gross = total(current);
    final recent = from(now.subtract(const Duration(days: 6)));
    final qty = <int, int>{};
    for (final s in recent) {
      for (final l in rows(s['lines'])) {
        qty[l['id']] = (qty[l['id']] ?? 0) + (l['qty'] as int);
      }
    }
    final leaders =
        qty.keys.where((id) => db.products.any((p) => p['id'] == id)).toList()
          ..sort((a, b) => qty[b]!.compareTo(qty[a]!));
    final dates = List.generate(7, (i) => now.subtract(Duration(days: 6 - i)));
    final values = dates
        .map(
          (date) => total(
            recent.where(
              (s) =>
                  today(DateTime.fromMillisecondsSinceEpoch(s['at'])) == date,
            ),
          ),
        )
        .toList();
    final high = values.reduce((a, b) => a > b ? a : b);
    Widget metric(String name, int cents) => Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(name, style: TextStyle(color: context.muted)),
          FittedBox(child: Text(money(cents), style: bold(21))),
        ],
      ),
    );
    Widget card(List<Widget> children) => Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Material(
        color: context.surface,
        borderRadius: BorderRadius.circular(16),
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: children,
          ),
        ),
      ),
    );
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Expanded(child: Text('Resumen', style: bold(25))),
            FilledButton.icon(
              onPressed: onSell,
              icon: Icon(
                db.cart.isEmpty ? Icons.add : Icons.shopping_cart_outlined,
              ),
              label: Text(db.cart.isEmpty ? 'Nueva venta' : 'Continuar'),
            ),
          ],
        ),
        const SizedBox(height: 16),
        PanelColumns(
          first: [
            card([
              Text('Ventas de hoy', style: TextStyle(color: context.muted)),
              Text(money(gross), style: bold(32)),
              Text(
                '${current.length} ventas · Ticket promedio ${money(current.isEmpty ? 0 : (gross / current.length).round())}',
                style: TextStyle(color: context.muted),
              ),
              const SizedBox(height: 16),
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  for (var i = 0; i < 7; i++)
                    Expanded(
                      child: Semantics(
                        label: money(values[i]),
                        child: Column(
                          children: [
                            Container(
                              height: high == 0 ? 1 : 1 + 80 * values[i] / high,
                              width: 22,
                              decoration: BoxDecoration(
                                color: i == 6
                                    ? context.accent
                                    : (context.isDark
                                          ? const Color(0xff496499)
                                          : const Color(0xffb5cbff)),
                                borderRadius: const BorderRadius.vertical(
                                  top: Radius.circular(5),
                                ),
                              ),
                            ),
                            const SizedBox(height: 6),
                            Text(
                              i == 6 ? 'Hoy' : '${dates[i].day}',
                              style: TextStyle(
                                color: context.muted,
                                fontSize: 12,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                ],
              ),
              const Divider(height: 32),
              Row(
                children: [
                  metric('Esta semana', total(from(week))),
                  const SizedBox(width: 14),
                  metric('Este mes', total(from(month))),
                ],
              ),
            ]),
          ],
          second: [
            card([
              Row(
                children: [
                  Expanded(
                    child: Text(
                      'Stock bajo (${db.low.length})',
                      style: bold(18),
                    ),
                  ),
                  TextButton(
                    onPressed: onStock,
                    child: const Text('Ver todos'),
                  ),
                ],
              ),
              if (db.low.isEmpty) const Text('Sin alertas de stock'),
              for (final p in db.low.take(3))
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: thumbnail(p),
                  title: Text(p['name']),
                  trailing: Text(
                    "${db.available(p)} ${db.available(p) == 1 ? 'ud.' : 'uds.'}",
                    style: bold(14, context.warning),
                  ),
                  onTap: () => edit(p),
                ),
            ]),
            card([
              Text('Productos más vendidos', style: bold(18)),
              Text('Últimos 7 días', style: TextStyle(color: context.muted)),
              if (leaders.isEmpty) const Text('Sin ventas en el periodo'),
              for (final id in leaders.take(5))
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: thumbnail(db.find(id)),
                  title: Text(db.find(id)['name']),
                  trailing: Text('${qty[id]} uds.'),
                ),
            ]),
          ],
        ),
        Center(
          child: Text(
            db.pos == null
                ? 'Cobrario · Datos de prueba en MXN'
                : 'Cobrario · ${db.shop['name']} · MXN',
            style: TextStyle(color: context.muted),
          ),
        ),
      ],
    );
  }
}
