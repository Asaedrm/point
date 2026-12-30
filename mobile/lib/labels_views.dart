import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';

import 'stocktake_controls.dart';
import 'store.dart';
import 'team.dart';
import 'theme.dart';

bool printableCode(String code) =>
    RegExp(r'^[ -~]{1,40}$').hasMatch(code) && code.trim() == code;
bool wideLabel(String code) =>
    code.length > 22 && !RegExp(r'^[0-9]+$').hasMatch(code);

Future<Uint8List> labelsPdf(Store db, Map<int, int> copies) async {
  db.requirePermission('inventory');
  final total = copies.values.fold<int>(0, (a, b) => a + b);
  if (total < 1 || total > 500 || copies.values.any((n) => n < 1 || n > 100)) {
    throw StateError(
      'Selecciona hasta 100 copias por producto y 500 en total.',
    );
  }
  final items = <RecordMap>[];
  for (final entry in copies.entries) {
    final p = db.products.where((p) => p['id'] == entry.key).firstOrNull;
    if (p == null || !printableCode(p['code'])) {
      throw StateError('Revisa los códigos de los productos seleccionados.');
    }
    items.addAll(List.filled(entry.value, p));
  }
  final cols = items.any((p) => wideLabel(p['code'])) ? 1 : 2;
  final pdf = pw.Document(title: 'Etiquetas de barras', author: 'Cobrario');
  const mm = PdfPageFormat.mm;
  final w = 190 * mm / cols;
  pw.Widget sticker(RecordMap p) => pw.Container(
    width: w,
    height: 34 * mm,
    padding: const pw.EdgeInsets.symmetric(
      horizontal: 5 * mm,
      vertical: 3 * mm,
    ),
    decoration: pw.BoxDecoration(
      border: pw.Border.all(color: PdfColors.grey400, width: .35),
    ),
    child: pw.Column(
      mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
      children: [
        pw.Row(
          children: [
            pw.Expanded(
              child: pw.Text(
                (p['name'] as String).replaceAll(
                  RegExp(r'[^ -~\xA0-\xFF]'),
                  ' ',
                ),
                maxLines: 2,
                style: pw.TextStyle(
                  fontSize: 10,
                  fontWeight: pw.FontWeight.bold,
                ),
              ),
            ),
            pw.SizedBox(width: 7),
            pw.Text(
              "${money(p['price'])}${perUnit(p)}",
              style: pw.TextStyle(fontSize: 13, fontWeight: pw.FontWeight.bold),
            ),
          ],
        ),
        pw.BarcodeWidget(
          barcode: pw.Barcode.code128(),
          data: p['code'],
          width: w - 14 * mm,
          height: 13 * mm,
          drawText: false,
        ),
        pw.Text(
          p['code'],
          style: pw.TextStyle(font: pw.Font.courier(), fontSize: 9),
        ),
      ],
    ),
  );
  for (int start = 0; start < items.length; start += cols * 8) {
    final page = items.skip(start).take(cols * 8).toList();
    pdf.addPage(
      pw.Page(
        pageFormat: PdfPageFormat.a4,
        margin: const pw.EdgeInsets.all(10 * mm),
        build: (_) => pw.Column(
          children: [
            for (int i = 0; i < page.length; i += cols)
              pw.Row(children: page.skip(i).take(cols).map(sticker).toList()),
          ],
        ),
      ),
    );
  }
  return pdf.save();
}

class LabelsPage extends StatefulWidget {
  final Store db;
  const LabelsPage(this.db, {super.key});
  @override
  State<LabelsPage> createState() => _LabelsState();
}

class _LabelsState extends State<LabelsPage> {
  final copies = <int, int>{};
  String search = '';
  int get total => copies.values.fold(0, (a, b) => a + b);
  bool busy = false;
  void adjust(RecordMap p, int n) {
    final id = p['id'];
    if (n < 0 || n > 100 || total - (copies[id] ?? 0) + n > 500) {
      stockMessage(context, 'Hasta 100 por producto y 500 en total.');
      return;
    }
    setState(() {
      if (n == 0) {
        copies.remove(id);
      } else {
        copies[id] = n;
      }
    });
  }

  Future<void> preview() async {
    setState(() => busy = true);
    try {
      final bytes = await labelsPdf(widget.db, copies);
      if (!mounted) return;
      await Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(title: const Text('Vista previa')),
            body: SafeArea(
              child: PdfPreview(
                build: (_) => bytes,
                pdfFileName: 'etiquetas.pdf',
                canChangeOrientation: false,
                canChangePageFormat: false,
                canDebug: false,
                initialPageFormat: PdfPageFormat.a4,
              ),
            ),
          ),
        ),
      );
    } catch (e) {
      if (mounted) {
        stockMessage(context, 'No se pudo crear el PDF. Revisa los códigos.');
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.db.can('inventory')) {
      return Scaffold(appBar: AppBar(title: const Text('Acceso restringido')));
    }
    final products = widget.db.products
        .where((p) => inventoryMatch(p, search))
        .toList();
    final wide = widget.db.products.any(
      (p) => copies.containsKey(p['id']) && wideLabel(p['code']),
    );
    return Scaffold(
      appBar: AppBar(title: const Text('Etiquetas de barras')),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 4),
              child: TextField(
                onChanged: (v) => setState(() => search = v),
                decoration: const InputDecoration(
                  hintText: 'Nombre o código',
                  prefixIcon: Icon(Icons.search),
                ),
              ),
            ),
            Expanded(
              child: products.isEmpty
                  ? const Center(child: Text('Sin coincidencias'))
                  : ListView.separated(
                      keyboardDismissBehavior:
                          ScrollViewKeyboardDismissBehavior.onDrag,
                      itemCount: products.length,
                      separatorBuilder: (_, _) => const Divider(height: 1),
                      itemBuilder: (_, i) {
                        final p = products[i];
                        final count = copies[p['id']] ?? 0;
                        final valid = printableCode(p['code']);
                        final details = Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(p['name'], style: bold(15)),
                            Text(
                              "${p['code'].isEmpty ? 'Sin código' : p['code']} · ${money(p['price'])}${perUnit(p)}",
                              style: TextStyle(
                                color: context.muted,
                                fontSize: 13,
                              ),
                            ),
                          ],
                        );
                        final step = valid
                            ? QuantityButtons(
                                p['name'],
                                count,
                                set: (n) => adjust(p, n),
                                edit: () async {
                                  final n = await inventoryQuantity(
                                    context,
                                    title: p['name'],
                                    hint: 'Hasta 100 copias por producto.',
                                    label: 'Copias',
                                    maximum: 100,
                                    initial: count,
                                  );
                                  if (mounted && n != null) adjust(p, n);
                                },
                              )
                            : const Text(
                                'Asigna un código de hasta 40 caracteres ASCII en Inventario.',
                              );
                        return Container(
                          color: count > 0 ? context.pale : context.surface,
                          padding: const EdgeInsets.fromLTRB(16, 12, 6, 12),
                          child:
                              MediaQuery.sizeOf(context).width < 370 ||
                                  !valid ||
                                  MediaQuery.textScalerOf(context).scale(14) >
                                      17
                              ? Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [details, step],
                                )
                              : Row(
                                  children: [
                                    Expanded(child: details),
                                    step,
                                  ],
                                ),
                        );
                      },
                    ),
            ),
            if (MediaQuery.viewInsetsOf(context).bottom == 0)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      'A4 · ${wide ? 190 : 95} × 34 mm · Imprime al 100 %',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: context.muted, fontSize: 13),
                    ),
                    const SizedBox(height: 8),
                    FilledButton.icon(
                      onPressed: total == 0 || busy ? null : preview,
                      icon: const Icon(Icons.print_outlined),
                      label: Text(
                        'Ver PDF · $total ${total == 1 ? 'etiqueta' : 'etiquetas'}',
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
