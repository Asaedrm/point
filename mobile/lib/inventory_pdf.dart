import 'dart:typed_data';

import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

import 'inventory.dart';
import 'store.dart';

const weekdays = [
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
  'Domingo',
];

String clockHour(int hour) => "${hour.toString().padLeft(2, '0')}:00";

Future<Uint8List> inventoryPdf({
  required InventoryReport report,
  required List<RecordMap> products,
  required String filter,
  required String branch,
  int? day,
  int? hour,
}) async {
  if (!report.advanced || report.partial) throw const PosFailure(403);
  final data = report.breakdown(
    {for (final p in products) p['id'] as int},
    day: day,
    hour: hour,
  );
  final ranked = [...products]
    ..sort(
      (a, b) =>
          (data.products[b['id']] ?? 0).compareTo(data.products[a['id']] ?? 0),
    );
  final qty = data.products.values.fold(0, (a, b) => a + b);
  final units = products.any(measured) ? baseUnit(products.first) : 'unidades';
  final period = [
    day == null ? 'Todos los días' : weekdays[day],
    if (hour != null) clockHour(hour),
  ].join(' · ');
  final doc = pw.Document(
    title: 'Cobrario · Ventas por producto',
    author: 'Cobrario',
  );
  const blue = PdfColor.fromInt(0xff2859eb);
  String clean(String s) => s.replaceAll(RegExp(r'[^\x20-\x7e\xa0-\xff]'), ' ');
  pw.Widget heading(String text) => pw.Padding(
    padding: const pw.EdgeInsets.only(top: 14, bottom: 8),
    child: pw.Text(
      clean(text),
      style: pw.TextStyle(fontSize: 14, fontWeight: pw.FontWeight.bold),
    ),
  );
  pw.Widget table(List<String> labels, List<List<String>> values) =>
      pw.TableHelper.fromTextArray(
        headers: labels,
        data: values,
        headerDecoration: const pw.BoxDecoration(color: blue),
        headerStyle: pw.TextStyle(
          color: PdfColors.white,
          fontWeight: pw.FontWeight.bold,
          fontSize: 10,
        ),
        border: null,
        oddRowDecoration: const pw.BoxDecoration(
          color: PdfColor.fromInt(0xfff2f5fc),
        ),
        cellStyle: const pw.TextStyle(fontSize: 10),
        cellPadding: const pw.EdgeInsets.symmetric(vertical: 5, horizontal: 8),
        cellAlignments: {labels.length - 1: pw.Alignment.centerRight},
      );
  doc.addPage(
    pw.MultiPage(
      pageFormat: PdfPageFormat.letter,
      margin: const pw.EdgeInsets.all(34),
      maxPages: products.length + 5,
      header: (_) => pw.Padding(
        padding: const pw.EdgeInsets.only(bottom: 12),
        child: pw.Text(
          'Cobrario · Ventas por producto',
          style: pw.TextStyle(
            fontSize: 20,
            fontWeight: pw.FontWeight.bold,
            color: blue,
          ),
        ),
      ),
      footer: (c) => pw.Text(
        'Unidades netas de devoluciones · Página ${c.pageNumber} de ${c.pagesCount}',
        style: const pw.TextStyle(fontSize: 9),
      ),
      build: (_) => [
        pw.Text(
          clean('$branch · ${filter.isEmpty ? "Todo el inventario" : filter}'),
        ),
        pw.Text(
          'Últimos ${report.days} días · Hora local · Generado el ${posDate(DateTime.now())}',
        ),
        heading('$period · $qty $units'),
        table(
          ['Producto', 'Código', 'Unidades'],
          [
            for (final p in ranked)
              [
                clean(p['name']),
                clean(p['code']),
                displayQty(p, data.products[p['id']] ?? 0),
              ],
          ],
        ),
        heading('Ventas por día de la semana'),
        table(
          ['Día', units],
          [
            for (var i = 0; i < 7; i++) [weekdays[i], '${data.weekdays[i]}'],
          ],
        ),
        heading(
          'Horas con ventas · ${day == null ? "Toda la semana" : weekdays[day]}',
        ),
        if (data.hours.any((n) => n > 0))
          table(
            ['Inicio de la hora', units],
            [
              for (var i = 0; i < 24; i++)
                if (data.hours[i] > 0) [clockHour(i), '${data.hours[i]}'],
            ],
          )
        else
          pw.Text('Sin ventas en este periodo.'),
      ],
    ),
  );
  return doc.save();
}
