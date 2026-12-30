import 'dart:typed_data';

import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

import 'quotes.dart';
import 'store.dart';

Future<Uint8List> quotePdf(RecordMap document) async {
  final folio = "C${document['id']}";
  final pdf = pw.Document(title: 'Cotización $folio', author: 'Cobrario');
  const ink = PdfColor.fromInt(0xff182137),
      blue = PdfColor.fromInt(0xff2859eb),
      soft = PdfColor.fromInt(0xffedf3ff),
      gray = PdfColor.fromInt(0xff53627b),
      border = PdfColor.fromInt(0xffd8e0ee);
  final lines = rows(document['lines']);
  final discount = savings(lines);
  final amount = total(lines);
  pw.Widget text(
    String value, {
    double size = 11,
    bool bold = false,
    PdfColor color = ink,
  }) => pw.Text(
    value.replaceAll(RegExp(r'[^\x20-\x7e\xa0-\xff]'), ' '),
    style: pw.TextStyle(
      fontSize: size,
      color: color,
      fontWeight: bold ? pw.FontWeight.bold : pw.FontWeight.normal,
    ),
  );
  pw.Widget amountLine(String label, int value, {bool strong = false}) =>
      pw.Padding(
        padding: const pw.EdgeInsets.symmetric(vertical: 4),
        child: pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
          children: [
            text(
              label,
              size: strong ? 14 : 11,
              bold: strong,
              color: strong ? ink : gray,
            ),
            text(
              money(value),
              size: strong ? 19 : 11,
              bold: strong,
              color: strong ? blue : ink,
            ),
          ],
        ),
      );
  pw.Widget cell(
    String value, {
    bool left = false,
    bool heading = false,
    String? note,
  }) => pw.Padding(
    padding: const pw.EdgeInsets.symmetric(horizontal: 9, vertical: 10),
    child: left
        ? pw.Column(
            crossAxisAlignment: pw.CrossAxisAlignment.start,
            children: [
              text(
                value,
                size: heading ? 9 : 11,
                color: heading ? gray : ink,
                bold: true,
              ),
              if (note != null) ...[
                pw.SizedBox(height: 3),
                text(note, color: blue, size: 9),
              ],
            ],
          )
        : pw.Align(
            alignment: pw.Alignment.centerRight,
            child: pw.FittedBox(
              fit: pw.BoxFit.scaleDown,
              child: text(
                value,
                size: heading ? 9 : 11,
                color: heading ? gray : ink,
                bold: heading,
              ),
            ),
          ),
  );
  pw.Widget datum(String name, String value) => pw.Column(
    crossAxisAlignment: pw.CrossAxisAlignment.start,
    children: [
      text(name, size: 9, color: gray, bold: true),
      pw.SizedBox(height: 4),
      text(value, bold: true, size: 12),
    ],
  );
  pdf.addPage(
    pw.MultiPage(
      pageFormat: PdfPageFormat.letter,
      maxPages: lines.length + 2,
      margin: const pw.EdgeInsets.fromLTRB(40, 36, 40, 30),
      header: (_) => pw.Container(
        padding: const pw.EdgeInsets.symmetric(vertical: 16),
        decoration: const pw.BoxDecoration(
          border: pw.Border(top: pw.BorderSide(color: blue, width: 4)),
        ),
        child: pw.Row(
          children: [
            pw.SvgImage(
              width: 30,
              height: 28,
              svg: '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 28">
<path fill="#A8BCFF" d="M0 20 L16 12 L32 20 L16 28 Z"/>
<path fill="#668BFA" d="M0 14 L16 6 L32 14 L16 22 Z"/>
<path fill="#2859EB" d="M0 8 L16 0 L32 8 L16 16 Z"/></svg>''',
            ),
            pw.SizedBox(width: 8),
            text('Cobrario', size: 25, bold: true),
            pw.Spacer(),
            text('Cotización $folio', size: 21, bold: true),
          ],
        ),
      ),
      footer: (ctx) => pw.Container(
        padding: const pw.EdgeInsets.only(top: 10),
        decoration: const pw.BoxDecoration(
          border: pw.Border(top: pw.BorderSide(color: border)),
        ),
        child: pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
          children: [
            text(
              'Cobrario · Cotización $folio · Documento de demostración',
              size: 9,
              color: gray,
            ),
            text('${ctx.pageNumber} / ${ctx.pagesCount}', size: 9, color: gray),
          ],
        ),
      ),
      build: (_) => [
        pw.SizedBox(height: 16),
        pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
          children: [
            datum('TIENDA', document['shop']),
            datum('EMISIÓN', quoteDate(document['at'])),
            datum('VÁLIDA HASTA', quoteDate(document['until'])),
          ],
        ),
        pw.SizedBox(height: 24),
        pw.Table(
          border: const pw.TableBorder(
            horizontalInside: pw.BorderSide(color: border, width: .5),
          ),
          columnWidths: const {
            0: pw.FlexColumnWidth(2.5),
            1: pw.FlexColumnWidth(.85),
            2: pw.FlexColumnWidth(1.1),
            3: pw.FlexColumnWidth(1.2),
          },
          children: [
            pw.TableRow(
              repeat: true,
              decoration: const pw.BoxDecoration(color: soft),
              children: [
                cell('PRODUCTO', heading: true, left: true),
                cell('CANTIDAD', heading: true),
                cell('P. UNITARIO', heading: true),
                cell('IMPORTE', heading: true),
              ],
            ),
            for (final item in lines)
              pw.TableRow(
                children: [
                  cell(
                    item['name'],
                    left: true,
                    note: item['promotion'] == null
                        ? null
                        : "${item['promotion']} · Antes ${money(item['regularPrice'])}",
                  ),
                  cell(displayQty(item, item['qty'])),
                  cell(money(item['price'])),
                  cell(money(item['total'])),
                ],
              ),
          ],
        ),
        pw.Container(
          margin: const pw.EdgeInsets.only(top: 16),
          padding: const pw.EdgeInsets.all(14),
          color: soft,
          child: pw.Column(
            children: [
              if (discount > 0) ...[
                amountLine('Subtotal sin promociones', amount + discount),
                amountLine('Descuento', -discount),
                pw.Divider(color: border),
              ],
              amountLine('Total estimado · MXN', amount, strong: true),
            ],
          ),
        ),
        pw.SizedBox(height: 20),
        text(
          'Presenta el folio $folio en ${document['shop']} para retomar tu compra.',
          bold: true,
        ),
        pw.SizedBox(height: 6),
        text(
          'La cotización no reserva productos. Al comprar se revisan precios, promociones y existencias.',
          color: gray,
          size: 10,
        ),
        pw.SizedBox(height: 4),
        text('Este documento no acredita un pago.', color: gray, size: 10),
      ],
    ),
  );
  return pdf.save();
}
