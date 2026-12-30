import 'dart:typed_data';

import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

import 'store.dart';
import 'team.dart';

// Demo profiles live in memory. Never attach tax details to a receipt, Wallet,
// audit event or the store's copy of an invoice.
class DemoTaxProfile {
  final String name, rfc, postal, regime, usage;
  const DemoTaxProfile(
    this.name,
    this.rfc,
    this.postal,
    this.regime,
    this.usage,
  );
}

const demoProfiles = [
  DemoTaxProfile('Público general', 'XAXX010101000', '06000', '616', 'S01'),
  DemoTaxProfile(
    'Comercializadora Demo',
    'DEM010101AA1',
    '64000',
    '601',
    'G03',
  ),
];

extension Invoicing on Store {
  List<RecordMap> get _invoices => rows(shop['invoices'] ??= <RecordMap>[]);
  List<RecordMap> get invoices => visibleDocuments(_invoices);
  RecordMap? invoiceFor(RecordMap sale) =>
      invoices.where((i) => i['ticket'] == sale['id']).firstOrNull;

  RecordMap issueInvoice(RecordMap sale) {
    requirePermission('sell');
    if (!history.contains(sale) || returned(sale)) {
      throw StateError('Este ticket no está disponible para facturación.');
    }
    if (invoiceFor(sale) != null) {
      throw StateError('Ya existe una factura de este ticket.');
    }
    final net = netSale(sale);
    final invoice = <String, dynamic>{
      'folio':
          'DEMO-${branch + 1}-${(_invoices.length + 1).toString().padLeft(4, '0')}',
      'at': DateTime.now().millisecondsSinceEpoch,
      'shop': shop['name'],
      'ticket': sale['id'],
      'total': net['total'],
      'method': sale['method'],
      'lines': [
        for (final l in rows(net['lines']))
          <String, dynamic>{
            for (final k in ['name', 'qty', 'price', 'total']) k: l[k],
            'unit': ?l['unit'],
          },
      ],
    };
    _invoices.insert(0, invoice);
    send('invoices', {'ticket': sale['id']});
    logAction(
      'Factura demo',
      "${invoice['folio']} · Ticket #${sale['id']} · ${money(net['total'])}",
    );
    return invoice;
  }
}

Future<Uint8List> invoicePdf(
  RecordMap invoice, {
  DemoTaxProfile? profile,
}) async {
  final doc = pw.Document(
    author: 'Cobrario',
    title: "Factura de prueba · ${invoice['folio']}",
  );
  const ink = PdfColor.fromInt(0xff182137), blue = PdfColor.fromInt(0xff2859eb);
  final strong = pw.TextStyle(
    fontSize: 18,
    color: ink,
    fontWeight: pw.FontWeight.bold,
  );
  final when = DateFormat('dd/MM/yyyy · HH:mm')
      .format(DateTime.fromMillisecondsSinceEpoch(invoice['at']));
  String printable(String value) =>
      value.replaceAll(RegExp(r'[^\x20-\x7e\xa0-\xff]'), ' ');
  doc.addPage(
    pw.MultiPage(
      pageFormat: PdfPageFormat.letter,
      margin: const pw.EdgeInsets.all(38),
      header: (ctx) => pw.Container(
        padding: const pw.EdgeInsets.symmetric(vertical: 14),
        margin: const pw.EdgeInsets.only(bottom: 20),
        decoration: const pw.BoxDecoration(
          border: pw.Border(top: pw.BorderSide(color: blue, width: 4)),
        ),
        child: pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
          children: [
            pw.Text(
              'Cobrario',
              style: pw.TextStyle(
                fontSize: 26,
                color: blue,
                fontWeight: pw.FontWeight.bold,
              ),
            ),
            pw.Text(
              'FACTURA DEMO · SIN VALIDEZ FISCAL',
              style: pw.TextStyle(color: ink, fontWeight: pw.FontWeight.bold),
            ),
          ],
        ),
      ),
      footer: (ctx) => pw.Row(
        mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
        children: [
          pw.Text('Simulación local · Sin timbrado ni envío al SAT'),
          pw.Text('${ctx.pageNumber} / ${ctx.pagesCount}'),
        ],
      ),
      build: (ctx) => [
        pw.Text(invoice['folio'], style: strong),
        pw.SizedBox(height: 8),
        pw.Text(
          "${printable(invoice['shop'])} · Ticket #${invoice['ticket']} · $when",
        ),
        pw.SizedBox(height: 14),
        if (profile != null) ...[
          pw.Text("Receptor ficticio · ${profile.name} · ${profile.rfc}"),
          pw.Text(
            "C.P. ${profile.postal} · Régimen ${profile.regime} · Uso ${profile.usage}",
          ),
        ] else
          pw.Text('Copia de la tienda · Datos del receptor omitidos'),
        pw.SizedBox(height: 20),
        pw.TableHelper.fromTextArray(
          headers: const ['Producto', 'Cantidad', 'Precio', 'Importe'],
          headerDecoration: const pw.BoxDecoration(color: ink),
          headerStyle: pw.TextStyle(
            color: PdfColors.white,
            fontWeight: pw.FontWeight.bold,
          ),
          cellAlignments: {
            0: pw.Alignment.centerLeft,
            1: pw.Alignment.centerRight,
            2: pw.Alignment.centerRight,
            3: pw.Alignment.centerRight,
          },
          columnWidths: const {
            0: pw.FlexColumnWidth(2.4),
            1: pw.FlexColumnWidth(),
            2: pw.FlexColumnWidth(1.3),
            3: pw.FlexColumnWidth(1.3),
          },
          border: null,
          oddRowDecoration: const pw.BoxDecoration(
            color: PdfColor.fromInt(0xfff5f7fc),
          ),
          data: [
            for (final l in rows(invoice['lines']))
              [
                printable(l['name']),
                displayQty(l, l['qty']),
                money(l['price']),
                money(l['total']),
              ],
          ],
        ),
        pw.SizedBox(height: 26),
        pw.Align(
          alignment: pw.Alignment.centerRight,
          child: pw.Text(
            "Total MXN  ${money(invoice['total'])}",
            style: strong,
          ),
        ),
        pw.SizedBox(height: 8),
        pw.Align(
          alignment: pw.Alignment.centerRight,
          child: pw.Text("Forma de pago · ${invoice['method']}"),
        ),
      ],
    ),
  );
  return doc.save();
}
