import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart' show kReleaseMode;
import 'package:app_links/app_links.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'store.dart';
import 'essential.dart';
import 'biometrics.dart';
import 'team.dart';
import 'invoice.dart';
import 'providers.dart';
import 'business_views.dart';
import 'credit_views.dart';
import 'counter_cash.dart';
import 'counter_catalog.dart';
import 'counter_common.dart';
import 'counter_printer.dart';
import 'shared_screen.dart';
import 'business.dart';
import 'branch_report.dart';
import 'inventory_view.dart';
import 'lan_register.dart';
import 'lan_link.dart';
import 'till.dart';
import 'lan_view.dart';
import 'benefits_views.dart';
import 'theme.dart';
import 'point_sheet.dart';
import 'receipt_details.dart';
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
import 'push.dart';

part 'pos_views.dart';
part 'access_pages.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (kReleaseMode && !posUrl.startsWith('https://')) {
    runApp(
      const MaterialApp(
        home: Scaffold(
          body: Center(
            child: Text(
              'Configura POINT_POS_URL con HTTPS para usar Cobrario.',
            ),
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
  final Future<void> Function()? onRevoked;
  final VoidCallback? onExpired;
  final LanOpener open;
  const Home(
    this.store, {
    super.key,
    this.links,
    this.leave,
    this.onRevoked,
    this.onExpired,
    this.open = LanLink.connect,
  });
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
  StreamSubscription<String>? pushAlerts;
  Timer? walletTimer;
  Timer? _deferred;
  PosLive? _live;
  LanRegister? pc;
  Timer? pcTimer;
  Future<bool>? polling;
  bool sending = false;
  RecordMap? retrying;
  SharedScreenState? sessionGuard;
  int openRequests = 0, badCuts = 0;
  String? checkedCounter;
  bool checkingCounter = false;

  Future<void> counterAlerts({bool force = false}) async {
    final pos = db.pos;
    if (!db.hasCounter ||
        pos == null ||
        !db.can('prices') ||
        pos.counterLocked ||
        pos.locked ||
        checkingCounter ||
        db.shop['lanActive'] == true ||
        pc != null) {
      return;
    }
    final revision = "${db.state['cursor']}:${posDate(today())}";
    if (!force && checkedCounter == revision) return;
    checkingCounter = true;
    try {
      final requests = await pos.counterList();
      if (!mounted || pos.counterLocked) return;
      final report = db.isOwner ? await pos.cashList() : null;
      if (!mounted || pos.counterLocked) return;
      final differences = rows(report?['cuts'] ?? [])
          .where((entry) => entry['difference'] != 0)
          .length;
      final pending = rows(requests['requests'] ?? []).length;
      checkedCounter = revision;
      if (differences != badCuts || pending != openRequests) {
        if (differences > badCuts &&
            db.cart.isEmpty &&
            ModalRoute.isCurrentOf(context) == true &&
            pos.counterDraft == null &&
            pos.continuityDraft == null &&
            pos.creditDraft == null) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                'Cortes con diferencia hoy en ${db.shop['name']} · $differences',
              ),
              action: SnackBarAction(
                label: 'Ver cortes',
                onPressed: () {
                  if (mounted && !pos.counterLocked && !pos.locked) {
                    counterPage(6);
                  }
                },
              ),
            ),
          );
        }
        setState(() {
          badCuts = differences;
          openRequests = pending;
        });
      }
    } catch (_) {
      // A failed background read should never interrupt an in-progress sale.
    } finally {
      checkingCounter = false;
    }
  }

  Future<void> switchOperator() async {
    final leave = widget.leave;
    if (leave == null || !mounted) return;
    if (db.pos?.counterLocked != true) {
      if (!await confirmCounter(
        context,
        '¿Cambiar de operador?',
        'Se cerrará tu sesión. Los pendientes se conservan en tu cuenta y el siguiente operador deberá iniciar sesión.',
        'Cerrar y cambiar',
      )) {
        return;
      }
    }
    if (!mounted) return;
    Navigator.of(context).popUntil((r) => r.isFirst);
    await leave(true);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (db.pos != null) {
      sessionGuard = SharedScreen.of(context);
      sessionGuard?.attach(
        db.pos!,
        widget.leave == null ? null : switchOperator,
      );
    }
  }

  void _refreshLive() {
    _deferred?.cancel();
    final pos = db.pos!;
    if (!mounted || pos.locked || !pos.canRetry || pc != null) return;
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
        if (mounted) {
          setState(() {});
          unawaited(counterAlerts());
        }
      }),
    );
  }

  @override
  void initState() {
    super.initState();
    if (db.quickDesk ||
        !db.canReport ||
        db.pos?.recoveredCart == true ||
        db.pos?.terminalDraft != null ||
        db.pos != null && LanRegister.unresolved(db.pos!)) {
      tab = 1;
    }
    invitations = widget.links?.listen(invite);
    if (db.pos != null) {
      unawaited(counterAlerts());
      if (db.isOwner) {
        pushAlerts = MobilePush.foreground.listen((text) {
          if (mounted && !db.pos!.locked) message(text);
        });
      }
      db.pos!.addListener(sessionChanged);
      _live = db.pos!.api.listenForChanges(_refreshLive, () {
        if (!mounted) return;
        db.pos!.failure = 401;
        sessionChanged();
      });
      walletTimer = Timer.periodic(const Duration(seconds: 30), (_) {
        final pos = db.pos!;
        if (pos.hasReady && pos.canRetry) unawaited(pos.sync());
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
    if (!mounted ||
        db.pos?.counterLocked == true ||
        ModalRoute.isCurrentOf(context) != true) {
      return;
    }
    if (!db.can('sell') || sending || pc != null) return;
    final code = PairCode.parseAny(raw);
    if (code == null) {
      message(
        'QR no válido. Toca «Vincular con PC» y escanea el QR de tu caja.',
      );
      return;
    }
    final approved = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('¿Vincular con la caja?'),
        content: Text(
          code.isLan
              ? 'Vas a vender con la caja en ${code.address}. Continúa solo si escaneaste el QR en tu computadora.'
              : 'Cobrario usará la cámara para enviar códigos a ${code.address}. Continúa solo si escaneaste el QR en tu computadora.',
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
    await pair(code);
  }

  void sessionChanged() {
    if (mounted &&
        (db.pos!.creditDraft != null ||
            db.pos!.counterDraft != null ||
            db.pos!.continuityDraft != null) &&
        !db.pos!.locked) {
      setState(() {});
    }
    if (!mounted || db.pos!.stopped || !db.pos!.locked) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || db.pos!.stopped) return;
      if (db.pos!.api.expired && widget.onExpired != null) {
        widget.onExpired!();
        return;
      }
      widget.leave?.call(true);
      Navigator.of(context).popUntil((route) => route.isFirst);
    });
  }

  @override
  void dispose() {
    if (db.pos != null) sessionGuard?.detach(db.pos!);
    db.pos?.removeListener(sessionChanged);
    walletTimer?.cancel();
    _live?.stop();
    detachPC();
    _deferred?.cancel();
    invitations?.cancel();
    pushAlerts?.cancel();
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
    if (!db.canOpenInventory ||
        p == null && !db.can('prices') ||
        Till(db, pc).local) {
      return;
    }
    final changed = await showPointSheet<bool>(
      context,
      builder: (_) => ProductEditor(db, p),
    );
    if (mounted && changed == true) {
      query.clear();
      update();
    }
  }

  Future<void> startReturn({RecordMap? sale, String? code}) async {
    if (!db.can('sell') || sale != null && !db.canSeeSale(sale)) return;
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
    if (!db.canSeeSale(s)) return;
    final returned = db.returned(s);
    final warranties = rows(s['lines']).any((l) => l['warrantyDays'] != null);
    final providers = db.pos != null && db.shop['providers'] == true && db.can('sell');
    final invoice =
        !providers &&
        db.can('sell') &&
        !isCreditSale(s) &&
        !posUrl.startsWith('https://') &&
        (!returned || db.invoiceFor(s) != null);

    Widget action({
      required IconData icon,
      required Widget label,
      required VoidCallback onPressed,
    }) => ListTile(
      contentPadding: EdgeInsets.zero,
      minTileHeight: 48,
      leading: Icon(icon, size: 21, color: context.accent),
      title: label,
      trailing: const Icon(Icons.chevron_right, size: 20),
      onTap: onPressed,
    );

    final confirm = await showPointSheet<bool>(
      context,
      builder: (ctx) => PointSheet(
        title: "Ticket #${s['id']}",
        footer: FilledButton.icon(
          onPressed: () => showTicket(ctx, db, s),
          icon: const Icon(Icons.qr_code),
          label: const Text('Mostrar QR del ticket'),
        ),
        children: [
          ReceiptDetails(s, db: db),
          if (db.hasCounter) printerControl(db, sale: s),
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            spacing: 12,
            children: [
              Text('Forma de pago', style: context.note),
              Text(s['method'], style: bold(15)),
            ],
          ),
          if (s['method'] == 'Mixto')
            for (final entry in paymentsOf(s).entries)
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                spacing: 12,
                children: [
                  Text(entry.key, style: context.note),
                  Text(money(entry.value), style: context.note),
                ],
              ),
          if (s['wallet'] != null || s['walletLinked'] == true)
            Text(
              s['walletPending'] != null
                  ? 'Envío a Wallet pendiente'
                  : 'Ticket enviado a Wallet',
              style: s['walletPending'] != null
                  ? context.alertText
                  : context.note,
            ),
          if (s['rewardStep'] != null)
            Text(
              'Puntos del ticket · ${awardedPoints(s, db.credited(s))}',
              style: bold(14, context.accent),
            ),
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
          if (db.refunds(s).isNotEmpty) ...[
            const Divider(height: 24),
            for (final event in db.refunds(s)) ...[
              Text("Devolución · ${money(event['total'])}", style: bold(15)),
              if (isCreditSale(s)) Text(creditRefundSummary(event)),
              if (s['method'] == 'Mixto')
                Text(paymentSummary(paymentsOf(event, fallback: s['method']))),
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
              Text(
                "${date(event['at'])} · ${event['box']}",
                style: context.note,
              ),
              for (final item in rows(event['lines']))
                Text("${displayQty(item, item['qty'])} × ${item['name']}"),
              const SizedBox(height: 8),
            ],
            Text(
              "${isCreditSale(s) ? 'Venta neta' : 'Saldo'} · ${money(s['total'] - db.credited(s))}",
              style: bold(16),
            ),
          ],
          if (!returned || invoice || warranties) const Divider(height: 24),
          if (db.can('sell') && !returned)
            action(
              icon: Icons.replay_rounded,
              label: const Text('Repetir venta'),
              onPressed: () async {
                Navigator.pop(ctx);
                if (await repeatSale(context, db, s, save: update) && mounted) {
                  go(1);
                }
              },
            ),
          if (warranties)
            action(
              icon: Icons.verified_user_outlined,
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
          if (providers && (!isCreditSale(s) || db.can('credit')))
            action(
              icon: Icons.description_outlined,
              label: Text(returned ? 'Revisar documentos' : 'Facturar ticket'),
              onPressed: () {
                Navigator.pop(ctx);
                Navigator.push(context, MaterialPageRoute<void>(
                  builder: (_) => ProviderDesk(db, initialTicket: s['id']),
                ));
              },
            ),
          if (invoice)
            action(
              icon: Icons.description_outlined,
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
          if (db.can('sell') &&
              !returned &&
              (!isCreditSale(s) || db.can('credit')))
            if (!db.open)
              Text('Abre la caja para devolver esta venta', style: context.note)
            else
              action(
                icon: Icons.assignment_return_outlined,
                onPressed: () => Navigator.pop(ctx, true),
                label: Text(
                  isCreditSale(s) ? 'Devolver productos' : 'Devolver o cambiar',
                ),
              ),
        ],
      ),
    );
    if (!mounted || confirm != true) return;
    await startReturn(sale: s);
  }

  Future<void> location() => showPointSheet<void>(
    context,
    builder: (ctx) {
      if (db.pos != null) {
        return _PosLocation(Till(db, pc), update, widget.leave);
      }
      final shops = rows(db.state['shops']);
      return PointSheet(
        title: 'Sucursal y caja',
        footer: !db.can('tills')
            ? null
            : OutlinedButton.icon(
                onPressed: () {
                  db.shop['open'][db.box] = !db.open;
                  db.logAction(
                    db.open ? 'Apertura de caja' : 'Cierre de caja',
                    db.till,
                  );
                  update();
                  Navigator.pop(ctx);
                },
                icon: Icon(
                  db.open ? Icons.lock_outline : Icons.lock_open_outlined,
                ),
                label: Text(
                  "${db.open ? 'Cerrar' : 'Abrir'} ${db.till} · ${db.shop['name']}",
                  textAlign: TextAlign.center,
                ),
              ),
        children: [
          if (db.cart.isNotEmpty) ...[
            Text(
              'Pausa o termina tu venta para cambiar de caja.',
              style: ctx.alertText,
            ),
            const SizedBox(height: 16),
          ],
          for (final (i, shop) in shops.indexed) ...[
            if (i != 0) const Divider(height: 28),
            Text(shop['name'], style: bold(17)),
            const SizedBox(height: 8),
            for (final (j, open) in (shop['open'] as List).indexed)
              _TillOption(
                name: shop['tills']?[j] ?? 'Caja 0${j + 1}',
                open: open,
                selected: db.branch == i && db.box == j,
                enabled: db.cart.isEmpty,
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
        ],
      );
    },
  );

  Future<void> pair([PairCode? invitation]) async {
    if (!db.can('sell') ||
        sending ||
        pc != null ||
        ModalRoute.of(context)?.isCurrent != true) {
      return;
    }
    FocusScope.of(context).unfocus();
    final canChange = widget.leave != null && db.isOwner;
    final result = await Navigator.of(context).push<Object?>(
      MaterialPageRoute(
        builder: (_) => DesktopReader(
          invitation: invitation,
          db: db,
          canChangeBranch: canChange,
          open: widget.open,
        ),
      ),
    );
    if (!mounted || db.pos?.locked == true) {
      if (result is LanRegister) result.channel.close();
      return;
    }
    if (result == true && canChange) {
      await widget.leave!(false);
      return;
    }
    if (result is LanRegister) {
      pc = result;
      pcTimer = Timer.periodic(const Duration(seconds: 3), (_) {
        if (ModalRoute.of(context)?.isCurrent == true) unawaited(refreshPC());
      });
      go(1);
    } else {
      // The branch might have been locked before an interrupted first poll.
      setState(() {});
    }
  }

  void detachPC() {
    pcTimer?.cancel();
    pc?.channel.close();
    pc = null;
    polling = null;
  }

  Future<void> disconnectPC() async {
    final active = pc;
    if (active == null || sending) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('¿Desconectar la PC?'),
        content: Text(
          active.cart.isNotEmpty && active.pending == null
              ? 'Se quitarán los productos del ticket en curso. El turno seguirá abierto en la computadora.'
              : 'El turno seguirá abierto en la computadora. Puedes volver a vincularte con otro QR.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Desconectar'),
          ),
        ],
      ),
    );
    if (!mounted || confirmed != true || pc != active) return;
    setState(detachPC);
    await refresh();
  }

  Future<void> refresh() async {
    if (pc != null) return refreshPC();
    await db.pos!.refresh();
    if (mounted) setState(() {});
  }

  Future<void> refreshPC() async {
    final active = pc;
    if (active == null || sending || polling != null) return;
    try {
      final changed = await (polling = active.poll());
      if (mounted && pc == active && changed) setState(() {});
    } catch (_) {
      if (!mounted || active != pc) return;
      setState(detachPC);
      if (ModalRoute.of(context)?.isCurrent == true) {
        message('Se perdió la conexión. Escanea otro QR de la PC.');
      }
    } finally {
      if (pc == active) polling = null;
    }
  }

  Future<RecordMap?> checkout(Till till) async {
    // Finish an in-flight stock check before the cashier reviews the total.
    // The polling timer skips the sheet and the PC revalidates at commit.
    final active = till.pc;
    if (polling != null) {
      try {
        await polling;
      } catch (_) {
        // refreshPC owns the connection and handles the failure.
        return null;
      }
    }
    if (!mounted ||
        active != pc ||
        tab != 1 ||
        ModalRoute.of(context)?.isCurrent != true) {
      return null;
    }
    final reviewed = active == null ? null : posLines(till.lines);
    final payment = await showPointSheet<RecordMap>(
      context,
      builder: (_) => Payment(till),
    );
    if (!mounted || payment == null || active == null) return payment;
    return submitPC(active, payment['received'], reviewed);
  }

  Future<RecordMap?> submitPC(
    LanRegister active, [
    int? received,
    List<RecordMap>? reviewed,
  ]) async {
    if (sending || pc != active) return null;
    // The journal is written before transmission. A pending write in this
    // frame is not a lost confirmation and must not replace the sale screen.
    setState(() {
      sending = true;
      retrying = active.pending;
    });
    try {
      await polling;
      if (!mounted || pc != active) return null;
      if (reviewed != null &&
          (!active.available ||
              reviewed.length != active.cart.length ||
              reviewed.any(
                (l) =>
                    active.cart[l['id']] != l['qty'] ||
                    LanRegister.unitPrice(
                          active.products[l['id']]!,
                          l['qty'],
                        ) !=
                        l['price'],
              ))) {
        throw StateError(
          'Cambió el precio o el stock. Revisa el ticket antes de cobrar.',
        );
      }
      final receipt = received == null
          ? await active.retry()
          : await active.pay(received);
      if (!mounted || pc != active) return null;
      HapticFeedback.mediumImpact();
      if (received == null && ModalRoute.of(context)?.isCurrent == true) {
        await showPCReceipt(context, receipt);
      }
      return receipt;
    } on StateError catch (e) {
      if (mounted &&
          pc == active &&
          ModalRoute.of(context)?.isCurrent == true) {
        message(e.message);
      }
    } catch (_) {
      if (mounted && pc == active) {
        setState(detachPC);
        if (ModalRoute.of(context)?.isCurrent == true) {
          message(
            active.pending == null
                ? 'Revisa las ventas confirmadas en la PC antes de continuar.'
                : 'Falta confirmar la venta. No vuelvas a cobrar.',
          );
        }
      }
    } finally {
      if (mounted) {
        setState(() {
          sending = false;
          retrying = null;
        });
      }
    }
    return null;
  }

  Future<void> reconcile(RecordMap request) async {
    final active = pc;
    final reviewed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('¿Ya revisaste el cobro anterior?'),
        scrollable: true,
        content: Text(
          "Compara los tickets del turno con el efectivo recibido de ${money(request['received'])}. Confirma solo después de resolverlo. Esta acción quita el aviso sin enviar ni registrar la venta.",
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Volver'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Ya concilié el cobro'),
          ),
        ],
      ),
    );
    if (reviewed != true || !mounted || active != pc) return;
    try {
      if (active != null) {
        await active.reconciled();
      } else {
        await LanRegister.reconcileClosed(db, request['requestId']);
      }
      if (mounted) setState(() {});
    } on StateError catch (e) {
      if (mounted) message(e.message);
    }
  }

  void movements() {
    final list = rows(db.shop['changes'])
        .where((item) => db.pos != null || db.canSeeSale(item))
        .toList();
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
                      trailing: Text(displayQty(m, m['delta'], pieces: true)),
                    );
                  },
                ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (db.pos?.continuityDraft != null) {
      return ContinuityRecovery(
        db,
        done: () => setState(() {}),
        leave: widget.leave,
      );
    }
    if (db.pos?.counterDraft != null) {
      return CounterRecovery(
        db,
        done: () => setState(() {}),
        leave: widget.leave,
      );
    }
    if (db.pos?.creditDraft != null) {
      return CreditRecovery(
        db.pos!,
        done: () => setState(() {}),
        leave: widget.leave,
      );
    }
    final till = Till(db, pc);
    final pending = sending ? retrying : till.pending;
    final linkLabel = pc == null ? 'Vincular con PC' : 'Desconectar PC';
    final linkAction = pc == null ? () => pair() : disconnectPC;
    final linkIcon = pc == null ? Icons.computer_outlined : Icons.link_off;
    final low = db.canOpenInventory ? till.low : const <RecordMap>[];
    final compact =
        MediaQuery.sizeOf(context).width < 350 ||
        MediaQuery.textScalerOf(context).scale(14) > 17;
    final quick = db.quickDesk && !till.local;
    const tabs = [
      'Resumen',
      'Vender',
      'Inventario',
      'Historial',
      'Más',
      'Fiado',
      'Caja',
    ];
    final visible = quick
        ? [1, if (db.can('credit')) 5, 6, 4]
        : [
            if (db.canReport) 0,
            if (db.canOpenInventory) 2,
            if (!db.canReport) 3,
            if (db.can('sell')) 1,
            if (db.canReport) 3,
            4,
          ];
    if (!visible.contains(tab) && !quick) tab = 3;
    final units = till.count;
    const icons = [
      Icons.dashboard_outlined,
      Icons.shopping_cart_outlined,
      Icons.inventory_2_outlined,
      Icons.receipt_long_outlined,
      Icons.more_horiz,
      Icons.menu_book_outlined,
      Icons.point_of_sale_outlined,
    ];
    return AbsorbPointer(
      absorbing: sending,
      child: Scaffold(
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
                    till: till,
                    sending: sending,
                    onRefresh: refresh,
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
                        till.waiting
                            ? 'Caja en la PC'
                            : "${till.name} · ${till.open ? 'Abierta' : 'Cerrada'}",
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
            if (db.can('sell') && (tab == 0 || tab == 1 && !till.waiting))
              if (compact)
                IconButton(
                  tooltip: linkLabel,
                  onPressed: linkAction,
                  icon: Icon(linkIcon),
                )
              else
                TextButton.icon(
                  onPressed: linkAction,
                  icon: Icon(linkIcon, size: 19),
                  label: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 116),
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: Text(linkLabel),
                    ),
                  ),
                ),
            if (tab == 2 && !till.local && db.can('inventory'))
              PopupMenuButton<String>(
                tooltip: 'Herramientas de inventario',
                icon: const Icon(Icons.inventory_outlined),
                onSelected: (action) async {
                  focus.unfocus();
                  await Navigator.push(
                    context,
                    MaterialPageRoute<void>(
                      builder: (_) => action == 'altas'
                          ? CounterCatalog(db)
                          : action == 'conteo'
                          ? StocktakePage(db, save: update)
                          : LabelsPage(db),
                    ),
                  );
                  if (mounted) setState(() {});
                },
                itemBuilder: (_) => [
                  if (db.hasCounter && db.canImport)
                    const PopupMenuItem(
                      value: 'altas',
                      child: Text('Importar CSV y solicitudes'),
                    ),
                  const PopupMenuItem(
                    value: 'conteo',
                    child: Text('Conteo físico'),
                  ),
                  const PopupMenuItem(
                    value: 'etiquetas',
                    child: Text('Etiquetas de barras'),
                  ),
                ],
              ),
            if (tab == 2 && !till.local && db.can('inventory'))
              IconButton(
                tooltip: 'Movimientos',
                icon: const Icon(Icons.swap_horiz),
                onPressed: movements,
              ),
            if (db.canOpenInventory)
              IconButton(
                tooltip: 'Stock bajo',
                onPressed: () => go(2, low: true),
                icon: Badge(
                  isLabelVisible: low.isNotEmpty,
                  label: Text('${low.length}'),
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
                  till,
                  onSell: () => go(1),
                  onStock: () => go(2, low: true),
                  edit: edit,
                ),
                1 when pending != null => PendingCharge(
                  pending,
                  pc: pc,
                  closed: db.shop['lanActive'] != true,
                  link: pair,
                  retry: () => submitPC(pc!),
                  reconcile: () => reconcile(pending),
                ),
                1 => SaleDesk(
                  till,
                  key: db.pos == null ? null : ObjectKey(pc ?? db.shop),
                  checkout: checkout,
                  link: pair,
                  save: update,
                  selectBox: location,
                  onReturn: (code) => startReturn(code: code),
                ),
                3 => history(till),
                4 => BusinessMenu(
                  db,
                  save: update,
                  onRevoked: widget.onRevoked,
                  onSell: () => go(1),
                  counter: !db.hasCounter || till.local
                      ? null
                      : Column(
                          children: [
                            if (db.can('sell'))
                              SwitchListTile(
                                contentPadding: EdgeInsets.zero,
                                title: const Text('Vista rápida'),
                                subtitle: const Text(
                                  'Conserva el ticket y reduce las pestañas al vender.',
                                ),
                                value: quick,
                                onChanged: (v) async {
                                  await db.setQuickDesk(v);
                                  if (mounted) setState(() {});
                                },
                              ),
                            if (quick)
                              Wrap(
                                spacing: 8,
                                children: [
                                  if (db.canReport)
                                    TextButton(
                                      onPressed: () => go(0),
                                      child: const Text('Resumen'),
                                    ),
                                  if (db.canOpenInventory)
                                    TextButton(
                                      onPressed: () => go(2),
                                      child: const Text('Inventario'),
                                    ),
                                  TextButton(
                                    onPressed: () => go(3),
                                    child: const Text('Historial'),
                                  ),
                                ],
                              ),
                            ListTile(
                              contentPadding: EdgeInsets.zero,
                              leading: const Icon(Icons.point_of_sale_outlined),
                              title: const Text('Caja y cortes'),
                              subtitle: badCuts > 0
                                  ? Text(
                                      'Cortes con diferencia hoy · $badCuts',
                                      style: context.alertText,
                                    )
                                  : const Text(
                                      'Movimientos, turnos e impresora',
                                    ),
                              onTap: () => counterPage(6),
                            ),
                            if (db.pos != null && db.shop['providers'] == true && db.can('sell'))
                              for (final services in [true, false])
                                ListTile(
                                  contentPadding: EdgeInsets.zero,
                                  leading: Icon(services ? Icons.phone_android : Icons.description_outlined),
                                  title: Text(services ? 'Recargas y servicios' : 'Facturación'),
                                  subtitle: const Text('Entorno de prueba'),
                                  onTap: () => Navigator.push(context, MaterialPageRoute<void>(
                                    builder: (_) => ProviderDesk(db, services: services),
                                  )),
                                ),
                            if (db.can('sell') || db.can('prices'))
                              ListTile(
                                contentPadding: EdgeInsets.zero,
                                leading: const Icon(Icons.playlist_add),
                                title: Text(
                                  db.canImport
                                      ? 'Importar CSV y solicitudes'
                                      : 'Solicitudes de productos',
                                ),
                                subtitle: openRequests == 0
                                    ? null
                                    : Text(
                                        'Altas pendientes · $openRequests',
                                        style: context.alertText,
                                      ),
                                onTap: () => counterPage(7),
                              ),
                            if (widget.leave != null)
                              ListTile(
                                contentPadding: EdgeInsets.zero,
                                leading: const Icon(
                                  Icons.switch_account_outlined,
                                ),
                                title: const Text('Cambiar de operador'),
                                onTap: switchOperator,
                              ),
                          ],
                        ),
                  localSettings: till.local ? location : null,
                ),
                _ => InventoryView(
                  till,
                  key: ValueKey((db.branch, lowOnly, till.local)),
                  low: lowOnly,
                  edit: edit,
                ),
              },
            ),
          ),
        ),
        bottomNavigationBar: NavigationBar(
          selectedIndex: visible.indexOf(visible.contains(tab) ? tab : 4),
          onDestinationSelected: (i) =>
              visible[i] >= 5 ? counterPage(visible[i]) : go(visible[i]),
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
                    : i == 4 && badCuts + openRequests > 0
                    ? Badge.count(
                        count: badCuts + openRequests,
                        child: Icon(icons[i]),
                      )
                    : Icon(icons[i]),
                tooltip: i == 1 && tab != 1 && units > 0
                    ? 'Volver al ticket · ${till.countLabel}'
                    : tabs[i],
                label: tabs[i],
              ),
          ],
        ),
      ),
    );
  }

  Future<void> counterPage(int id) async {
    focus.unfocus();
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) => switch (id) {
          5 => CreditBook(db),
          7 => CounterCatalog(db),
          _ => CashDesk(db, choose: location, allBoxes: badCuts > 0),
        },
      ),
    );
    if (mounted) {
      setState(() {});
      unawaited(counterAlerts(force: true));
    }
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

  Widget history(Till till) {
    final q = query.text.toLowerCase().trim();
    final records = pc == null
        ? db.history
        : [
            for (final entry in pc!.history)
              <String, dynamic>{
                ...entry,
                'method': 'Efectivo',
                'id': entry['seq'] ?? entry['ref'],
              },
          ];
    final list = records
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
        if (!db.can('branchSales') && !till.local)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: Text('Mis ventas', style: bold(20)),
          ),
        if (!till.local && db.truncated(['sales']))
          Text(
            'Este dispositivo solo muestra los tickets recientes.',
            style: context.note,
          ),
        searchTools(
          'Ticket, producto o método de pago',
          till.local
              ? Text(
                  till.waiting
                      ? 'Ventas de la última sincronización'
                      : 'Últimas 25 ventas de este celular en el turno',
                  style: context.note,
                )
              : !db.can('sell')
              ? const SizedBox.shrink()
              : FilledButton.icon(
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
                    if (pc != null) {
                      return ListTile(
                        tileColor: context.surface,
                        leading: const Icon(Icons.receipt_long_outlined),
                        title: Text(
                          "#${s['id']} · Efectivo",
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        subtitle: Text(date(s['at'])),
                        trailing: Text(money(s['total']), style: bold(16)),
                        onTap: () => showPCReceipt(context, s),
                      );
                    }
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
                      subtitle: Text(
                        isCreditSale(s)
                            ? "${date(s['at'])} · Fiado por cobrar ${money(outstanding(s))}"
                            : date(s['at']),
                      ),
                      trailing: Text(
                        money(s['total'] - db.credited(s)),
                        style: bold(16),
                      ),
                      onTap: till.local ? null : () => receipt(s),
                    );
                  },
                ),
        ),
      ],
    );
  }
}

class Dashboard extends StatelessWidget {
  final Till till;
  Store get db => till.db;
  final VoidCallback onSell, onStock;
  final void Function(RecordMap) edit;
  const Dashboard(
    this.till, {
    super.key,
    required this.onSell,
    required this.onStock,
    required this.edit,
  });
  @override
  Widget build(BuildContext context) => till.local
      ? report(context, null, null)
      : BranchReport<SalesDashboard>(
          db,
          'dashboard',
          db.salesDashboard,
          (data, notice) => report(context, data, notice),
        );

  Widget report(BuildContext context, SalesDashboard? data, String? notice) {
    final now = data?.date ?? today(),
        week = now.subtract(Duration(days: now.weekday - 1)),
        month = DateTime(now.year, now.month);
    final sales =
        till.pc?.history ??
        db.history.where((s) => !db.returned(s)).map(db.netSale).toList();
    List<RecordMap> from(DateTime date) =>
        sales.where((s) => s['at'] >= date.millisecondsSinceEpoch).toList();
    final current = from(now),
        gross = data?.total ?? total(current),
        count = data?.count ?? current.length;
    final recent = from(now.subtract(const Duration(days: 6)));
    final qty = <int, int>{};
    for (final s in recent) {
      for (final l in rows(s['lines'])) {
        qty[l['id']] = (qty[l['id']] ?? 0) + (l['qty'] as int);
      }
    }
    final catalog = {for (final p in till.products) p['id']: p};
    final leaders = data == null
        ? (qty.keys.where(catalog.containsKey).toList()..sort(
            (a, b) => compareQty(catalog[b]!, qty[b]!, catalog[a]!, qty[a]!),
          ))
        : [for (final leader in data.leaders) leader['id'] as int];
    if (data != null) {
      for (final leader in data.leaders) {
        catalog[leader['id']] ??= {...leader, 'image': ''};
        qty[leader['id']] = leader['qty'];
      }
    }
    final dates = List.generate(
      7,
      (i) => DateTime(now.year, now.month, now.day - 6 + i),
    );
    final values =
        data?.daily ??
        dates
            .map(
              (date) => total(
                recent.where(
                  (s) =>
                      today(DateTime.fromMillisecondsSinceEpoch(s['at'])) ==
                      date,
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
            if (db.can('sell'))
              FilledButton.icon(
                onPressed: onSell,
                icon: Icon(
                  till.cart.isEmpty ? Icons.add : Icons.shopping_cart_outlined,
                ),
                label: Text(till.cart.isEmpty ? 'Nueva venta' : 'Continuar'),
              ),
          ],
        ),
        const SizedBox(height: 16),
        if (notice != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Text(notice, style: bold(14, context.warning)),
          ),
        PanelColumns(
          first: [
            if (db.isOwner && db.hasRetail && !till.local) SupplyActions(db),
            card([
              if (till.local)
                Text(
                  till.waiting
                      ? 'Última sincronización'
                      : 'Últimas 25 ventas de este celular en el turno',
                  style: context.note,
                ),
              Text('Ventas de hoy', style: TextStyle(color: context.muted)),
              Text(money(gross), style: bold(32)),
              Text(
                '$count ventas · Ticket promedio ${money(count == 0 ? 0 : (gross / count).round())}',
                style: TextStyle(color: context.muted),
              ),
              if (data?.payments.any(
                    (p) => p['method'] == 'Fiado' && p['value'] > 0,
                  ) ==
                  true) ...[
                const Divider(height: 24),
                Text('Ventas de hoy por forma de pago', style: bold(15)),
                for (final p in data!.payments)
                  if (p['value'] > 0)
                    Text("${p['method']} · ${money(p['value'])}"),
                Text(
                  'Fiado incluye saldos pendientes y condonados. Consulta la conciliación para contar el efectivo del día.',
                  style: context.small,
                ),
              ],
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
                  metric('Esta semana', data?.week ?? total(from(week))),
                  const SizedBox(width: 14),
                  metric('Este mes', data?.month ?? total(from(month))),
                ],
              ),
            ]),
          ],
          second: [
            if (db.canOpenInventory)
              card([
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Stock bajo (${till.low.length})',
                        style: bold(18),
                      ),
                    ),
                    TextButton(
                      onPressed: onStock,
                      child: const Text('Ver todos'),
                    ),
                  ],
                ),
                if (till.low.isEmpty) const Text('Sin alertas de stock'),
                for (final p in till.low.take(3))
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: thumbnail(p),
                    title: Text(p['name']),
                    trailing: Text(
                      displayQty(p, till.available(p), pieces: true),
                      style: bold(14, context.warning),
                    ),
                    onTap: till.local ? null : () => edit(p),
                  ),
              ]),
            card([
              Text('Productos más vendidos', style: bold(18)),
              Text('Últimos 7 días', style: TextStyle(color: context.muted)),
              if (leaders.isEmpty) const Text('Sin ventas en el periodo'),
              for (final id in leaders.take(5))
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: thumbnail(catalog[id]!),
                  title: Text(catalog[id]!['name']),
                  trailing: Text(
                    displayQty(catalog[id]!, qty[id]!, pieces: true),
                  ),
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
