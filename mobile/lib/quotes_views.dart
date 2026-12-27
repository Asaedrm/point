import 'package:material_ui/material_ui.dart';
import 'package:pdf/pdf.dart';
import 'package:printing/printing.dart';

import 'quotes.dart';
import 'quotes_pdf.dart';
import 'store.dart';
import 'theme.dart';

const _space = SizedBox(height: 14);

Future<T?> _sheet<T>(BuildContext context, Widget child) =>
    showModalBottomSheet<T>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: SingleChildScrollView(
          padding: EdgeInsets.fromLTRB(
            20,
            0,
            20,
            18 + MediaQuery.viewInsetsOf(ctx).bottom,
          ),
          child: child,
        ),
      ),
    );

Widget _pair(String label, String amount, {bool strong = false}) => Builder(
  builder: (context) => Wrap(
    alignment: WrapAlignment.spaceBetween,
    spacing: 8,
    crossAxisAlignment: WrapCrossAlignment.center,
    children: [
      Text(label, style: strong ? bold(18) : context.note),
      Text(amount, style: strong ? bold(21, context.accent) : bold(15)),
    ],
  ),
);

Widget _item(RecordMap initial, {RecordMap? current, bool comparing = false}) {
  final item = comparing ? current : initial;
  final changedPrice = item != null && initial['price'] != item['price'];
  final changedDeal = item != null && initial['promotion'] != item['promotion'];
  return Builder(
    builder: (context) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(item?['name'] ?? initial['name'], style: bold(15)),
          if (item == null)
            Text(
              "Sin existencias · Se omiten ${initial['qty']} uds.",
              style: context.alertText,
            )
          else ...[
            _pair(
              "${item['qty']} × ${money(item['price'])}",
              money(item['total']),
            ),
            if (initial['qty'] != item['qty'])
              Text(
                "Solo hay ${item['qty']} de ${initial['qty']} uds.",
                style: context.alertText,
              ),
            if (changedPrice)
              Text(
                "Antes ${money(initial['price'])} por unidad",
                style: context.alertText,
              ),
            if (item['promotion'] != null)
              Text(
                item['promotion'],
                style: changedDeal
                    ? context.alertText
                    : bold(14, context.accent),
              )
            else if (changedDeal)
              Text('Ya no aplica la promoción.', style: context.alertText),
          ],
        ],
      ),
    ),
  );
}

Future<bool> repeatSale(
  BuildContext context,
  Store db,
  RecordMap sale, {
  required VoidCallback save,
}) => _load(context, db, sale, save, repeat: true);

Future<bool> _load(
  BuildContext context,
  Store db,
  RecordMap source,
  VoidCallback save, {
  bool repeat = false,
}) async {
  final review = db.reviewCart(source, repeat: repeat);
  final byId = {for (final item in review.current) item['id']: item};
  final String? blocked = review.original.isEmpty
      ? 'Se devolvieron todos los productos del ticket.'
      : review.current.isEmpty
      ? 'No hay unidades disponibles para esta venta.'
      : review.alreadyLoaded
      ? 'El ticket actual ya contiene estos productos. Revísalo en Vender.'
      : !review.hasActive && db.wallet != null
      ? 'Quita la Wallet actual en Vender antes de continuar.'
      : null;
  final heading = repeat
      ? "Repetir venta #${source['id']}"
      : "Cotización C${source['id']}";
  String? error;
  bool accepted = false;
  return await _sheet<bool>(
        context,
        StatefulBuilder(
          builder: (ctx, refresh) => Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(heading, style: bold(22)),
              Text(
                repeat
                    ? 'Solo se copian productos sin devolver. La nueva venta empieza sin Wallet.'
                    : review.template
                    ? '${review.status}. Se usará como plantilla con precios de hoy.'
                    : 'Precios y existencias de hoy. El cobro se hace en Vender.',
                style: context.note,
              ),
              if (review.changed) ...[
                _space,
                Text(
                  'Revisa los cambios de precio, promoción o existencias.',
                  style: context.alertText,
                ),
              ],
              const Divider(height: 24),
              for (final item in review.original)
                _item(item, comparing: true, current: byId[item['id']]),
              const Divider(height: 24),
              if (review.changed)
                _pair(
                  repeat ? 'Total sin devoluciones' : 'Total cotizado',
                  money(total(review.original)),
                ),
              _pair('Total actual', money(total(review.current)), strong: true),
              _space,
              if (blocked != null)
                Text(blocked, style: context.alertText)
              else ...[
                if (review.hasActive) ...[
                  Text(
                    'Se pausará el ticket actual para que puedas retomarlo después.',
                    style: context.alertText,
                  ),
                  _space,
                ],
                if (error != null) Text(error!, style: context.alertText),
                FilledButton(
                  onPressed: () {
                    if (accepted) return;
                    try {
                      db.loadCart(
                        review,
                        acceptChanges: review.changed,
                        asTemplate: review.template,
                        pauseActive: review.hasActive,
                      );
                      accepted = true;
                      save();
                      Navigator.pop(ctx, true);
                    } on StateError catch (e) {
                      refresh(() => error = e.message);
                    }
                  },
                  child: Text(
                    review.hasActive
                        ? 'Pausar y cargar'
                        : review.template
                        ? 'Confirmar plantilla'
                        : review.changed
                        ? 'Aceptar cambios y cargar'
                        : 'Cargar en Vender',
                  ),
                ),
              ],
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Cancelar'),
              ),
            ],
          ),
        ),
      ) ??
      false;
}

Future<RecordMap?> createQuote(
  BuildContext context,
  Store db,
  VoidCallback save,
) async {
  final items = db.quoteItems;
  final discount = savings(items);
  int days = 7;
  bool issued = false;
  String? error;
  final document = await _sheet<RecordMap>(
    context,
    StatefulBuilder(
      builder: (ctx, refresh) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Nueva cotización', style: bold(22)),
          Text(db.shop['name'], style: context.note),
          const Divider(height: 22),
          for (final item in items) _item(item),
          const Divider(height: 22),
          if (discount > 0) _pair('Ahorro', money(discount)),
          _pair('Total', money(total(items)), strong: true),
          _space,
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Vigencia', style: bold(15)),
                    Text(
                      'Hasta el ${quoteDate(afterDays(days).millisecondsSinceEpoch)}',
                      style: context.note,
                    ),
                  ],
                ),
              ),
              DropdownButton<int>(
                value: days,
                menuMaxHeight: 270,
                onChanged: (n) => refresh(() => days = n ?? days),
                items: [
                  for (int i = 1; i <= 30; i++)
                    DropdownMenuItem(
                      value: i,
                      child: Text(i == 1 ? '1 día' : '$i días'),
                    ),
                ],
              ),
            ],
          ),
          _space,
          Text(
            'Al guardar se vacía el ticket sin cobrar ni reservar productos. Puedes abrirlo en Más › Cotizaciones.',
            style: context.note,
          ),
          if (db.wallet != null)
            Text('Se desvinculará la Wallet actual.', style: context.alertText),
          if (error != null) Text(error!, style: context.alertText),
          _space,
          FilledButton(
            onPressed: () {
              if (issued) return;
              try {
                final result = db.issueQuote(days: days, reviewed: items);
                issued = true;
                save();
                Navigator.pop(ctx, result);
              } on StateError catch (e) {
                refresh(() => error = e.message);
              }
            },
            child: const Text('Guardar cotización'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
        ],
      ),
    ),
  );
  if (!context.mounted || document == null) return null;
  await _detail(context, db, document, save);
  return document;
}

Future<bool> _detail(
  BuildContext context,
  Store db,
  RecordMap doc,
  VoidCallback save,
) async {
  final id = "C${doc['id']}";
  final status = quoteStatus(doc);
  final discount = savings(rows(doc['lines']));
  bool busy = false;
  String? error;

  Future<void> export(BuildContext ctx, StateSetter refresh, bool share) async {
    if (busy) return;
    refresh(() {
      busy = true;
      error = null;
    });
    try {
      final pdf = await quotePdf(doc);
      if (!ctx.mounted) return;
      if (share) {
        final bounds = ctx.findRenderObject() as RenderBox;
        await Printing.sharePdf(
          bytes: pdf,
          filename: 'Cobrario-$id.pdf',
          bounds: bounds.localToGlobal(Offset.zero) & bounds.size,
        );
      } else {
        await Printing.layoutPdf(
          name: 'Cobrario · Cotización $id',
          format: PdfPageFormat.letter,
          dynamicLayout: false,
          onLayout: (_) async => pdf,
        );
      }
    } catch (_) {
      error = 'No se pudo abrir el PDF. Intenta de nuevo o usa la otra opción.';
    } finally {
      if (ctx.mounted) refresh(() => busy = false);
    }
  }

  return await _sheet<bool>(
        context,
        StatefulBuilder(
          builder: (ctx, refresh) => Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Cotización $id', style: bold(22)),
              Text(
                '$status · ${doc['shop']}',
                style: bold(
                  15,
                  status == 'Vencida' ? context.warning : context.accent,
                ),
              ),
              Text("Emitida el ${date(doc['at'])}", style: context.note),
              Text(
                "Válida hasta el ${quoteDate(doc['until'])}",
                style: context.note,
              ),
              if (doc['loaded'] != null)
                Text(
                  "Última carga · ${date(doc['loaded'])}",
                  style: context.note,
                ),
              _space,
              _pair('Total cotizado', money(doc['total']), strong: true),
              if (discount > 0) _pair('Ahorro incluido', money(discount)),
              _space,
              FilledButton.icon(
                onPressed: busy ? null : () => export(ctx, refresh, true),
                icon: const Icon(Icons.ios_share),
                label: const Text('Compartir PDF'),
              ),
              OutlinedButton.icon(
                onPressed: busy ? null : () => export(ctx, refresh, false),
                icon: const Icon(Icons.print_outlined),
                label: const Text('Imprimir'),
              ),
              if (busy) const LinearProgressIndicator(),
              if (error != null) Text(error!, style: context.alertText),
              TextButton.icon(
                onPressed: busy
                    ? null
                    : () async {
                        final loaded = await _load(ctx, db, doc, save);
                        if (ctx.mounted && loaded) Navigator.pop(ctx, true);
                      },
                icon: const Icon(Icons.shopping_cart_outlined),
                label: Text(
                  status == 'Vigente' ? 'Pasar a venta' : 'Usar como plantilla',
                ),
              ),
              Text(
                'Sin reserva de inventario. Al cargar se revisarán precios, promociones y existencias.',
                style: context.note,
              ),
              const Divider(height: 26),
              for (final item in rows(doc['lines'])) _item(item),
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Cerrar'),
              ),
            ],
          ),
        ),
      ) ??
      false;
}

class QuotesPage extends StatefulWidget {
  final Store db;
  final VoidCallback save, onLoad;
  const QuotesPage(
    this.db, {
    super.key,
    required this.save,
    required this.onLoad,
  });
  @override
  State<QuotesPage> createState() => _QuotesPageState();
}

class _QuotesPageState extends State<QuotesPage> {
  String query = '';
  final search = TextEditingController();

  @override
  void dispose() {
    search.dispose();
    super.dispose();
  }

  Future<void> open(RecordMap doc) async {
    FocusScope.of(context).unfocus();
    final loaded = await _detail(context, widget.db, doc, widget.save);
    if (!mounted) return;
    if (loaded) {
      Navigator.pop(context);
      widget.onLoad();
    } else {
      setState(() {});
    }
  }

  @override
  Widget build(BuildContext context) {
    final documents = widget.db.quotes
        .where(
          (q) =>
              query.isEmpty ||
              "c${q['id']}".contains(query) ||
              rows(
                q['lines'],
              ).any((l) => l['name'].toString().toLowerCase().contains(query)),
        )
        .toList();
    return Scaffold(
      appBar: AppBar(title: const Text('Cotizaciones')),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.all(16),
              child: TextField(
                controller: search,
                onChanged: (v) =>
                    setState(() => query = v.trim().toLowerCase()),
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  hintText: 'Folio o producto',
                  suffixIcon: search.text.isEmpty
                      ? null
                      : IconButton(
                          tooltip: 'Limpiar búsqueda',
                          icon: const Icon(Icons.close),
                          onPressed: () => setState(() {
                            query = '';
                            search.clear();
                          }),
                        ),
                ),
              ),
            ),
            Expanded(
              child: documents.isEmpty
                  ? Padding(
                      padding: const EdgeInsets.all(20),
                      child: Text(
                        query.isEmpty
                            ? 'Agrega productos en Vender y toca Cotizar para preparar tu primer PDF.'
                            : 'Sin coincidencias.',
                        style: context.note,
                      ),
                    )
                  : ListView.separated(
                      keyboardDismissBehavior:
                          ScrollViewKeyboardDismissBehavior.onDrag,
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                      itemCount: documents.length,
                      separatorBuilder: (_, _) => const Divider(height: 1),
                      itemBuilder: (ctx, i) {
                        final doc = documents[i], status = quoteStatus(doc);
                        return ListTile(
                          contentPadding: const EdgeInsets.symmetric(
                            vertical: 6,
                          ),
                          title: Text(
                            "C${doc['id']} · ${money(doc['total'])}",
                            style: bold(17),
                          ),
                          subtitle: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                "${quoteDate(doc['at'])} · ${rows(doc['lines']).map((l) => l['name']).join(', ')}",
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: context.note,
                              ),
                              Text(
                                status,
                                style: bold(
                                  14,
                                  status == 'Vencida'
                                      ? context.warning
                                      : status == 'Vigente'
                                      ? context.accent
                                      : context.muted,
                                ),
                              ),
                            ],
                          ),
                          trailing: const Icon(Icons.chevron_right),
                          onTap: () => open(doc),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}
