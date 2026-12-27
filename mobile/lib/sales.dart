import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'scan_view.dart';
import 'quotes.dart';
import 'quotes_views.dart';
import 'paused_sales.dart';
import 'sheets.dart';
import 'store.dart';
import 'theme.dart';
import 'remove_items.dart';
import 'ticket.dart';
import 'wallet.dart';
import 'team.dart';

const _strong = TextStyle(fontSize: 16, fontWeight: FontWeight.w600);

class SaleDesk extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  final VoidCallback selectBox;
  final ValueChanged<String> onReturn;
  const SaleDesk(
    this.db, {
    super.key,
    required this.save,
    required this.selectBox,
    required this.onReturn,
  });
  @override
  State<SaleDesk> createState() => _SaleDeskState();
}

class _SaleDeskState extends State<SaleDesk> {
  Store get db => widget.db;
  bool camera = true;
  bool get splitView => MediaQuery.sizeOf(context).shortestSide >= 600;
  bool busy = false;
  String? missing;
  RecordMap? paid;
  String? info;
  bool favoritesOnly = false;
  bool problem = false;

  Future<void> cotizar() async {
    if (busy || db.cart.isEmpty) return;
    focus.unfocus();
    setState(() => busy = true);
    try {
      final doc = await createQuote(context, db, widget.save);
      if (mounted && doc != null) {
        tell(db.cart.isEmpty ? "Cotización C${doc['id']} guardada" : null);
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  final search = TextEditingController();
  final focus = FocusNode();
  final scroll = ScrollController();
  int get units => db.cart.values.fold(0, (a, b) => a + b);
  @override
  void dispose() {
    search.dispose();
    focus.dispose();
    scroll.dispose();
    super.dispose();
  }

  void tell(String? text, {bool error = false, String? code}) {
    setState(() {
      paid = null;
      info = text;
      problem = error;
      missing = code;
    });
  }

  Future<void> linkWallet(String code) async {
    db.chooseWallet(null);
    final branch = db.branch, box = db.box, revision = db.walletUpdates.value;
    setState(() => busy = true);
    tell('Buscando Cobrario Wallet…');
    try {
      final link = await db.resolveWallet(code);
      if (!mounted ||
          branch != db.branch ||
          box != db.box ||
          revision != db.walletUpdates.value ||
          ModalRoute.isCurrentOf(context) != true) {
        return;
      }
      if (link == null) {
        tell('Wallet no encontrada. Revisa el QR.', error: true);
        return;
      }
      db.chooseWallet(link);
      HapticFeedback.mediumImpact();
      tell(null);
    } catch (_) {
      if (mounted) tell('Wallet sin conexión. Vuelve a escanear.', error: true);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  void scan(String raw) {
    if (busy || ModalRoute.isCurrentOf(context) != true) return;
    final code = raw.trim();
    if (code.isEmpty) return;
    if (!camera) {
      search.clear();
      focus.requestFocus();
    }
    if (isWalletCode(code)) {
      linkWallet(code);
      return;
    }
    if (isReceipt(code)) {
      widget.onReturn(code);
      return;
    }
    final p = db.lookup(code);
    if (p == null) {
      tell(
        'Sin registrar · $code',
        error: true,
        code: db.canManage ? code : null,
      );
      return;
    }
    add(p);
  }

  void add(RecordMap p) {
    if (!db.add(p)) {
      tell(
        db.available(p) < p['stock']
            ? "Sin más unidades vigentes · ${p['name']}"
            : "Stock insuficiente · ${p['name']}",
        error: true,
      );
      return;
    }
    HapticFeedback.selectionClick();
    final id = p['id'];
    // Move the most recently scanned item to the top for one-handed correction.
    final n = db.cart.remove(id)!;
    db.cart[id] = n;
    tell(camera || splitView ? null : "$n × ${p['name']}");
    if (scroll.hasClients) scroll.jumpTo(0);
  }

  void minus(int id) {
    final qty = db.cart[id]!;
    if (qty > 1) {
      db.cart[id] = qty - 1;
    } else {
      db.cart.remove(id);
    }
    if (db.cart.isEmpty) db.chooseWallet(null);
    tell(null);
  }

  Future<void> removeMany({VoidCallback? onChange}) async {
    if (busy || db.cart.isEmpty) return;
    focus.unfocus();
    final changes = await pickItems(context, db.lines.reversed.toList());
    if (!mounted || changes == null) return;
    for (final entry in changes.entries) {
      final left = db.cart[entry.key]! - entry.value;
      if (left <= 0) {
        db.cart.remove(entry.key);
      } else {
        db.cart[entry.key] = left;
      }
    }
    if (db.cart.isEmpty) db.chooseWallet(null);
    tell(null);
    onChange?.call();
  }

  Future<void> register() async {
    final code = missing;
    if (code == null || busy || !db.canManage) return;
    busy = true;
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => ProductEditor(db, null, code: code),
    );
    if (!mounted) return;
    busy = false;
    if (saved == true) {
      widget.save();
      add(db.products.first);
    }
  }

  Future<void> pauseOrResume() async {
    if (busy) return;
    focus.unfocus();
    if (db.cart.isNotEmpty) {
      final id = db.pauseSale();
      search.clear();
      widget.save();
      HapticFeedback.selectionClick();
      tell('Venta P$id en pausa');
    } else if (db.wallet != null) {
      tell('Quita la Wallet actual para retomar otra venta.', error: true);
    } else {
      setState(() => busy = true);
      final id = await showModalBottomSheet<int>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (_) => PausedSales(db, widget.save),
      );
      if (!mounted) return;
      busy = false;
      if (id != null) search.clear();
      tell(null);
    }
  }

  Future<void> pay() async {
    if (!db.open) {
      widget.selectBox();
      return;
    }
    if (busy || db.cart.isEmpty) return;
    focus.unfocus();
    setState(() => busy = true);
    final ticket = await showModalBottomSheet<RecordMap>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => Payment(db),
    );
    if (!mounted) return;
    setState(() => busy = false);
    if (ticket == null) return;
    widget.save();
    search.clear();
    HapticFeedback.mediumImpact();
    if (ticket['layaway'] != null) {
      final order = ticket['layaway'];
      tell(
        "Apartado A${order['id']} · Saldo ${money(order['total'] - order['paid'])}",
      );
      return;
    }
    final change = ticket['received'] - ticket['total'];
    final summary =
        "Venta #${ticket['id']}${ticket['wallet'] != null ? ' · Wallet' : ''}";
    tell(
      change > 0
          ? 'Cambio ${money(change)}\n$summary'
          : "$summary · ${money(ticket['total'])}",
    );
    paid = ticket;
  }

  Future<void> review() async {
    focus.unfocus();
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, refresh) => SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: MediaQuery.sizeOf(ctx).height * .72,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Padding(
                  padding: const EdgeInsets.all(16),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          '$units uds. · ${money(total(db.lines))}',
                          style: _strong,
                        ),
                      ),
                      TextButton(
                        onPressed: () {
                          Navigator.pop(ctx);
                          cotizar();
                        },
                        child: const Text('Cotizar'),
                      ),
                      TextButton(
                        onPressed: () => removeMany(
                          onChange: () {
                            if (db.cart.isEmpty) {
                              Navigator.pop(ctx);
                            } else {
                              refresh(() {});
                            }
                          },
                        ),
                        child: const Text('Quitar'),
                      ),
                    ],
                  ),
                ),
                Flexible(
                  child: lines(
                    onChange: () {
                      if (db.cart.isEmpty) {
                        Navigator.pop(ctx);
                      } else {
                        refresh(() {});
                      }
                    },
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.all(16),
                  child: SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      onPressed: () => Navigator.pop(ctx),
                      child: const Text('Listo'),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget lines({VoidCallback? onChange}) {
    final list = db.lines.reversed.toList();
    return ListView.separated(
      controller: onChange == null ? scroll : null,
      shrinkWrap: onChange != null,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      itemCount: list.length,
      separatorBuilder: (_, _) =>
          Divider(height: 1, color: context.scheme.outlineVariant),
      itemBuilder: (context, index) {
        final item = list[index];
        final id = item['id'], p = db.find(id);
        return Dismissible(
          key: ValueKey(id),
          direction: DismissDirection.endToStart,
          background: const ColoredBox(
            color: Color(0xffb13327),
            child: Align(
              alignment: Alignment.centerRight,
              child: Padding(
                padding: EdgeInsets.all(16),
                child: Icon(Icons.delete_outline, color: Colors.white),
              ),
            ),
          ),
          onDismissed: (_) {
            db.cart.remove(id);
            if (db.cart.isEmpty) db.chooseWallet(null);
            tell(null);
            onChange?.call();
          },
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 9),
            child: Row(
              children: [
                _thumb(p),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        p['name'],
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: _strong.copyWith(fontSize: 14),
                      ),
                      Wrap(
                        crossAxisAlignment: WrapCrossAlignment.center,
                        spacing: 6,
                        children: [
                          Text(
                            money(item['total']),
                            style: _strong.copyWith(
                              fontSize: 15,
                              color: context.accent,
                            ),
                          ),
                          if (item['promotion'] != null)
                            Text(
                              "−${item['percent']}%",
                              semanticsLabel: item['promotion'],
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: context.success,
                              ),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
                Container(
                  decoration: BoxDecoration(
                    color: context.scheme.surfaceContainerHigh,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Row(
                    children: [
                      IconButton(
                        tooltip: 'Quitar unidad',
                        icon: Icon(
                          item['qty'] == 1
                              ? Icons.delete_outline
                              : Icons.remove,
                          size: 19,
                        ),
                        onPressed: () {
                          minus(id);
                          onChange?.call();
                        },
                      ),
                      Text("${item['qty']}", style: _strong),
                      IconButton(
                        tooltip: 'Agregar unidad',
                        icon: const Icon(Icons.add, size: 20),
                        onPressed: item['qty'] >= db.available(p)
                            ? null
                            : () {
                                add(p);
                                onChange?.call();
                              },
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _thumb(RecordMap product, {double size = 42}) => SizedBox.square(
    dimension: size,
    child: product['image'] == ''
        ? const Icon(Icons.inventory_2_outlined)
        : Image.asset(
            "assets/products/${product['image']}",
            errorBuilder: (_, _, _) => const Icon(Icons.inventory_2_outlined),
          ),
  );
  Widget notice() => Semantics(
    liveRegion: true,
    child: Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
      constraints: const BoxConstraints(minHeight: 44),
      margin: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      decoration: BoxDecoration(
        color: problem
            ? context.warning.withValues(alpha: .13)
            : context.success.withValues(alpha: .13),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        children: [
          Icon(
            problem ? Icons.info_outline : Icons.check_circle_outline,
            color: problem ? context.warning : context.success,
            size: 20,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              info!,
              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
          ),
          if (missing != null)
            TextButton(onPressed: register, child: const Text('Crear')),
          if (paid != null &&
              (MediaQuery.sizeOf(context).width < 350 ||
                  MediaQuery.textScalerOf(context).scale(16) > 18))
            IconButton(
              tooltip: 'Mostrar QR del ticket',
              icon: const Icon(Icons.qr_code, size: 22),
              onPressed: () => showTicket(context, db, paid!),
            )
          else if (paid != null)
            TextButton.icon(
              onPressed: () => showTicket(context, db, paid!),
              icon: const Icon(Icons.qr_code, size: 20),
              label: const Text('Ticket'),
            ),
          IconButton(
            tooltip: 'Ocultar',
            onPressed: () => tell(null),
            icon: const Icon(Icons.close, size: 18),
          ),
        ],
      ),
    ),
  );
  Widget favoriteButton(RecordMap p) {
    final marked = db.favorites.contains(p['id']);
    return IconButton(
      tooltip: marked ? 'Quitar de favoritos' : 'Marcar favorito',
      onPressed: () {
        setState(() => db.toggleFavorite(p));
        widget.save();
      },
      icon: marked
          ? Icon(Icons.star_rounded, color: context.accent)
          : Icon(Icons.star_border_rounded, color: context.muted),
    );
  }

  Widget productGrid(List<RecordMap> products) {
    final scale = MediaQuery.textScalerOf(context).scale(15) / 15;
    return GridView.builder(
      padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(
        maxCrossAxisExtent: 202 * scale.clamp(1, 1.5),
        mainAxisExtent: 88 + 92 * scale,
        mainAxisSpacing: 10,
        crossAxisSpacing: 10,
      ),
      itemCount: products.length,
      itemBuilder: (_, index) {
        final p = products[index], n = db.cart[p['id']] ?? 0;
        final next = db.quote(p, n + 1), stock = db.available(p);
        return Material(
          color: context.surface,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
            side: BorderSide(
              color: n > 0
                  ? const Color(0xff98b8fa)
                  : context.scheme.outlineVariant,
            ),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: n >= stock ? null : () => add(p),
            child: Stack(
              children: [
                Positioned.fill(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(12, 12, 12, 10),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(child: Center(child: _thumb(p, size: 66))),
                        const SizedBox(height: 6),
                        Text(
                          p['name'],
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: _strong.copyWith(fontSize: 14),
                        ),
                        const SizedBox(height: 4),
                        FittedBox(
                          fit: BoxFit.scaleDown,
                          child: Text(
                            money(next['price']),
                            style: _strong.copyWith(color: context.accent),
                          ),
                        ),
                        Text(
                          stock == 0
                              ? 'Agotado'
                              : '$stock uds.${next['promotion'] == null ? '' : " · −${next['percent']}%"}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: context.small.copyWith(
                            color: stock <= p['min']
                                ? context.warning
                                : context.muted,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                if (n > 0)
                  Positioned(
                    left: 10,
                    top: 10,
                    child: Text(
                      '×$n',
                      style: _strong.copyWith(
                        color: context.accent,
                        fontSize: 14,
                      ),
                    ),
                  ),
                Positioned(right: 0, top: 0, child: favoriteButton(p)),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget catalog({bool tablet = false}) {
    final q = search.text.trim().toLowerCase();
    final products = db.products
        .where((p) => !favoritesOnly || db.favorites.contains(p['id']))
        .where(
          (p) => "${p['name']} ${p['code']} ${p['category']}"
              .toLowerCase()
              .contains(q),
        )
        .toList();
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
          child: TextField(
            controller: search,
            focusNode: focus,
            onChanged: (_) => setState(() {}),
            onSubmitted: scan,
            textInputAction: TextInputAction.search,
            decoration: InputDecoration(
              prefixIcon: IconButton(
                tooltip: favoritesOnly ? 'Mostrar todos' : 'Favoritos',
                isSelected: favoritesOnly,
                selectedIcon: Icon(Icons.star_rounded, color: context.accent),
                icon: const Icon(Icons.star_border_rounded),
                onPressed: () => setState(() => favoritesOnly = !favoritesOnly),
              ),
              hintText: favoritesOnly
                  ? 'Buscar en favoritos'
                  : tablet
                  ? 'Nombre o código'
                  : 'Nombre o código de barras',
              suffixIcon: q.isEmpty
                  ? null
                  : IconButton(
                      onPressed: () => setState(search.clear),
                      icon: const Icon(Icons.close),
                    ),
            ),
          ),
        ),
        if (info != null) notice(),
        Expanded(
          child: products.isEmpty
              ? Center(
                  child: favoritesOnly
                      ? TextButton(
                          onPressed: () =>
                              setState(() => favoritesOnly = false),
                          child: const Text(
                            'Ver catálogo para marcar favoritos',
                          ),
                        )
                      : const Text('Sin coincidencias'),
                )
              : tablet
              ? productGrid(products)
              : ListView.builder(
                  itemCount: products.length,
                  keyboardDismissBehavior:
                      ScrollViewKeyboardDismissBehavior.onDrag,
                  itemBuilder: (_, i) {
                    final p = products[i], n = db.cart[p['id']] ?? 0;
                    final next = db.quote(p, n + 1);
                    return ListTile(
                      leading: _thumb(p),
                      title: Text(
                        p['name'],
                        style: _strong.copyWith(fontSize: 15),
                      ),
                      subtitle: Text(
                        "${money(next['price'])} · ${db.available(p)} uds.${next['promotion'] == null ? '' : " · ${next['promotion']}"}",
                        style: context.small,
                      ),
                      onTap: () => add(p),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          favoriteButton(p),
                          n == 0
                              ? Icon(
                                  Icons.add_circle_outline,
                                  color: context.accent,
                                )
                              : Text(
                                  '×$n',
                                  style: _strong.copyWith(
                                    color: context.accent,
                                  ),
                                ),
                        ],
                      ),
                    );
                  },
                ),
        ),
      ],
    );
  }

  Widget scanner() => ScanView(
    onRead: scan,
    blocked: busy,
    acceptReceipt: true,
    hint: "Producto, ticket o Cobrario Wallet",
  );

  Widget ticketPanel({bool tablet = false}) => Material(
    color: context.surface,
    borderRadius: BorderRadius.circular(18),
    clipBehavior: Clip.antiAlias,
    child: Column(
      children: [
        if (tablet || db.cart.isNotEmpty || info == null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 2, 8, 2),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    units == 0
                        ? 'Ticket'
                        : 'Ticket · $units ${units == 1 ? "ud." : "uds."}',
                    style: _strong,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                if (units > 0)
                  TextButton(
                    onPressed: busy ? null : cotizar,
                    child: const Text('Cotizar'),
                  ),
                TextButton(
                  onPressed: units == 0 ? null : () => removeMany(),
                  child: const Text('Quitar'),
                ),
              ],
            ),
          ),
        if (tablet) walletLink(),
        if (tablet) Divider(height: 1, color: context.scheme.outlineVariant),
        Expanded(
          child: db.cart.isEmpty
              ? Center(
                  child: SingleChildScrollView(
                    padding: EdgeInsets.symmetric(horizontal: 24),
                    child: Text(
                      'Escanea un producto o elígelo del catálogo.',
                      style: TextStyle(color: context.muted),
                      textAlign: TextAlign.center,
                    ),
                  ),
                )
              : Scrollbar(controller: scroll, child: lines()),
        ),
        if (tablet) ...[
          Divider(height: 1, color: context.scheme.outlineVariant),
          checkoutBar(tablet: true),
        ],
      ],
    ),
  );

  Widget express() => LayoutBuilder(
    builder: (context, c) {
      final cameraBox = scanner();
      final ticket = ticketPanel();
      final list = Column(
        children: [
          if (info != null) notice(),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: ticket,
            ),
          ),
        ],
      );
      if (c.maxWidth > 550 && c.maxWidth > c.maxHeight * 1.4) {
        return Row(
          children: [
            Expanded(
              child: Padding(
                padding: const EdgeInsets.only(left: 12),
                child: cameraBox,
              ),
            ),
            Expanded(child: list),
          ],
        );
      }
      return Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
            child: SizedBox(
              height: (c.maxHeight * .46).clamp(0, 330),
              child: cameraBox,
            ),
          ),
          Expanded(child: list),
        ],
      );
    },
  );
  Widget modes() => Container(
    margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
    padding: const EdgeInsets.all(4),
    decoration: BoxDecoration(
      color: context.scheme.surfaceContainerHighest,
      borderRadius: BorderRadius.circular(14),
    ),
    child: Row(
      children: [
        for (final express in [true, false])
          Expanded(
            child: TextButton.icon(
              style: TextButton.styleFrom(
                backgroundColor: camera == express
                    ? context.surface
                    : Colors.transparent,
                foregroundColor: camera == express
                    ? context.accent
                    : context.muted,
                minimumSize: const Size(0, 44),
                padding: const EdgeInsets.symmetric(horizontal: 6),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              onPressed: () {
                if (express != camera) {
                  focus.unfocus();
                  camera = express;
                  tell(null);
                }
              },
              icon: Icon(
                express ? Icons.barcode_reader : Icons.grid_view_rounded,
                size: 19,
              ),
              label: Text(
                express ? 'Venta exprés' : 'Catálogo',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ),
      ],
    ),
  );

  Widget walletLink() => ValueListenableBuilder(
    valueListenable: db.walletUpdates,
    builder: (_, _, _) => db.wallet == null
        ? const SizedBox.shrink()
        : Container(
            margin: const EdgeInsets.fromLTRB(12, 0, 12, 8),
            padding: const EdgeInsets.only(left: 14),
            decoration: BoxDecoration(
              color: context.pale,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                Icon(
                  Icons.account_balance_wallet_outlined,
                  color: context.accent,
                  size: 20,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Wallet vinculada',
                    style: _strong.copyWith(color: context.accent),
                  ),
                ),
                TextButton(
                  onPressed: () => db.chooseWallet(null),
                  child: const Text('Quitar'),
                ),
              ],
            ),
          ),
  );

  Widget checkoutBar({bool tablet = false}) {
    final pending = db.paused.length;
    final active = db.cart.isNotEmpty;
    final compact =
        tablet ||
        !camera && active ||
        MediaQuery.sizeOf(context).width < 350 ||
        MediaQuery.textScalerOf(context).scale(16) > 18;
    final pauseIcon = Icon(
      active ? Icons.pause_circle_outline : Icons.play_circle_outline,
    );
    return Padding(
      padding: const EdgeInsets.all(12),
      child: Row(
        children: [
          if (!tablet && !camera && active) ...[
            IconButton.outlined(
              tooltip: 'Revisar ticket',
              onPressed: review,
              icon: Badge.count(
                count: units,
                child: const Icon(Icons.receipt_long_outlined),
              ),
              constraints: const BoxConstraints.tightFor(width: 50, height: 52),
            ),
            const SizedBox(width: 8),
          ],
          if (active || pending > 0) ...[
            Tooltip(
              message: active ? 'Pausar venta' : 'Ventas en pausa',
              child: compact
                  ? IconButton.outlined(
                      onPressed: busy ? null : pauseOrResume,
                      icon: active
                          ? pauseIcon
                          : Badge.count(count: pending, child: pauseIcon),
                      constraints: const BoxConstraints.tightFor(
                        width: 50,
                        height: 52,
                      ),
                    )
                  : OutlinedButton.icon(
                      onPressed: busy ? null : pauseOrResume,
                      icon: pauseIcon,
                      label: Text(active ? 'Pausar' : 'Retomar · $pending'),
                      style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        minimumSize: const Size(0, 52),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                    ),
            ),
            const SizedBox(width: 8),
          ],
          Expanded(
            child: FilledButton(
              onPressed: busy || db.open && db.cart.isEmpty ? null : pay,
              style: FilledButton.styleFrom(
                minimumSize: const Size(0, 54),
                padding: const EdgeInsets.symmetric(horizontal: 14),
              ),
              child: db.open
                  ? Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Flexible(
                          child: FittedBox(
                            child: Text(
                              'Cobrar',
                              style: TextStyle(fontSize: 17),
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Flexible(
                          child: FittedBox(
                            child: Text(
                              money(total(db.lines)),
                              style: const TextStyle(
                                fontSize: 19,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ),
                      ],
                    )
                  : const Text('Abrir caja'),
            ),
          ),
        ],
      ),
    );
  }

  // Switching input mode only replaces the left pane. The ticket keeps
  // its scroll position and the charge button stays under the same hand.
  Widget tabletDesk() => Row(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Expanded(
        child: Column(
          children: [
            modes(),
            if (camera && info != null) notice(),
            Expanded(
              child: camera
                  ? Padding(
                      padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
                      child: scanner(),
                    )
                  : catalog(tablet: true),
            ),
          ],
        ),
      ),
      SizedBox(
        width: (MediaQuery.sizeOf(context).width * .42).clamp(312, 460),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(0, 12, 12, 12),
          child: ticketPanel(tablet: true),
        ),
      ),
    ],
  );

  @override
  Widget build(BuildContext context) {
    if (splitView) return tabletDesk();
    return Column(
      children: [
        modes(),
        walletLink(),
        Expanded(child: camera ? express() : catalog()),
        checkoutBar(),
      ],
    );
  }
}
