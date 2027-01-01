import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import 'point_sheet.dart';
import 'product_name.dart';
import 'store.dart';
import 'till.dart';
import 'categories.dart';
import 'global_catalog.dart';
import 'category_field.dart';
import 'theme.dart';
import 'team.dart';
import 'payments.dart';
import 'credit_views.dart';
import 'presentation_views.dart';
import 'external_payments.dart';
import 'shared_screen.dart';
import 'counter_common.dart';
import 'counter_printer.dart';
import 'stock_tools.dart';
import 'poster.dart';
import 'scan_view.dart';
import 'warranty_fields.dart';

class ProductEditor extends StatefulWidget {
  final Store db;
  final RecordMap? product;
  final String? code;
  const ProductEditor(this.db, this.product, {super.key, this.code});
  @override
  State<ProductEditor> createState() => _ProductEditorState();
}

class _ProductEditorState extends State<ProductEditor> {
  final key = GlobalKey<FormState>();
  late final RecordMap data;
  late final warranty = WarrantyDraft(widget.product);
  late final TextEditingController barcode;
  late final categories = CategoryCatalog(
    widget.db.products,
    ignoreId: widget.product?['id'],
  );
  late ProductName productName = ProductName.edit(
    widget.product?['name'] ?? '',
  );
  String? saveError;
  int _suggestion = 0;
  bool shareCatalog = false;
  bool get connectedCreate =>
      widget.product == null &&
      widget.db.pos != null &&
      widget.db.can('prices') &&
      !measured(data);
  void resetSharing() {
    if (shareCatalog) setState(() => shareCatalog = false);
  }

  Future<void> suggest() async {
    final current = barcode.text.trim();
    final item = await pickCatalogItem(
      context,
      widget.db,
      initial: current.isEmpty ? productName.value : current,
      exact: current.isNotEmpty,
    );
    if (!mounted || item == null) return;
    if (lookupProduct(widget.db.allProducts, item.code) != null) {
      setState(
        () => saveError =
            'Código registrado. Revisa también los productos archivados.',
      );
      return;
    }
    setState(() {
      _suggestion++;
      shareCatalog = false;
      productName = ProductName(item.name);
      barcode.text = gtinKey(current) == gtinKey(item.code)
          ? current
          : item.code;
      data['category'] = item.category;
      saveError = null;
    });
  }

  final codeKey = GlobalKey<FormFieldState<String>>();

  @override
  void initState() {
    super.initState();
    data = {
      if (widget.code != null) 'code': widget.code,
      if (widget.product == null) 'category': uncategorized,
      if (!widget.db.can('inventory')) 'stock': 0,
      ...?widget.product,
    };
    barcode = TextEditingController(text: data['code']);
  }

  @override
  void dispose() {
    barcode.dispose();
    super.dispose();
  }

  Future<void> capture() async {
    FocusScope.of(context).unfocus();
    var finished = false;
    final code = await Navigator.push<String>(
      context,
      MaterialPageRoute(
        builder: (ctx) => Scaffold(
          appBar: AppBar(title: const Text('Escanear producto')),
          body: SafeArea(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: SizedBox(
                  height: 320,
                  child: ScanView(
                    onRead: (code) {
                      if (finished) return;
                      finished = true;
                      HapticFeedback.mediumImpact();
                      Navigator.pop(ctx, code);
                    },
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    if (!mounted || code == null) return;
    setState(() {
      barcode.text = code;
      shareCatalog = false;
    });
    codeKey.currentState?.validate();
  }

  void generate() {
    setState(() {
      barcode.text = internalBarcode(widget.db.allProducts);
      shareCatalog = false;
    });
    codeKey.currentState?.validate();
  }

  Widget field(
    String name,
    String label, {
    bool number = false,
    bool price = false,
  }) {
    final value = data[name];
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: TextFormField(
        key: name == 'code' ? codeKey : null,
        controller: name == 'code' ? barcode : null,
        onChanged: name == 'code'
            ? (_) => setState(() => shareCatalog = false)
            : null,
        initialValue: name == 'code'
            ? null
            : value == null
            ? ''
            : price
            ? (value / 100).toStringAsFixed(2)
            : number
            ? decimalQty(data, value)
            : value.toString(),
        keyboardType: number
            ? TextInputType.numberWithOptions(decimal: price || measured(data))
            : TextInputType.text,
        textInputAction: name == 'min'
            ? TextInputAction.done
            : TextInputAction.next,
        decoration: InputDecoration(
          labelText: label,
          helperText: name == 'code'
              ? 'Opcional. También puedes buscar por nombre.'
              : null,
          helperMaxLines: 2,
          suffixText: measured(data) && number
              ? (price ? perUnit(data) : data['unit'])
              : null,
          prefixText: price ? r'$ ' : null,
          errorMaxLines: 3,
          suffixIcon: name == 'code'
              ? IconButton(
                  tooltip: 'Escanear código de barras',
                  onPressed: capture,
                  icon: Icon(Icons.barcode_reader, color: context.accent),
                )
              : null,
        ),
        validator: (text) {
          final v = text?.trim() ?? '';
          if (v.isEmpty && name != 'code') return 'Campo obligatorio';
          if (name == 'code' &&
              (v.length > 40 || v.contains(RegExp(r'[\x00-\x1f]')))) {
            return 'Máximo 40 caracteres imprimibles';
          }
          if (name == 'code') {
            if (v.isEmpty &&
                widget.product != null &&
                rows(widget.db.shop['pickups'] ?? []).any(
                  (order) =>
                      order['channel'] == 'Tienda en línea' &&
                      !['Entregado', 'Cancelado'].contains(order['status']) &&
                      rows(order['lines'])
                          .any((item) => item['id'] == data['id']),
                )) {
              return 'Conserva el código hasta entregar el pedido.';
            }
            final existing = lookupProduct(widget.db.allProducts, v);
            if (existing != null && existing['id'] != data['id']) {
              return "Código ya registrado en ${existing['name']}";
            }
          }
          if (number &&
              (price
                  ? !RegExp(r'^\d{1,9}([.,]\d{1,2})?$').hasMatch(v)
                  : parseQty(data, v) == null)) {
            return measured(data) && !price
                ? 'Máximo 999.999 ${data['unit']}'
                : 'Revisa la cantidad';
          }
          if (widget.db.pos != null &&
              ((number && !price && parseQty(data, v)! > 999999) ||
                  (!number && v.length > 100))) {
            return 'Excede el máximo permitido';
          }
          if (name == 'price' && asCents(v) == 0) return 'Precio mayor a cero';
          if (name == 'stock' && widget.product != null) {
            final db = widget.db, p = widget.product!;
            final count = parseQty(p, v)!;
            if (count < db.tracked(p)) {
              return 'Hay ${displayQty(p, db.tracked(p), pieces: true)} en lotes. Registra la merma primero.';
            }
            if (count - (p['stock'] - db.available(p)) <
                (db.cart[p['id']] ?? 0)) {
              return 'Hay más unidades en el ticket';
            }
          }
          return null;
        },
        onSaved: (v) => data[name] = number
            ? (price ? asCents(v!) : parseQty(data, v!)!)
            : v!.trim(),
      ),
    );
  }

  Future<void> transfer() async {
    final db = widget.db;
    final branches = rows(db.pos!.profile['branches'])
        .where((b) => b['id'] != db.pos!.api.branch);
    String branch = branches.first['id'], amount = '', error = '';
    final result = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, update) => AlertDialog(
          title: Text("Traspasar ${widget.product!['name']}"),
          scrollable: true,
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              DropdownButtonFormField<String>(
                initialValue: branch,
                isExpanded: true,
                items: [
                  for (final b in branches)
                    DropdownMenuItem<String>(
                      value: b['id'],
                      child: Text(b['name']),
                    ),
                ],
                onChanged: (v) => branch = v!,
                decoration: const InputDecoration(labelText: 'Destino'),
              ),
              TextField(
                keyboardType: TextInputType.numberWithOptions(
                  decimal: measured(data),
                ),
                onChanged: (v) => amount = v,
                decoration: InputDecoration(
                  labelText: 'Cantidad sin lote',
                  suffixText: data['unit'],
                ),
              ),
              if (error.isNotEmpty) Text(error),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Cancelar'),
            ),
            FilledButton(
              onPressed: () {
                try {
                  db.transfer(
                    widget.product!,
                    branch,
                    parseQty(data, amount) ?? 0,
                  );
                  Navigator.pop(ctx, true);
                } on StateError catch (e) {
                  update(() => error = e.message);
                }
              },
              child: const Text('Confirmar traspaso'),
            ),
          ],
        ),
      ),
    );
    if (result == true && mounted) Navigator.pop(context, true);
  }

  void save() {
    if (!key.currentState!.validate()) return;
    if (widget.db.can('prices')) {
      if (!productName.valid) return;
      data['name'] = productName.value;
    }
    key.currentState!.save();
    final db = widget.db;
    try {
      db.editProduct(
        widget.product,
        data,
        shareCatalog: connectedCreate && shareCatalog,
      );
    } on StateError catch (e) {
      setState(() => saveError = e.message);
      return;
    }
    if (db.can('promotions')) {
      warranty.apply(db, widget.product ?? db.products.first);
    }
    Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) => Form(
    key: key,
    child: PointSheet(
      title: widget.product == null ? 'Nuevo producto' : 'Editar producto',
      footer: FilledButton(
        onPressed: save,
        child: const Text('Guardar producto'),
      ),
      children: [
        if (!widget.db.can('prices'))
          Text(data['name'], style: bold(18))
        else ...[
          if (connectedCreate &&
              (barcode.text.trim().isEmpty ||
                  commercialGtin(barcode.text.trim())))
            OutlinedButton.icon(
              onPressed: suggest,
              icon: const Icon(Icons.search),
              label: const Text('Buscar en catálogo comunitario'),
            ),
          Padding(
            key: ValueKey('name-$_suggestion'),
            padding: const EdgeInsets.only(top: 12),
            child: ProductNameFields(
              product: productName,
              onChanged: (value) => setState(() {
                productName = value;
                shareCatalog = false;
              }),
            ),
          ),
          field('code', 'Código de barras'),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              icon: const Icon(Icons.qr_code_2),
              onPressed: generate,
              label: const Text('Generar código interno'),
            ),
          ),
          CategoryField(
            categories,
            key: ValueKey('category-$_suggestion'),
            initial: _suggestion > 0
                ? data['category']
                : widget.product?['category'] ?? '',
            suggestion: categories.suggestion(productName.name),
            onSaved: (value) => data['category'] = value,
            onChanged: resetSharing,
          ),
          const SizedBox(height: 12),
          if (widget.product == null)
            DropdownButtonFormField<String>(
              initialValue: 'piece',
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Unidad de venta'),
              items: const [
                DropdownMenuItem(value: 'piece', child: Text('Pieza')),
                DropdownMenuItem(value: 'kg', child: Text('Kilogramo (kg)')),
                DropdownMenuItem(value: 'L', child: Text('Litro (L)')),
              ],
              onChanged: (value) => setState(() {
                shareCatalog = false;
                if (value == 'piece') {
                  data.remove('unit');
                } else {
                  data['unit'] = value;
                }
              }),
            ),
        ],
        if (saveError != null) Text(saveError!, style: context.alertText),
        if (measured(data))
          Text(
            "Precio por ${data['unit']}. Para existencias usa hasta tres decimales.",
            style: context.note,
          ),
        LayoutBuilder(
          builder: (context, bounds) {
            final pair =
                bounds.maxWidth >=
                MediaQuery.textScalerOf(context).scale(16) * 20;
            final width = pair ? (bounds.maxWidth - 12) / 2 : bounds.maxWidth;
            return Wrap(
              spacing: 12,
              children: [
                for (final input in [
                  if (widget.db.can('prices'))
                    field('price', 'Precio', number: true, price: true),
                  if (widget.db.can('prices') && widget.db.can('finance'))
                    field('cost', 'Costo', number: true, price: true),
                  if (widget.db.can('inventory'))
                    field('stock', 'Stock actual', number: true),
                  if (widget.db.can('prices'))
                    field('min', 'Stock mínimo', number: true),
                ])
                  SizedBox(width: width, child: input),
              ],
            );
          },
        ),
        if (connectedCreate && commercialGtin(barcode.text.trim()))
          CatalogConsent(
            checked: shareCatalog,
            changed: (value) => setState(() => shareCatalog = value),
          ),
        if (widget.product != null &&
            widget.db.pos != null &&
            widget.db.isOwner &&
            rows(widget.db.pos!.profile['branches']).length > 1)
          TextButton.icon(
            icon: const Icon(Icons.swap_horiz),
            onPressed: transfer,
            label: const Text('Traspasar a otra sucursal'),
          ),
        if (widget.db.can('promotions')) ...[
          const Divider(height: 24),
          WarrantyFields(warranty),
        ],
      ],
    ),
  );
}

class Payment extends StatefulWidget {
  final Till till;
  Store get db => till.db;
  const Payment(this.till, {super.key});
  @override
  State<Payment> createState() => _PaymentState();
}

class _PaymentState extends State<Payment> {
  bool needBuyerCode = false;
  List<RecordMap>? containers;
  final inputs = {
    for (final method in methods) method: TextEditingController(),
  };
  final cash = TextEditingController();
  String? failure;
  String method = methods.first;
  bool confirmed = false;
  static const terminalPolls = 50;
  static const terminalInterval = Duration(milliseconds: 1600);
  String? terminalAttempt, order, terminalBasket;
  bool checkingTerminal = false, unavailable = false;
  RecordMap? recovery;
  String get card => widget.till.local
      ? 'disabled'
      : widget.db.pos == null
      ? 'demo'
      : widget.db.pos!.cardMode;
  bool get integrated => card == 'live' || card == 'sandbox';

  bool blocked = false, noOpenOrder = false;

  @override
  void initState() {
    super.initState();
    if (integrated ||
        !widget.till.local && widget.db.pos?.terminalDraft != null) {
      restoreTerminal();
    }
  }

  Future<void> restoreTerminal() async {
    if (checkingTerminal) return;
    final db = widget.db, pos = db.pos!;
    final local = pos.terminalDraft;
    setState(() {
      checkingTerminal = true;
      blocked = unavailable = noOpenOrder = false;
      failure = null;
    });
    try {
      final response = await pos.terminalRequest();
      if (!mounted) return;
      if (response.isEmpty) {
        // An empty result can mean a lost request, a rejection or a sale
        // completed elsewhere. Never infer which by creating another order.
        blocked = noOpenOrder = local != null;
        return;
      }
      blocked = true;
      final pending = terminalRecord(response);
      if (pending['card'] != null &&
          (pending['box'] != db.till ||
              pending['shiftId'] != db.requireShift())) {
        throw StateError('Consulta el cobro en la caja y el turno originales.');
      }
      final basket = jsonEncode([pending['amount'], pending['lines']]);
      if (local != null &&
          (local['attempt'] != pending['attempt'] ||
              local['card'] != pending['card'] ||
              local['order'] != null && local['order'] != pending['order'] ||
              local['state'] == 'approved' && pending['state'] != 'approved' ||
              basket != jsonEncode([local['amount'], local['lines']]))) {
        throw StateError(
          'La orden de la terminal no coincide con el intento guardado. Revisa ambas referencias con el responsable de caja.',
        );
      }
      final alreadySold =
          pending['order'] != null &&
          db.history.any(
            (sale) => sale['paymentRef'] == "MP-${pending['order']}",
          );
      if (!alreadySold) await pos.rememberTerminal(pending);
      if (!mounted) return;
      final matches =
          basket == jsonEncode([total(db.lines), pos.terminalLines]);
      recovery = {...pending, 'sold': alreadySold};
      if (matches && !alreadySold && integrated) {
        final int part = pending['card'] ?? pending['amount'];
        method = part == pending['amount'] ? 'Tarjeta' : 'Mixto';
        if (method == 'Mixto') {
          inputs['Efectivo']!.text = ((pending['amount'] - part) / 100)
              .toStringAsFixed(2);
          inputs['Tarjeta']!.text = (part / 100).toStringAsFixed(2);
        }
        order = pending['order'];
        terminalAttempt = pending['attempt'];
        terminalBasket = basket;
      }
      blocked = !integrated;
    } catch (e) {
      if (e is StateError) failure = e.message;
      // Keep offline cash available when this device has no unresolved
      // attempt and the lookup failed only because the network is down.
      unavailable = true;
      blocked = blocked || local != null || e is! PosFailure || e.status != 503;
    } finally {
      if (mounted) setState(() => checkingTerminal = false);
    }
  }

  Future<void> reconcileTerminal() async {
    final pos = widget.db.pos!;
    final draft = pos.terminalDraft;
    if (!noOpenOrder || confirmed || draft == null) return;
    final reviewed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: const Text('¿Ya conciliaste este cobro?'),
        content: Text(
          "Verifica ${money(draft['amount'])} en la terminal y en el historial. Si hay un cargo sin ticket, pide ayuda al responsable. Quitar el aviso no cancela el pago ni registra una venta.",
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
    if (!mounted || reviewed != true || draft != pos.terminalDraft) return;
    setState(() => confirmed = true);
    try {
      // Recheck after the dialog in case an earlier request arrived late.
      final pending = await pos.terminalRequest();
      if (!mounted) return;
      if (pending.isNotEmpty || draft != pos.terminalDraft) {
        await restoreTerminal();
        return;
      }
      await pos.rememberTerminal(null);
      if (mounted && ModalRoute.isCurrentOf(context) == true) {
        Navigator.pop(context);
      }
    } catch (_) {
      if (mounted) {
        failure = 'No se pudo confirmar la conciliación. Vuelve a consultar.';
      }
    } finally {
      if (mounted) setState(() => confirmed = false);
    }
  }

  Future<String> terminal(PaymentDraft draft) async {
    final db = widget.db, pos = db.pos!;
    final starting = terminalAttempt == null;
    if (starting) await pos.prepareTerminal();
    if (!mounted || !db.open || total(db.lines) != draft.total) {
      throw StateError('Revisa el ticket antes de enviar el cobro.');
    }
    final items = pos.terminalLines;
    final basket = jsonEncode([draft.total, items]);
    if (terminalBasket != null && terminalBasket != basket) {
      throw StateError('El ticket cambió. Revisa la orden antes de cobrar.');
    }
    final idempotencyKey = terminalAttempt ?? newOrderId();
    final previous = pos.terminalDraft;
    if (previous != null &&
        ((previous['card'] ?? draft.total) != draft.electronic ||
            (previous['box'] != null && previous['box'] != db.till) ||
            previous['shiftId'] != null &&
                previous['shiftId'] != db.requireShift())) {
      throw StateError(
        'El importe o el turno no coincide con el cobro guardado.',
      );
    }
    final parts = <String, dynamic>{
      if (previous == null || previous['card'] != null) ...{
        'card': draft.electronic,
        'box': db.till,
        'shiftId': db.requireShift(),
      },
    };
    // No request goes out before the attempt and cart share a checkpoint.
    await pos.rememberTerminal({
      'attempt': idempotencyKey,
      ...parts,
      'amount': draft.total,
      'lines': items,
      'created':
          pos.terminalDraft?['created'] ??
          DateTime.now().millisecondsSinceEpoch,
      'state': pos.terminalDraft?['state'] ?? 'pending',
      'order': ?order,
    }, starting: starting);
    if (!mounted) throw StateError('Revisa el intento pendiente.');
    setState(() {
      terminalAttempt = idempotencyKey;
      terminalBasket = basket;
    });
    final elapsed = Stopwatch()..start();
    for (var i = 0; i < terminalPolls && mounted; i++) {
      if (elapsed.elapsed >= const Duration(seconds: 90)) break;
      final status = await pos.terminalRequest({
        'attempt': terminalAttempt,
        ...parts,
        'lines': items,
        'amount': draft.total,
        'order': ?order,
      });
      if (!mounted) break;
      final id = status['order'];
      if (id is! String ||
          !validTerminalOrder(id) ||
          (order != null && id != order)) {
        throw StateError('La referencia no coincide. Consulta la misma orden.');
      }
      if (order == null ||
          status['state'] == 'approved' &&
              pos.terminalDraft?['state'] != 'approved') {
        setState(() => order = id);
        await pos.rememberTerminal({
          ...pos.terminalDraft!,
          'order': id,
          if (status['state'] == 'approved') 'state': 'approved',
        });
        if (!mounted) break;
      }
      if (status['state'] == 'approved') {
        if (jsonEncode(pos.terminalLines) != jsonEncode(items)) {
          throw StateError(
            'El ticket cambió. Revisa la orden antes de cobrar.',
          );
        }
        return 'MP-$order';
      }
      if (status['state'] == 'rejected') {
        if (pos.terminalDraft?['state'] == 'approved') break;
        await pos.rememberTerminal(null);
        recovery = null;
        terminalAttempt = order = terminalBasket = null;
        throw StateError('La terminal no aprobó el cobro.');
      }
      if (status['state'] != 'pending') break;
      if (i + 1 < terminalPolls && mounted) {
        await Future<void>.delayed(terminalInterval);
      }
    }
    throw StateError(
      'Orden pendiente. Consulta su estado sin repetir el cobro.',
    );
  }

  final phone = TextEditingController();
  bool entering = false,
      looking = false,
      offline = false,
      missingWallet = false;
  int attempt = 0;
  bool get invalidPhone => entering && phone.text.trim().isNotEmpty;
  Future<void> lookupBuyer(String raw) async {
    final id = ++attempt;
    final db = widget.db;
    setState(() {
      offline = missingWallet = false;
      looking = phoneKey(raw).isNotEmpty;
    });
    if (!looking) return;
    try {
      final link = await db.resolveWallet(raw);
      if (!mounted ||
          id != attempt ||
          ModalRoute.isCurrentOf(context) != true) {
        return;
      }
      if (link == null) {
        missingWallet = true;
        return;
      }
      db.chooseWallet(link);
      phone.clear();
      entering = false;
      FocusScope.of(context).unfocus();
    } catch (_) {
      if (mounted && id == attempt) offline = true;
    } finally {
      if (mounted && id == attempt) setState(() => looking = false);
    }
  }

  void resetBuyer({bool open = false}) {
    attempt++;
    widget.db.chooseWallet(null);
    setState(() {
      phone.clear();
      entering = open;
      offline = looking = missingWallet = false;
    });
  }

  void invite() {
    resetBuyer();
    FocusScope.of(context).unfocus();
    showWalletSignup(context, widget.db);
  }

  Widget buyer(Store db) {
    if (db.wallet != null) {
      return ListTile(
        contentPadding: EdgeInsets.zero,
        leading: Icon(
          Icons.account_balance_wallet_outlined,
          color: context.accent,
        ),
        title: Text(
          db.delegatedBuyer ? 'Compra autorizada' : 'Wallet vinculada',
        ),
        subtitle: Text(
          db.delegatedBuyer
              ? 'Efectivo con internet. El titular recibe el ticket y los puntos al pagar.'
              : 'El ticket llegará a Cobrario Wallet',
        ),
        trailing: IconButton(
          tooltip: 'Quitar Wallet',
          icon: const Icon(Icons.close),
          onPressed: resetBuyer,
        ),
      );
    }
    if (!entering) {
      return Row(
        children: [
          Expanded(
            child: TextButton.icon(
              onPressed: () => resetBuyer(open: true),
              icon: const Icon(Icons.account_balance_wallet_outlined, size: 19),
              label: const Text('Asignar por celular'),
            ),
          ),
          Text('Opcional', style: Theme.of(context).textTheme.bodySmall),
          if (widget.db.pos == null)
            IconButton(
              tooltip: 'Registro en Cobrario Wallet',
              icon: const Icon(Icons.qr_code),
              onPressed: invite,
            ),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: TextField(
                key: const Key('wallet-phone'),
                controller: phone,
                keyboardType: TextInputType.phone,
                obscureText: true,
                autofocus: true,
                autocorrect: false,
                enableSuggestions: false,
                autofillHints: null,
                maxLength: 24,
                decoration: const InputDecoration(
                  labelText: 'Celular de Wallet',
                  counterText: '',
                  hintText: '10 dígitos',
                ),
                onChanged: lookupBuyer,
              ),
            ),
            TextButton(onPressed: resetBuyer, child: const Text('Omitir')),
          ],
        ),
        if (looking)
          const Text('Buscando Cobrario Wallet…')
        else if (offline)
          TextButton(
            onPressed: () => lookupBuyer(phone.text),
            child: const Text('Wallet sin conexión · Reintentar'),
          )
        else if (missingWallet) ...[
          const Text('Sin Wallet vinculada. Revisa el número o pulsa Omitir.'),
          if (widget.db.pos == null)
            TextButton.icon(
              onPressed: invite,
              icon: const Icon(Icons.qr_code),
              label: const Text('Crear Cobrario Wallet'),
            ),
        ] else if (invalidPhone)
          const Text('Completa el número o pulsa Omitir.')
        else
          const Text(
            'Solo se usa para enviar el ticket. La caja no guarda el número.',
            style: TextStyle(fontSize: 13),
          ),
      ],
    );
  }

  @override
  void dispose() {
    phone.dispose();
    cash.dispose();
    for (final c in inputs.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> submit(PaymentDraft draft) async {
    if (confirmed ||
        checkingTerminal ||
        blocked ||
        draft.issue != null ||
        widget.till.cart.isEmpty) {
      return;
    }
    if (widget.till.local) {
      // The host will confirm the sale. The sheet only collects the cash.
      if (draft.method != 'Efectivo' || widget.till.pc == null) return;
      confirmed = true;
      Navigator.pop(context, <String, dynamic>{'received': draft.received});
      return;
    }
    FocusScope.of(context).unfocus();
    final db = widget.db;
    try {
      if (db.delegatedBuyer && (draft.method != 'Efectivo' || db.usesRetail)) {
        throw StateError(
          'Compra autorizada solo en efectivo y sin envases ni paquetes.',
        );
      }
      db.checkCheckout(
        draft.applied,
        draft.received,
        paymentRef: draft.method == 'Tarjeta' ? '0' * 54 : null,
      );
    } on StateError catch (e) {
      setState(() => failure = e.message);
      return;
    }
    setState(() {
      confirmed = true;
      failure = null;
    });
    String? paymentRef;
    if (draft.electronic > 0 && card != 'demo') {
      try {
        if (!integrated ||
            draft.electronic != draft.applied['Tarjeta'] ||
            draft.change != 0 ||
            db.usesRetail) {
          throw StateError('Método no disponible.');
        }
        paymentRef = await terminal(draft);
        if (!mounted) return;
      } catch (e) {
        if (mounted) {
          setState(() {
            confirmed = false;
            failure = e is StateError
                ? e.message
                : 'Revisa la conexión y consulta el estado de la misma orden.';
          });
        }
        return;
      }
    } else if (draft.electronic > 0) {
      final accepted = await showPointSheet<bool>(
        context,
        builder: (_) => SimulatedCharge(db, draft.applied),
      );
      if (!mounted) return;
      if (accepted != true) {
        setState(() => confirmed = false);
        return;
      }
    }
    if (db.delegatedBuyer ||
        db.usesRetail ||
        db.sharedRegister && db.discounts.isNotEmpty) {
      final authorization = db.delegatedBuyer ? db.wallet!['token'] : null;
      try {
        if (db.discounts.isNotEmpty &&
            !await confirmOperator(
              context,
              db,
              'Autorizar venta con descuento',
            )) {
          return;
        }
        if (!mounted) return;
        if (authorization != null && db.wallet?['token'] != authorization) {
          throw StateError('La autorización cambió. Pide un QR nuevo.');
        }
        final ticket = db.delegatedBuyer
            ? await db.pos!.delegatedCash(draft.received)
            : db.usesRetail
            ? await db.pos!.retailCash(draft.received, containers: containers)
            : await db.pos!.chargeDiscount(
                draft.applied,
                draft.received,
                paymentRef: paymentRef,
              );
        if (mounted && ModalRoute.isCurrentOf(context) == true) {
          await showSheetForm<void>(
            context,
            title: 'Venta confirmada',
            builder: (ctx, refresh) => [
              Text("Ticket #${ticket['id']} · ${money(ticket['total'])}"),
              if (ticket['containers'] != null) ...[
                counterMetric('Depósito recibido', ticket['depositTotal']),
                counterMetric(
                  'Cobro total',
                  ticket['total'] + ticket['depositTotal'],
                ),
                const Text('Entrega el ticket para recuperar el depósito.'),
              ],
              if (draft.change > 0)
                Text(
                  'Cambio ${money(draft.change)}',
                  style: bold(22, ctx.success),
                ),
              counterGap,
              printerControl(db, sale: ticket, fresh: true),
              counterGap,
              FilledButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Listo'),
              ),
            ],
          );
        }
        if (mounted) {
          final route = ModalRoute.of<RecordMap>(context);
          if (route?.isCurrent == true) {
            Navigator.pop(context, ticket);
          } else if (route != null && route.isActive) {
            Navigator.of(context).removeRoute(route, ticket);
          }
        }
      } catch (e) {
        if (!mounted) return;
        if (db.pos!.counterDraft != null) {
          Navigator.of(context).popUntil((r) => r.isFirst);
        } else {
          // Never offer an ordinary cash retry after a rejected QR.
          needBuyerCode = authorization != null && !db.delegatedBuyer;
          setState(() => failure = counterError(e));
        }
      } finally {
        if (mounted) setState(() => confirmed = false);
      }
      return;
    }
    try {
      final backup = db.pos == null ? null : jsonEncode(db.state);
      final cart = Map<int, int>.of(db.cart);
      final discounts = Map<int, int>.of(db.discounts);
      final wallet = db.wallet;
      final ticket = db.sell(
        draft.method,
        draft.received,
        payments: draft.applied,
        paymentRef: paymentRef,
      );
      if (backup != null && !await db.save()) {
        db.state
          ..clear()
          ..addAll(jsonDecode(backup) as RecordMap);
        db.cart.addAll(cart);
        db.discounts.addAll(discounts);
        db.chooseWallet(wallet);
        throw StateError(
          paymentRef == null
              ? 'No se pudo guardar. Libera espacio y confirma de nuevo sin recibir más dinero.'
              : 'La terminal aprobó el pago, pero falta guardar la venta. Libera espacio y consulta la misma orden. No vuelvas a cobrar.',
        );
      }
      if (mounted) {
        // Never pop a biometric lock presented while storage was busy.
        final sheet = ModalRoute.of<RecordMap>(context);
        if (sheet?.isCurrent == true) {
          Navigator.pop(context, ticket);
        } else if (sheet != null && sheet.isActive) {
          Navigator.of(context).removeRoute(sheet, ticket);
        }
      }
    } on StateError catch (error) {
      if (!mounted) return;
      setState(() {
        confirmed = false;
        failure = error.message;
      });
    }
  }

  Future<void> reserve(PaymentDraft draft) async {
    if (confirmed) return;
    FocusScope.of(context).unfocus();
    setState(() => confirmed = true);
    final order = await startLayaway(context, widget.db, draft.cash);
    if (!mounted) return;
    if (order == null) {
      setState(() => confirmed = false);
    } else {
      Navigator.pop(context, <String, dynamic>{'layaway': order});
    }
  }

  Future<void> sellOnCredit(PaymentDraft draft) async {
    if (confirmed || widget.till.local) return;
    final db = widget.db;
    if (db.wallet != null || phone.text.trim().isNotEmpty) {
      setState(
        () => failure = 'Quita la Wallet del ticket. El fiado se vincula desde la cuenta del cliente.',
      );
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      confirmed = true;
      failure = null;
    });
    final initial = cash.text.trim().isEmpty ? 0 : draft.cash;
    final sale = await Navigator.push<RecordMap>(
      context,
      MaterialPageRoute(builder: (_) => CreditBook(db, cash: initial)),
    );
    if (!mounted) return;
    if (sale == null) {
      setState(() => confirmed = false);
    } else {
      final route = ModalRoute.of<RecordMap>(context);
      if (route?.isCurrent == true) {
        Navigator.pop(context, sale);
      } else if (route != null && route.isActive) {
        Navigator.of(context).removeRoute(route, sale);
      }
    }
  }

  Future<void> alternative({bool prepared = false}) async {
    final db = widget.db;
    if (confirmed ||
        widget.till.local ||
        !db.continuity ||
        checkingTerminal ||
        terminalAttempt != null) {
      return;
    }
    if (cash.text.trim().isNotEmpty) {
      setState(
        () => failure = 'Borra el efectivo recibido. Esta opción cubre el total de la venta.',
      );
      return;
    }
    if (prepared &&
        (db.wallet != null ||
            db.discounts.isNotEmpty ||
            phone.text.trim().isNotEmpty)) {
      setState(
        () => failure =
            'El cupo reservado se usa sin Wallet ni descuentos manuales.',
      );
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      confirmed = true;
      failure = null;
    });
    try {
      final result = prepared
          ? await Navigator.push<RecordMap>(
              context,
              MaterialPageRoute(
                builder: (_) => ReservedSales(db, checkout: true),
              ),
            )
          : await collectExternal(context, db);
      if (!mounted || result == null) return;
      final route = ModalRoute.of<RecordMap>(context);
      if (route?.isCurrent == true) {
        Navigator.pop(context, result);
      } else if (route != null && route.isActive) {
        Navigator.of(context).removeRoute(route, result);
      }
    } catch (e) {
      if (!mounted) return;
      if (db.pos!.counterDraft != null) {
        Navigator.of(context).popUntil((r) => r.isFirst);
      } else {
        failure = e is PosFailure && e.status == 409
            ? 'Revisa el ticket y comprueba que la referencia no esté ya registrada. No vuelvas a cobrar.'
            : counterError(e);
      }
    } finally {
      if (mounted) setState(() => confirmed = false);
    }
  }

  Widget amountField(PaymentDraft draft, String tender) {
    final split = method == 'Mixto';
    final controller = split ? inputs[tender]! : cash;
    final rest = draft.restFor(tender);
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: TextField(
        key: ValueKey('$method-$tender'),
        controller: controller,
        keyboardType: const TextInputType.numberWithOptions(decimal: true),
        textInputAction:
            split && tender != (integrated ? 'Tarjeta' : methods.last)
            ? TextInputAction.next
            : TextInputAction.done,
        onChanged: (_) => setState(() => failure = null),
        decoration: InputDecoration(
          labelText: split
              ? tender == 'Transferencia'
                    ? 'Transferencia SPEI'
                    : tender
              : 'Efectivo recibido',
          hintText: split ? '0.00' : 'Exacto · ${money(draft.total)}',
          floatingLabelBehavior: FloatingLabelBehavior.always,
          prefixIcon: split ? Icon(tenderIcons[tender], size: 21) : null,
          prefixText: split ? r'$ ' : null,
          errorText: draft.errors.contains(tender) ? 'Revisa el importe' : null,
          suffixIcon:
              split &&
                  rest > 0 &&
                  rest < draft.total &&
                  draft.amounts[tender] == null &&
                  draft.errors.isEmpty
              ? TextButton(
                  onPressed: () {
                    FocusScope.of(context).unfocus();
                    setState(() {
                      failure = null;
                      controller.text = (rest / 100).toStringAsFixed(2);
                    });
                  },
                  child: const Text('Resto'),
                )
              : null,
        ),
      ),
    );
  }

  Widget bills(PaymentDraft draft) {
    final amount = draft.total;
    final compact = MediaQuery.sizeOf(context).width < 355;
    final suggestions = <int>{
      for (final step in [5000, 10000, 20000, 50000, 100000])
        (amount ~/ step + 1) * step,
    }.take(3);
    return Wrap(
      spacing: 6,
      children: [
        for (final value in [amount, ...suggestions])
          ActionChip(
            labelPadding: compact
                ? const EdgeInsets.symmetric(horizontal: 3)
                : null,
            label: Text(value == amount ? 'Exacto' : '\$${value ~/ 100}'),
            onPressed: () {
              FocusScope.of(context).unfocus();
              setState(() {
                failure = null;
                cash.text = value == amount
                    ? ''
                    : (value / 100).toStringAsFixed(2);
              });
            },
          ),
      ],
    );
  }

  void selectTender(PaymentDraft draft, String next) {
    FocusScope.of(context).unfocus();
    setState(() {
      if (method == 'Efectivo' &&
          next == 'Mixto' &&
          draft.cash > 0 &&
          draft.change < 0) {
        inputs['Efectivo']!.text = cash.text;
        if (integrated) {
          inputs['Tarjeta']!.text = (-draft.change / 100).toStringAsFixed(2);
        }
      }
      method = next;
      failure = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final till = widget.till, db = widget.db, items = till.lines;
    if (needBuyerCode) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(failure ?? 'Escanea un QR nuevo.', style: context.note),
          FilledButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Volver al ticket'),
          ),
        ],
      );
    }
    final deposit = containerTotal(containers ?? []);
    final amount = total(items) + deposit, discount = savings(items);
    final draft = PaymentDraft(amount, method, {
      if (method == 'Efectivo') 'Efectivo': cash.text,
      if (method == 'Mixto')
        for (final e in inputs.entries) e.key: e.value.text,
    });
    final resume =
        !till.local &&
        terminalAttempt != null &&
        terminalAttempt == db.pos?.terminalDraft?['attempt'] &&
        terminalBasket == jsonEncode([amount, db.pos!.terminalLines]);
    final missing = till.cart.entries.where((e) {
      final product = till.find(e.key);
      final int held = resume ? product['ownTerminalHeld'] ?? 0 : 0;
      return e.value > till.available(product) + held;
    }).firstOrNull;
    final warning = !till.open
        ? 'Abre la caja para cobrar.'
        : !till.local && db.pos?.recoveryIssue != null
        ? db.pos!.recoveryIssue
        : missing != null
        ? "Revisa el stock de ${till.find(missing.key)['name']} antes de cobrar."
        : card != 'demo' &&
              method != 'Efectivo' &&
              !(integrated && (method == 'Tarjeta' || method == 'Mixto'))
        ? 'Método no disponible en este entorno.'
        : integrated && method == 'Mixto' && draft.change > 0
        ? 'Divide el total exacto entre efectivo y tarjeta.'
        : failure ?? draft.issue;
    final instruction = switch (method) {
      'Tarjeta' =>
        card == 'sandbox'
            ? 'Terminal virtual de Mercado Pago · Sin cargos reales'
            : 'Mercado Pago Point · ${till.name}',
      'Transferencia' => 'La venta se completa al confirmar el depósito.',
      'NFC' => 'Cobra sin contacto desde este celular.',
      'Mixto' => 'Escribe una parte y usa Resto para completar el total.',
      _ => '',
    };
    final submitText = switch (method) {
      'Tarjeta' => 'Enviar a terminal',
      'Mixto' when integrated && draft.electronic > 0 =>
        'Cobrar ${money(draft.electronic)} con tarjeta',
      'NFC' => 'Cobrar con NFC',
      'Transferencia' => 'Verificar transferencia',
      _ => 'Confirmar cobro',
    };
    final disabled =
        confirmed ||
        checkingTerminal ||
        (method != 'Efectivo' && unavailable) ||
        invalidPhone ||
        looking ||
        offline ||
        (warning != null && warning != failure) ||
        till.cart.isEmpty;
    final pending = recovery;
    if (checkingTerminal) {
      return const PointSheet(
        title: 'Revisando cobros',
        children: [
          LinearProgressIndicator(),
          Text('Consultando si tienes un cobro pendiente…'),
        ],
      );
    }
    if (confirmed &&
        method != 'Efectivo' &&
        terminalAttempt == null &&
        integrated) {
      return const PopScope(
        canPop: false,
        child: PointSheet(
          title: 'Preparando el cobro',
          canClose: false,
          children: [
            LinearProgressIndicator(),
            Text('Guardando el ticket y verificando la caja…'),
          ],
        ),
      );
    }
    if (blocked) {
      final saved = db.pos!.terminalDraft;
      return PointSheet(
        title: 'Cobro sin confirmar',
        canClose: !confirmed,
        footer: FilledButton(
          onPressed: confirmed ? null : restoreTerminal,
          child: const Text('Volver a consultar'),
        ),
        children: [
          if (saved != null) ...[
            Text(money(saved['amount']), style: bold(30, context.accent)),
            Text(date(saved['created'])),
            if (saved['order'] != null) Text("Orden ${saved['order']}"),
            SelectableText("Intento ${saved['attempt']}"),
            const SizedBox(height: 12),
          ],
          Text(
            failure ??
                (noOpenOrder
                    ? 'No aparece una orden activa. Verifica el movimiento en la terminal y busca el ticket en Historial.'
                    : 'No pudimos verificar la orden. Comprueba la conexión y vuelve a consultar.'),
          ),
          const SizedBox(height: 10),
          Text(
            'No cobres de nuevo ni entregues los productos sin verificar el pago.',
            style: bold(14, context.warning),
          ),
          if (noOpenOrder)
            OutlinedButton(
              onPressed: confirmed ? null : reconcileTerminal,
              child: const Text('Revisar conciliación'),
            ),
        ],
      );
    }
    if (pending != null && terminalAttempt == null) {
      final names = {for (final p in db.products) p['id']: p['name']};
      return PointSheet(
        title: 'Cobro pendiente',
        children: [
          Text(money(pending['amount']), style: bold(30, context.accent)),
          Text("Terminal · ${date(pending['created'])}"),
          const SizedBox(height: 12),
          if (pending['sold'] == true)
            const Text(
              'La venta ya está en este dispositivo. Sincroniza la caja antes de volver a cobrar.',
            )
          else ...[
            const Text(
              'Vuelve a armar el ticket anterior en este orden y con los mismos precios. Revisa la orden antes de cobrar otra vez.',
            ),
            for (final line in rows(pending['lines']))
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  "${displayQty(line, line['qty'])} × ${names[line['id']] ?? 'Producto #${line['id']}'} · ${money(line['price'])}${measured(line) ? perUnit(line) : ' c/u'}",
                ),
              ),
          ],
          OutlinedButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Volver al ticket'),
          ),
        ],
      );
    }
    if (terminalAttempt != null) {
      return PopScope(
        canPop: !confirmed,
        child: PointSheet(
          title: card == 'live'
              ? 'Mercado Pago Point'
              : 'Terminal virtual de Mercado Pago',
          canClose: !confirmed,
          footer: FilledButton(
            onPressed: disabled ? null : () => submit(draft),
            child: Text(confirmed ? 'Consultando estado…' : 'Consultar estado'),
          ),
          children: [
            Text(money(amount), style: bold(32, context.accent)),
            if (method == 'Mixto')
              Text(
                'Efectivo ${money(draft.cash)} · Tarjeta ${money(draft.electronic)}',
              ),
            if (card != 'live')
              const Text('Pago de prueba · Sin cargos reales'),
            if (order != null) Text('Orden $order'),
            if (pending != null) ...[
              Text(date(pending['created'])),
              Text(
                pending['state'] == 'approved'
                    ? 'El cobro fue aprobado. Consulta la misma orden para terminar el ticket sin repetir el cobro.'
                    : 'Recuperamos un cobro pendiente para este ticket. Consulta la misma orden antes de continuar.',
              ),
            ],
            const SizedBox(height: 14),
            if (confirmed) ...[
              const LinearProgressIndicator(),
              const SizedBox(height: 12),
              Semantics(
                liveRegion: true,
                child: const Text(
                  'Esperando a Mercado Pago. Puede tardar más de un minuto. '
                  'Mantén esta ventana abierta y evita repetir el cobro.',
                ),
              ),
            ] else if (warning != null)
              Semantics(
                liveRegion: true,
                child: Text(warning, style: bold(14, context.warning)),
              ),
          ],
        ),
      );
    }
    // Keep the change beside confirmation unless it would crowd out the
    // amount field. Validation messages can include long product names.
    if (!till.local && db.hasContainers && containers == null) {
      return ContainerCheckout(
        db,
        (entries) => setState(() => containers = entries),
      );
    }
    final showCredit =
        !till.local &&
        db.pos != null &&
        !db.delegatedBuyer &&
        !db.hasContainers &&
        db.can('credit') &&
        db.can('sell') &&
        method == 'Efectivo';
    final canStartCredit =
        showCredit &&
        !confirmed &&
        !unavailable &&
        db.pos?.recoveryIssue == null &&
        till.open &&
        missing == null &&
        !looking &&
        !invalidPhone &&
        amount > 0 &&
        draft.errors.isEmpty;
    final creditRest =
        canStartCredit &&
        draft.cash > 0 &&
        draft.change < 0 &&
        db.wallet == null &&
        phone.text.trim().isEmpty;
    final pinSummary =
        missing == null &&
        failure == null &&
        MediaQuery.textScalerOf(context).scale(14) <= 19 &&
        MediaQuery.sizeOf(context).height -
                MediaQuery.viewInsetsOf(context).bottom >=
            360;
    final summary = <Widget>[
      if (method == 'Efectivo' &&
          draft.cash > 0 &&
          draft.change < 0 &&
          missing == null &&
          failure == null &&
          till.open)
        Row(
          children: [
            Expanded(
              child: Text(
                'Faltan ${money(-draft.change)}',
                style: TextStyle(
                  color: context.warning,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
            if (!db.delegatedBuyer &&
                (card == 'demo' ||
                    integrated && !unavailable && !db.usesRetail))
              TextButton(
                onPressed: () => selectTender(draft, 'Mixto'),
                child: Text(integrated ? 'Resto en tarjeta' : 'Combinar'),
              ),
          ],
        )
      else if (warning != null)
        Semantics(
          liveRegion: true,
          child: Text(
            warning,
            style: TextStyle(
              color: context.warning,
              fontWeight: FontWeight.w600,
            ),
          ),
        )
      else if (draft.cash > 0)
        Text('Cambio ${money(draft.change)}', style: bold(18, context.success)),
    ];
    return PopScope(
      canPop: !confirmed,
      child: PointSheet(
        title: 'Total a cobrar',
        closeTooltip: 'Volver al ticket',
        canClose: !confirmed,
        footer: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (pinSummary && summary.isNotEmpty) ...[
              ...summary,
              const SizedBox(height: 8),
            ],
            if (creditRest)
              FilledButton(
                onPressed: () => sellOnCredit(draft),
                child: Text('Fiar el resto · ${money(-draft.change)}'),
              )
            else
              FilledButton(
                onPressed: disabled ? null : () => submit(draft),
                child: Text(confirmed ? 'Confirmando cobro…' : submitText),
              ),
          ],
        ),
        children: [
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 12,
            children: [
              Text(
                money(amount),
                style: TextStyle(
                  color: context.accent,
                  fontSize: 32,
                  fontWeight: FontWeight.w700,
                ),
              ),
              if (!till.local &&
                  db.discounts.isEmpty &&
                  !db.usesRetail &&
                  !db.delegatedBuyer)
                TextButton(
                  onPressed:
                      confirmed ||
                          db.pos?.recoveryIssue != null ||
                          !till.open ||
                          missing != null ||
                          looking ||
                          invalidPhone ||
                          amount < 2
                      ? null
                      : () => reserve(draft),
                  child: const Text('Apartar'),
                ),
              if (showCredit)
                TextButton.icon(
                  onPressed: canStartCredit ? () => sellOnCredit(draft) : null,
                  icon: const Icon(Icons.menu_book_outlined, size: 19),
                  label: const Text('Vender fiado'),
                ),
            ],
          ),
          if (containers != null) ...[
            counterMetric('Mercancía', total(items)),
            counterMetric('Depósito en efectivo', deposit),
            TextButton(
              onPressed: confirmed
                  ? null
                  : () => setState(() {
                      containers = null;
                      cash.clear();
                    }),
              child: const Text('Editar envases'),
            ),
          ],
          if (discount > 0)
            Text(
              'Ahorro aplicado · ${money(discount)}',
              style: TextStyle(
                color: context.success,
                fontWeight: FontWeight.w600,
              ),
            ),
          if (!till.local && db.pos?.recoveredCart == true)
            Text(
              'Ticket recuperado de este dispositivo. Revisa los precios y las existencias. Comprueba si ya recibiste dinero y vuelve a vincular la Wallet si corresponde.',
              style: bold(14, context.warning),
            ),
          if (!till.local && (db.hasContainers || db.packs.isNotEmpty)) ...[
            Text(
              'Venta con internet, sin puntos ni terminal integrada.',
              style: context.note,
            ),
            if (db.wallet != null)
              TextButton(
                onPressed: confirmed
                    ? null
                    : () => setState(() => db.chooseWallet(null)),
                child: const Text('Quitar Wallet'),
              ),
          ] else if (!till.local)
            ValueListenableBuilder(
              valueListenable: db.walletUpdates,
              builder: (_, _, _) {
                if (db.wallet == null || !db.rewards['enabled']) {
                  return buyer(db);
                }
                final points = amount ~/ (db.rewards['step'] as int);
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    buyer(db),
                    if (points > 0)
                      Text(
                        '${rewardPoints(points)} en esta compra',
                        style: TextStyle(
                          fontWeight: FontWeight.w600,
                          color: context.accent,
                        ),
                      ),
                  ],
                );
              },
            ),
          const SizedBox(height: 6),
          if (unavailable)
            Text(
              'Sin conexión con la terminal. Solo cobra en efectivo si este ticket no se envió a otra terminal.',
              style: bold(14, context.warning),
            ),
          TenderPicker(
            method,
            (next) => selectTender(draft, next),
            options: !till.local && (db.usesRetail || db.delegatedBuyer)
                ? const ['Efectivo']
                : card == 'demo'
                ? null
                : integrated && !unavailable
                ? const ['Efectivo', 'Tarjeta', 'Mixto']
                : const ['Efectivo'],
          ),
          if (method == 'Efectivo') ...[
            amountField(draft, method),
            const SizedBox(height: 6),
            bills(draft),
            if (!till.local &&
                db.continuity &&
                !db.delegatedBuyer &&
                db.can('sell') &&
                !db.hasContainers) ...[
              const SizedBox(height: 6),
              OutlinedButton.icon(
                onPressed:
                    confirmed ||
                        unavailable ||
                        db.pos?.recoveryIssue != null ||
                        !till.open ||
                        missing != null ||
                        looking ||
                        invalidPhone ||
                        offline ||
                        amount < 1
                    ? null
                    : () => alternative(),
                icon: const Icon(Icons.account_balance_outlined),
                label: const Text('Transferencia o terminal externa'),
              ),
              if (db.isOwner &&
                  db.pos!.preparedCredit.isNotEmpty &&
                  !db.usesRetail)
                OutlinedButton.icon(
                  onPressed:
                      confirmed ||
                          db.pos?.recoveryIssue != null ||
                          !till.open ||
                          missing != null ||
                          looking ||
                          invalidPhone ||
                          amount < 1
                      ? null
                      : () => alternative(prepared: true),
                  icon: const Icon(Icons.offline_pin_outlined),
                  label: const Text('Usar cupo sin conexión'),
                ),
            ],
          ] else ...[
            const SizedBox(height: 14),
            Text(instruction, style: TextStyle(color: context.muted)),
            if (method == 'Mixto')
              for (final m
                  in integrated ? const ['Efectivo', 'Tarjeta'] : methods)
                amountField(draft, m),
          ],
          if (!pinSummary) ...summary,
          const SizedBox(height: 8),
          Text(
            card == 'disabled' || card == 'live'
                ? till.name
                : 'Cobro simulado · ${till.name}',
            style: context.small,
          ),
        ],
      ),
    );
  }
}
