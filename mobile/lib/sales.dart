import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'scan_view.dart';
import 'measured_amount.dart';
import 'scale.dart';
import 'presentation_views.dart';
import 'lan_view.dart';
import 'till.dart';
import 'quotes.dart';
import 'quotes_views.dart';
import 'paused_sales.dart';
import 'sheets.dart';
import 'point_sheet.dart';
import 'product_name.dart';
import 'store.dart';
import 'theme.dart';
import 'remove_items.dart';
import 'ticket.dart';
import 'wallet.dart';
import 'team.dart';
import 'counter_catalog.dart';
import 'counter_common.dart';

const _strong = TextStyle(fontSize: 16, fontWeight: FontWeight.w600);

// A two-line tile must distinguish similarly named items even when their size
// is the last part of a very long label. Never alter the stored product name.
Widget _compactName(String name) {
  final style = _strong.copyWith(fontSize: 14);
  final product = name.length > 20 ? ProductName.edit(name) : null;
  final size = product?.presentation ?? '';
  final title = Text(
    size.isEmpty ? name : product!.name,
    maxLines: size.isEmpty ? 2 : 1,
    overflow: TextOverflow.ellipsis,
    style: style,
    semanticsLabel: name,
  );
  return Tooltip(
    message: name,
    excludeFromSemantics: true,
    child: size.isEmpty
        ? title
        : Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              title,
              ExcludeSemantics(
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(size, style: style),
                ),
              ),
            ],
          ),
  );
}

class SaleDesk extends StatefulWidget {
  final Till till;
  final VoidCallback link;
  final Future<RecordMap?> Function(Till) checkout;
  final VoidCallback save;
  final VoidCallback selectBox;
  final ValueChanged<String> onReturn;
  const SaleDesk(
    this.till, {
    required this.link,
    required this.checkout,
    super.key,
    required this.save,
    required this.selectBox,
    required this.onReturn,
  });
  @override
  State<SaleDesk> createState() => _SaleDeskState();
}

class _SaleDeskState extends State<SaleDesk> {
  Till get till => widget.till;
  Store get db => till.db;
  bool camera = true;
  bool get splitView => MediaQuery.sizeOf(context).shortestSide >= 600;
  bool busy = false;
  String? missing;
  RecordMap? paid;
  String? info;
  bool favoritesOnly = false;
  bool problem = false;

  Future<void> cotizar() async {
    if (busy || till.cart.isEmpty) return;
    focus.unfocus();
    setState(() => busy = true);
    try {
      final doc = await createQuote(context, db, widget.save);
      if (mounted && doc != null) {
        tell(till.cart.isEmpty ? "Cotización C${doc['id']} guardada" : null);
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  final search = TextEditingController();
  final focus = FocusNode();
  final scroll = ScrollController();
  int get units => till.count;
  @override
  void initState() {
    super.initState();
    if (db.quickDesk && !till.local) {
      camera = false;
      favoritesOnly = db.favorites.isNotEmpty;
      restoreReader();
    }
  }

  void restoreReader() {
    if (camera || !db.quickDesk) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && !camera && ModalRoute.isCurrentOf(context) == true) {
        focus.requestFocus();
      }
    });
  }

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

  void saveCart() {
    if (!till.local) unawaited(db.pos?.saveCart());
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
      if (link['delegated'] == 'gift') {
        tell('QR de canje. Pide otro al abrir Recompensas.', error: true);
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
    if (busy ||
        db.pos?.counterLocked == true ||
        ModalRoute.isCurrentOf(context) != true) {
      return;
    }
    final code = raw.trim();
    if (code.isEmpty) return;
    if (!camera) {
      search.clear();
      focus.requestFocus();
    }
    if (!till.local && isWalletCode(code)) {
      linkWallet(code);
      return;
    }
    if (!till.local && isReceipt(code)) {
      widget.onReturn(code);
      return;
    }
    final p = till.lookup(code);
    if (p == null && !till.local && db.hasRetail) {
      try {
        final pack = db.findPack(code);
        if (pack != null) {
          add(pack.product, pack: pack.pack);
          return;
        }
        final label = scaleLabel(db.products, code);
        if (label != null) {
          add(label.product, label: label);
          return;
        }
      } on StateError catch (e) {
        tell(e.message, error: true);
        return;
      }
    }
    if (p == null) {
      tell(
        'Sin registrar · $code',
        error: true,
        code:
            !till.local && (db.can('prices') || db.hasCounter && db.can('sell'))
            ? code
            : null,
      );
      return;
    }
    add(p);
  }

  Future<void> add(
    RecordMap p, {
    VoidCallback? onChange,
    RecordMap? pack,
    ScaleLabel? label,
  }) async {
    if (busy) return;
    final id = p['id'];
    try {
      if (measured(p)) {
        if (till.local) {
          throw StateError('La caja local admite productos por pieza.');
        }
        busy = true;
        focus.unfocus();
        final initial = till.cart[id] ?? 0;
        final breaks = [
          for (final offer in db.activePromotions)
            if (offer['product'] == id) offer['min'] as int,
        ];
        int price(int qty) => till.quote(p, qty)['price'];
        final extra = label == null
            ? 0
            : label.byAmount
            ? measuredForAmount(
                label.value,
                till.available(p) - initial,
                (q) => price(q + initial),
                breaks: breaks.map((q) => q - initial),
              )
            : label.value;
        if (extra == null || extra + initial > till.available(p)) {
          throw StateError(
            'Revisa el importe de la etiqueta, el precio y las existencias.',
          );
        }
        if (label != null && label.byAmount) {
          final already = initial == 0 ? 0 : till.quote(p, initial)['total'];
          final finalLine = till.quote(p, initial + extra);
          if (lineAmount(p, extra, finalLine['price']) != label.value ||
              finalLine['total'] - already != label.value) {
            throw StateError(
              'La etiqueta no coincide con el precio vigente. Pesa de nuevo o usa Por importe.',
            );
          }
        }
        final qty = await measuredAmount(
          context,
          p,
          maximum: till.available(p),
          initial: initial + extra,
          unitPrice: db.hasRetail ? price : null,
          breaks: breaks,
          origin: label == null
              ? null
              : "Etiqueta · ${label.byAmount ? money(label.value) : displayQty(p, extra)}${initial == 0 ? '' : ' más lo que ya tienes en el ticket'}. Comprueba el total antes de agregar.",
          amount: (n) => till.quote(p, n)['total'],
          confirm: initial == 0 ? 'Agregar al ticket' : 'Actualizar cantidad',
        );
        if (!mounted || qty == null) return;
        db.setMeasuredQuantity(p, qty);
      } else if (pack != null) {
        db.addPack(p, pack);
      } else {
        till.add(p);
      }
    } on StateError catch (e) {
      tell(e.message, error: true);
      return;
    } finally {
      busy = false;
      if (mounted) restoreReader();
    }
    HapticFeedback.selectionClick();
    // Move the most recently scanned item to the top for one-handed correction.
    final n = till.cart.remove(id)!;
    till.cart[id] = n;
    saveCart();
    tell(camera || splitView ? null : "${displayQty(p, n)} × ${p['name']}");
    onChange?.call();
    if (scroll.hasClients) scroll.jumpTo(0);
  }

  Future<void> discount(RecordMap item, VoidCallback? onChange) async {
    if (busy || till.local || !db.can('discounts')) return;
    if (db.sharedRegister && db.pos!.failure == 503) {
      tell('Conecta la caja para aplicar descuentos.', error: true);
      return;
    }
    final int id = item['id'];
    final product = db.find(id);
    final int qty = item['qty'];
    final before = db.quote(product, qty);
    final current = db.discounts[id];
    var input = current?.toString() ?? '';
    final result = await showSheetForm<int>(
      context,
      title: 'Descuento manual',
      builder: (ctx, refresh) {
        final value = int.tryParse(input) ?? 0;
        final valid = value > 0 && value < 100;
        final preview = valid
            ? db.cartLine(product, qty, percent: value)
            : null;
        return [
          Text(product['name'], style: bold(18)),
          Text(
            'Importe actual con promociones · ${money(before['total'])}',
            style: ctx.note,
          ),
          const SizedBox(height: 16),
          TextFormField(
            initialValue: input,
            autofocus: true,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            maxLength: 2,
            decoration: const InputDecoration(
              labelText: 'Descuento del 1 al 99',
              suffixText: '%',
            ),
            onChanged: (text) => refresh(() => input = text),
          ),
          if (preview != null)
            Text(
              'Nuevo importe · ${money(preview['total'])}',
              style: bold(18, ctx.accent),
            ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: preview != null && preview['total'] > 0
                ? () => Navigator.pop(ctx, value)
                : null,
            child: const Text('Aplicar descuento'),
          ),
          if (current != null)
            TextButton(
              onPressed: () => Navigator.pop(ctx, 0),
              child: const Text('Quitar descuento'),
            ),
        ];
      },
    );
    if (!mounted ||
        result == null ||
        !db.products.contains(product) ||
        db.cart[id] != qty) {
      return;
    }
    try {
      db.setDiscount(id, result);
      saveCart();
      tell(null);
      onChange?.call();
    } on StateError catch (e) {
      tell(e.message, error: true);
    }
  }

  void minus(int id) {
    final qty = till.cart[id]!;
    if (qty > 1) {
      till.cart[id] = qty - 1;
    } else {
      till.cart.remove(id);
      if (!till.local) db.discounts.remove(id);
    }
    if (!till.local) db.trimPacks(id, till.cart[id] ?? 0);
    if (!till.local && till.cart.isEmpty) db.chooseWallet(null);
    saveCart();
    tell(null);
  }

  Future<void> removeMany({VoidCallback? onChange}) async {
    if (busy || till.cart.isEmpty) return;
    focus.unfocus();
    final changes = await pickItems(context, till.lines.reversed.toList());
    if (!mounted || changes == null) return;
    for (final entry in changes.entries) {
      final left = till.cart[entry.key]! - entry.value;
      if (!till.local) db.trimPacks(entry.key, left);
      if (left <= 0) {
        till.cart.remove(entry.key);
        if (!till.local) db.discounts.remove(entry.key);
      } else {
        till.cart[entry.key] = left;
      }
    }
    if (!till.local && till.cart.isEmpty) db.chooseWallet(null);
    saveCart();
    tell(null);
    onChange?.call();
  }

  Future<void> register() async {
    final code = missing;
    if (code == null || busy || till.local) return;
    if (db.hasCounter) {
      focus.unfocus();
      setState(() => busy = true);
      try {
        if (!db.canImport) {
          final requested = await requestProduct(context, db, code);
          if (mounted && requested) tell('Solicitud enviada · $code');
        } else {
          final product = await quickProduct(context, db, code);
          if (!mounted || product == null) return;
          widget.save();
          busy = false;
          await add(product);
        }
      } catch (e) {
        if (mounted) tell(counterError(e), error: true, code: code);
      } finally {
        if (mounted) {
          setState(() => busy = false);
          restoreReader();
        }
      }
      return;
    }
    if (!db.can('prices')) return;
    busy = true;
    final saved = await showPointSheet<bool>(
      context,
      builder: (_) => ProductEditor(db, null, code: code),
    );
    if (!mounted) return;
    busy = false;
    if (saved == true) {
      widget.save();
      final product = till.lookup(code);
      if (product != null) add(product);
    }
  }

  Future<void> pauseOrResume() async {
    if (busy) return;
    focus.unfocus();
    if (till.cart.isNotEmpty) {
      if (db.delegatedBuyer || db.usesRetail) {
        tell('Termina la venta directa antes de pausar.', error: true);
        return;
      }
      final id = db.pauseSale();
      search.clear();
      widget.save();
      HapticFeedback.selectionClick();
      tell('Venta P$id en pausa');
    } else if (db.wallet != null) {
      tell('Quita la Wallet actual para retomar otra venta.', error: true);
    } else {
      setState(() => busy = true);
      final id = await showPointSheet<int>(
        context,
        builder: (_) => PausedSales(db, widget.save),
      );
      if (!mounted) return;
      busy = false;
      if (id != null) search.clear();
      tell(null);
    }
  }

  Future<void> pay() async {
    if (!till.open) {
      widget.selectBox();
      return;
    }
    if (busy || till.cart.isEmpty) return;
    focus.unfocus();
    setState(() => busy = true);
    final ticket = await widget.checkout(till);
    if (!mounted) return;
    setState(() => busy = false);
    restoreReader();
    if (ticket == null) return;
    if (till.pc != null) {
      search.clear();
      final change = ticket['received'] - ticket['total'];
      tell(
        change > 0
            ? 'Cambio ${money(change)}\nVenta confirmada'
            : 'Venta confirmada por la caja',
      );
      paid = ticket;
      return;
    }
    widget.save();
    search.clear();
    HapticFeedback.mediumImpact();
    if (ticket['provisional'] != null) {
      tell("Fiado provisional ${ticket['provisional']} · Falta sincronizar");
      return;
    }
    if (ticket['layaway'] != null) {
      final order = ticket['layaway'];
      tell(
        "Apartado A${order['id']} · Saldo ${money(order['total'] - order['paid'])}",
      );
      return;
    }
    if (isCreditSale(ticket)) {
      tell("Fiado #${ticket['id']} · Por cobrar ${money(outstanding(ticket))}");
      paid = ticket;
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
    await showPointSheet<void>(
      context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, refresh) {
          void updateTicket() {
            if (till.cart.isEmpty) {
              Navigator.pop(ctx);
            } else {
              refresh(() {});
            }
          }

          return PointSheet.custom(
            title: 'Ticket · ${till.countLabel}',
            body: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 0, 8, 4),
                  child: Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    spacing: 8,
                    children: [
                      Text(
                        money(total(till.lines)),
                        style: bold(22, context.accent),
                      ),
                      Wrap(
                        children: [
                          if (!till.local &&
                              db.discounts.isEmpty &&
                              !db.usesRetail)
                            TextButton(
                              onPressed: () {
                                Navigator.pop(ctx);
                                cotizar();
                              },
                              child: const Text('Cotizar'),
                            ),
                          TextButton(
                            onPressed: () => removeMany(onChange: updateTicket),
                            child: const Text('Quitar'),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                const Divider(height: 1),
                Flexible(child: lines(onChange: updateTicket)),
              ],
            ),
            footer: FilledButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Listo'),
            ),
          );
        },
      ),
    );
  }

  Widget lines({VoidCallback? onChange}) {
    final list = till.lines.reversed.toList();
    return ListView.separated(
      controller: onChange == null ? scroll : null,
      shrinkWrap: onChange != null,
      padding: EdgeInsets.symmetric(horizontal: onChange == null ? 16 : 20),
      itemCount: list.length,
      separatorBuilder: (_, _) =>
          Divider(height: 1, color: context.scheme.outlineVariant),
      itemBuilder: (context, index) {
        final item = list[index];
        final id = item['id'], p = till.find(id);
        final hasPacks =
            !till.local && db.hasRetail && productPacks(p).isNotEmpty;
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
            till.cart.remove(id);
            if (!till.local) db.packs.remove(id);
            if (!till.local) db.discounts.remove(id);
            if (!till.local && till.cart.isEmpty) db.chooseWallet(null);
            saveCart();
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
                      _compactName(p['name']),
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
                          if (item['qty'] > till.available(p))
                            Text('Stock insuficiente', style: context.alertText)
                          else if (item['promotion'] != null)
                            Text(
                              item['promotion'] == 'Mayoreo'
                                  ? 'Mayoreo'
                                  : "−${item['percent']}%",
                              semanticsLabel: item['promotion'],
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: context.success,
                              ),
                            ),
                        ],
                      ),
                      if (item['pack'] != null)
                        Text(packLabel(item), style: context.note),
                      if (hasPacks)
                        TextButton.icon(
                          style: TextButton.styleFrom(
                            padding: EdgeInsets.zero,
                            alignment: Alignment.centerLeft,
                          ),
                          icon: const Icon(
                            Icons.inventory_2_outlined,
                            size: 17,
                          ),
                          label: Text(
                            item['pack'] == null ? 'Paquete' : 'Editar paquete',
                          ),
                          onPressed: () async {
                            final ok = await editPresentation(context, db, p);
                            if (!mounted || !ok) return;
                            saveCart();
                            tell(null);
                            onChange?.call();
                          },
                        ),
                      if (!till.local &&
                          db.can('discounts') &&
                          item['pack'] == null &&
                          db.pos?.terminalDraft == null)
                        TextButton(
                          style: TextButton.styleFrom(
                            minimumSize: const Size(44, 36),
                            padding: EdgeInsets.zero,
                            alignment: Alignment.centerLeft,
                          ),
                          onPressed: busy
                              ? null
                              : () => discount(item, onChange),
                          child: Text(
                            item['manualDiscount'] == null
                                ? 'Descuento'
                                : 'Descuento −${item['manualDiscount']} %',
                          ),
                        ),
                    ],
                  ),
                ),
                if (measured(p))
                  TextButton.icon(
                    onPressed: () => add(p, onChange: onChange),
                    label: Text(displayQty(p, item['qty'])),
                    icon: const Icon(Icons.edit_outlined, size: 17),
                  )
                else if (!hasPacks)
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
                          onPressed: item['qty'] >= till.available(p)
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
  void showPaid() {
    if (till.pc != null) {
      showPCReceipt(context, paid!);
    } else {
      showTicket(context, db, paid!, fresh: true);
    }
  }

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
              style: paid != null && info!.startsWith('Cambio')
                  ? bold(18, context.success)
                  : const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
          ),
          if (missing != null)
            TextButton(
              onPressed: busy ? null : register,
              child: Text(db.hasCounter && !db.canImport ? 'Avisar' : 'Crear'),
            ),
          if (paid != null &&
              (MediaQuery.sizeOf(context).width < 350 ||
                  MediaQuery.textScalerOf(context).scale(16) > 18))
            IconButton(
              tooltip: till.local ? 'Ver ticket' : 'Mostrar QR del ticket',
              icon: Icon(
                till.local ? Icons.receipt_long_outlined : Icons.qr_code,
                size: 22,
              ),
              onPressed: showPaid,
            )
          else if (paid != null)
            TextButton.icon(
              onPressed: showPaid,
              icon: Icon(
                till.local ? Icons.receipt_long_outlined : Icons.qr_code,
                size: 20,
              ),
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
        final p = products[index], n = till.cart[p['id']] ?? 0;
        final next = till.quote(p, n + 1), stock = till.available(p);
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
            onTap: till.waiting || n >= stock ? null : () => add(p),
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
                        _compactName(p['name']),
                        const SizedBox(height: 4),
                        FittedBox(
                          fit: BoxFit.scaleDown,
                          child: Text(
                            "${money(next['price'])}${perUnit(p)}",
                            style: _strong.copyWith(color: context.accent),
                          ),
                        ),
                        Text(
                          stock == 0
                              ? 'Agotado'
                              : '${displayQty(p, stock, pieces: true)}${next['promotion'] == null
                                    ? ''
                                    : next['promotion'] == 'Mayoreo'
                                    ? ' · Mayoreo'
                                    : " · −${next['percent']}%"}',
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
                      measured(p) ? displayQty(p, n) : '×$n',
                      style: _strong.copyWith(
                        color: context.accent,
                        fontSize: 14,
                      ),
                    ),
                  ),
                if (!till.local && db.can('favorites'))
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
    final products = till.products
        .where(
          (p) =>
              !favoritesOnly ||
              db.quickDesk && q.isNotEmpty ||
              db.favorites.contains(p['id']),
        )
        .where((p) => "${p['name']} ${p['code']}".toLowerCase().contains(q))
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
              prefixIcon: till.local
                  ? const Icon(Icons.search)
                  : IconButton(
                      tooltip: favoritesOnly ? 'Mostrar todos' : 'Favoritos',
                      isSelected: favoritesOnly,
                      selectedIcon: Icon(
                        Icons.star_rounded,
                        color: context.accent,
                      ),
                      icon: const Icon(Icons.star_border_rounded),
                      onPressed: () =>
                          setState(() => favoritesOnly = !favoritesOnly),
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
              : tablet || favoritesOnly && db.quickDesk
              ? productGrid(products)
              : ListView.builder(
                  itemCount: products.length,
                  keyboardDismissBehavior:
                      ScrollViewKeyboardDismissBehavior.onDrag,
                  itemBuilder: (_, i) {
                    final p = products[i], n = till.cart[p['id']] ?? 0;
                    final next = till.quote(p, n + 1);
                    return ListTile(
                      leading: _thumb(p),
                      title: Text(
                        p['name'],
                        style: _strong.copyWith(fontSize: 15),
                      ),
                      subtitle: Text(
                        "${money(next['price'])}${perUnit(p)} · ${displayQty(p, till.available(p), pieces: true)}${next['promotion'] == null ? '' : " · ${next['promotion']}"}",
                        style: context.small,
                      ),
                      onTap: till.waiting ? null : () => add(p),
                      trailing: till.waiting
                          ? null
                          : Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                if (!till.local && db.can('favorites'))
                                  favoriteButton(p),
                                n == 0
                                    ? Icon(
                                        Icons.add_circle_outline,
                                        color: context.accent,
                                      )
                                    : Text(
                                        measured(p) ? displayQty(p, n) : '×$n',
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

  Widget scanner() => till.waiting
      ? Material(
          color: context.pale,
          borderRadius: BorderRadius.circular(18),
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.devices_outlined, size: 36, color: context.accent),
                  const SizedBox(height: 10),
                  Text(
                    'Tu caja está en la computadora',
                    style: bold(17),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 4),
                  const Text(
                    'Abre «Vincular celular» en la PC para ver el QR.',
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            ),
          ),
        )
      : ScanView(
          onRead: scan,
          blocked: busy,
          acceptReceipt: !till.local,
          hint: till.local
              ? 'Centra el código de barras'
              : 'Producto, ticket o Cobrario Wallet',
        );

  Widget ticketPanel({bool tablet = false}) => Material(
    color: context.surface,
    borderRadius: BorderRadius.circular(18),
    clipBehavior: Clip.antiAlias,
    child: Column(
      children: [
        if (tablet || till.cart.isNotEmpty || info == null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 2, 8, 2),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    units == 0 ? 'Ticket' : 'Ticket · ${till.countLabel}',
                    style: _strong,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                if (units > 0 &&
                    !till.local &&
                    db.discounts.isEmpty &&
                    !db.usesRetail)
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
        if (tablet && !till.local) walletLink(),
        if (tablet) Divider(height: 1, color: context.scheme.outlineVariant),
        Expanded(
          child: till.cart.isEmpty
              ? Center(
                  child: SingleChildScrollView(
                    padding: EdgeInsets.symmetric(horizontal: 24),
                    child: Text(
                      till.waiting
                          ? 'Vincula la PC para agregar productos.'
                          : 'Escanea un producto o elígelo del catálogo.',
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
                  restoreReader();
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
                    db.delegatedBuyer
                        ? 'Compra autorizada'
                        : 'Wallet vinculada',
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
    if (till.waiting) {
      return Padding(
        padding: const EdgeInsets.all(12),
        child: SizedBox(
          width: double.infinity,
          child: FilledButton.icon(
            onPressed: widget.link,
            icon: const Icon(Icons.qr_code_scanner),
            label: const Text('Vincular con PC'),
          ),
        ),
      );
    }
    final pending = till.local ? 0 : db.paused.length;
    final active = till.cart.isNotEmpty;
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
          if (!till.local && (active || pending > 0)) ...[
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
              onPressed: busy || till.open && till.cart.isEmpty ? null : pay,
              style: FilledButton.styleFrom(
                minimumSize: const Size(0, 54),
                padding: const EdgeInsets.symmetric(horizontal: 14),
              ),
              child: till.open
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
                              money(total(till.lines)),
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
        if (!till.local) walletLink(),
        Expanded(child: camera ? express() : catalog()),
        checkoutBar(),
      ],
    );
  }
}
