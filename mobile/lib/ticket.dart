import 'dart:async';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:qr_flutter/qr_flutter.dart';

import 'point_sheet.dart';
import 'store.dart';
import 'counter_printer.dart';
import 'theme.dart';

const ticketFooter =
    posUrl == PosApi.productionOrigin &&
        String.fromEnvironment('POINT_ENVIRONMENT') == 'production'
    ? 'Ticket de venta · No es factura fiscal · MXN'
    : 'Comprobante de demostración · No es factura fiscal · MXN';

Future<Uint8List> ticketPdf(
  RecordMap sale,
  String branch,
  bool returned, {
  String? reference,
  int credited = 0,
}) async {
  final pdf = pw.Document(
    title: "Cobrario · Ticket #${sale['id']}",
    author: 'Cobrario',
  );
  final doc = pdf.document;
  final when = DateFormat('dd/MM/yyyy, HH:mm')
      .format(DateTime.fromMillisecondsSinceEpoch(sale['at']));
  final int received = sale['received'] ?? sale['total'];
  final int held = sale['depositTotal'] ?? 0;
  final bottles = {
    for (final item in rows(sale['containers'] ?? [])) item['id']: item,
  };
  final split = sale['method'] == 'Mixto';
  final fiado = isCreditSale(sale);
  final payments = paymentsOf(sale);
  final discount = savings(rows(sale['lines']));
  final points = sale['rewardStep'] == null
      ? null
      : awardedPoints(sale, returned ? sale['total'] : credited);
  final hasWarranty = rows(sale['lines']).any((l) => l['warrantyDays'] != null);
  final normal = PdfFont.helvetica(doc), heavy = PdfFont.helveticaBold(doc);
  PdfColor color(int n) => PdfColor.fromInt(0xff000000 | n);
  const navy = 0x14223c, muted = 0x53647c, blue = 0x2354de, border = 0xdce4f1;
  final status = returned
      ? 'Devuelto'
      : fiado
      ? outstanding(sale) > 0
            ? 'Fiado'
            : 'Sin saldo'
      : credited > 0
      ? 'Parcial'
      : 'Pagado';
  final tint = returned
      ? 0x59657b
      : credited > 0 || outstanding(sale) > 0
      ? 0xa05211
      : 0x08785c;
  final bg = returned
      ? 0xeef1f6
      : credited > 0 || outstanding(sale) > 0
      ? 0xffefd9
      : 0xe5f7ef;
  String clean(String s) => s.replaceAll(RegExp(r'[^\x20-\x7e\xa0-\xff]'), ' ');
  List<String> wrap(String value, double maxWidth) {
    var part = '';
    final parts = <String>[];
    for (final word in clean(value).split(' ')) {
      if (part.isNotEmpty &&
          heavy.stringMetrics('$part $word').width * 11 > maxWidth) {
        parts.add(part);
        part = '';
      }
      if (part.isNotEmpty) part += ' ';
      for (final ch in word.split('')) {
        if (heavy.stringMetrics(part + ch).width * 11 > maxWidth) {
          parts.add(part);
          part = '';
        }
        part += ch;
      }
    }
    return [...parts, part];
  }

  final groups = <List<RecordMap>>[[]];
  double used = 0;
  for (final line in rows(sale['lines'])) {
    final label = wrap(line['name'], 155);
    final int active = returned ? 0 : line['activeQty'] ?? line['qty'];
    final terms = <String>[
      if (line['pack'] case final RecordMap pack)
        ...wrap(
          packLabel(line) +
              (line['qty'] > packedUnits(pack)
                  ? " a ${money(line['price'])} c/u"
                  : ''),
          355,
        ),
      if (bottles[line['id']] case final RecordMap bottle)
        ...wrap(
          "Envases al vender · Entregados ${bottle['returned']} · Pendientes ${bottle['pending']} · Con depósito ${bottle['paid']} de ${money(bottle['deposit'])} c/u",
          355,
        ),
      if (line['warrantyDays'] != null) ...[
        active > 0
            ? "Garantía · ${warrantyDuration(line)} · Hasta el ${warrantyDate(sale, line)} · ${measured(line) ? displayQty(line, active) : "$active ${active == 1 ? 'unidad' : 'unidades'}"}"
            : 'Garantía · Producto devuelto',
        ...wrap(line['warrantyTerms'], 355),
      ],
    ];
    final h =
        18.0 +
        (label.length + terms.length) * 13 +
        (line['regularPrice'] == null ? 0 : 13);
    if (used > 0 && used + h > 300) {
      groups.add([]);
      used = 0;
    }
    groups.last.add({...line, 'label': label, 'height': h, 'terms': terms});
    used += h;
  }
  for (var index = 0; index < groups.length; index++) {
    final last = index == groups.length - 1;
    final group = groups[index];
    final height =
        196.0 +
        group.fold<double>(0, (v, l) => v + (l['height'] as double)) +
        (last
            ? 118 +
                  (split ? 16 * payments.length : 0) +
                  (bottles.isNotEmpty ? 18 : 0) +
                  (held > 0 ? 36 : 0) +
                  (fiado ? 36 : 0) +
                  (fiado && sale['credit']['provisional'] != null ? 18 : 0) +
                  (discount > 0 ? 18 : 0) +
                  (points != null ? 18 : 0) +
                  (credited > 0 ? 24 : 0) +
                  (reference != null ? 118 : 0)
            : 42);
    final page = PdfPage(doc, pageFormat: PdfPageFormat(420, height));
    final c = page.getGraphics();
    void text(
      String s,
      double x,
      double y, [
      double size = 11,
      bool bold = false,
      int ink = navy,
      bool right = false,
      double limit = 380,
    ]) {
      final value = clean(s);
      if (value.isEmpty) return;
      final font = bold ? heavy : normal;
      final w = font.stringMetrics(value).width;
      final scale = min(size, limit / max(1.0, w));
      c
        ..setFillColor(color(ink))
        ..drawString(font, scale, value, right ? x - scale * w : x, height - y);
    }

    void rect(double x, double y, double w, double h, [int fill = border]) {
      c
        ..setFillColor(color(fill))
        ..drawRect(x, height - y - h, w, h)
        ..fillPath();
    }

    void rule(double y) => rect(26, y, 368, .65);
    rect(0, 0, 420, 5, blue);
    for (var i = 2; i >= 0; i--) {
      final yc = height - 29 - i * 6;
      c
        ..setFillColor(color([blue, 0x698cff, 0xb5cbff][i]))
        ..moveTo(26, yc)
        ..lineTo(41, yc + 7)
        ..lineTo(56, yc)
        ..lineTo(41, yc - 7)
        ..fillPath();
    }
    text('Cobrario', 63, 43, 23, true);
    text('TICKET DE COMPRA', 394, 28, 8, true, muted, true);
    text("#${sale['id']}", 394, 46, 16, true, navy, true);
    text(branch, 26, 76, 14, true, navy, false, 275);
    text(
      "$when   ·   Caja 0${sale['box'] + 1}",
      26,
      93,
      10,
      false,
      muted,
      false,
      281,
    );
    rect(318, 65, 76, 24, bg);
    c
      ..setFillColor(color(tint))
      ..drawEllipse(329, height - 77, 2.7, 2.7)
      ..fillPath();
    text(status, 337, 80.5, 10, true, tint);
    rule(109);
    text('PRODUCTO', 26, 132, 8.5, true, muted);
    text('CANT.', 219, 132, 8.5, true, muted, true);
    text('P. UNITARIO', 301, 132, 8.5, true, muted, true);
    text('IMPORTE', 394, 132, 8.5, true, muted, true);
    rule(143);
    var y = 143.0;
    for (final row in group) {
      final labels = row['label'] as List<String>;
      for (var i = 0; i < labels.length; i++) {
        text(labels[i], 26, y + 19 + i * 13, 11, true);
      }
      text(
        displayQty(row, row['qty']),
        219,
        y + 19,
        10.5,
        false,
        muted,
        true,
        33,
      );
      text(
        row['pack'] != null ? 'Ver detalle' : money(row['price']),
        301,
        y + 19,
        10.5,
        false,
        muted,
        true,
        77,
      );
      text(money(row['total']), 394, y + 19, 11, true, navy, true, 88);
      if (row['regularPrice'] != null) {
        text(
          "Antes ${money(row['regularPrice'])} c/u · ${row['promotion'] ?? 'Promoción'}",
          26,
          y + 19 + labels.length * 13,
          9,
          false,
          blue,
          false,
          345,
        );
      }
      final terms = row['terms'] as List<String>;
      for (final (i, details) in terms.indexed) {
        final offset =
            labels.length + (row['regularPrice'] == null ? 0 : 1) + i;
        text(
          details,
          26,
          y + 19 + offset * 13,
          9,
          i == 0,
          i == 0 ? blue : muted,
          false,
          360,
        );
      }
      y += row['height'] as double;
      rule(y);
    }
    y += 14;
    if (last) {
      if (points != null) {
        text('Cobrario Wallet · Puntos del ticket', 26, y, 10, true, blue);
        text(points.toString(), 394, y, 11, true, blue, true);
        y += 18;
      }
      if (discount > 0) {
        text('Ahorro en promociones', 26, y, 10, true, blue);
        text(money(discount), 394, y, 11, true, blue, true);
        y += 18;
      }
      if (held > 0) {
        text('Productos', 26, y, 10, false, muted);
        text(money(sale['total']), 394, y, 11, true, navy, true);
        y += 18;
        text('Depósito reembolsable por envases', 26, y, 10, false, muted);
        text(money(held), 394, y, 11, true, navy, true);
        y += 18;
      }
      if (bottles.isNotEmpty) {
        text(
          'Conserva este ticket para devolver envases en esta sucursal.',
          26,
          y,
          10,
          true,
          blue,
        );
        y += 18;
      }
      rect(26, y, 368, 48, 0xedf3ff);
      text('Total', 39, y + 29, 15, true);
      text('MXN', 84, y + 29, 9, true, muted);
      text(money(sale['total'] + held), 380, y + 31, 22, true, blue, true, 239);
      y += 69;
      text('Forma de pago', 26, y, 10, false, muted);
      text(sale['method'], 394, y, 11, true, navy, true);
      if (split) {
        for (final e in payments.entries) {
          y += 16;
          text(e.key, 26, y, 10, false, muted);
          text(money(e.value), 394, y, 10, true, navy, true);
        }
      }
      if (sale['exchangeOf'] != null) {
        final int delta = sale['total'] - sale['allowance'];
        text(
          "Cambio de #${sale['exchangeOf']}   ·   ${money(sale['allowance'])}",
          26,
          y + 19,
          10,
          false,
          muted,
          false,
          180,
        );
        text(
          delta == 0
              ? 'Sin diferencia'
              : (delta > 0 ? 'Cobrado   ' : 'Reembolsado   ') +
                    money(delta.abs()),
          394,
          y + 19,
          10,
          true,
          blue,
          true,
          182,
        );
      } else if (sale['layawayId'] != null) {
        text(
          "Apartado A${sale['layawayId']} · Abonos ${money(sale['deposit'])}",
          26,
          y + 19,
          10,
          false,
          muted,
          false,
          192,
        );
        text(
          "Liquidación ${money(sale['total'] - sale['deposit'])}",
          394,
          y + 19,
          10,
          true,
          blue,
          true,
          170,
        );
      } else if (fiado) {
        if (sale['credit']['provisional'] != null) {
          text(
            "Folio provisional ${sale['credit']['provisional']}",
            26,
            y + 19,
            10,
            false,
            muted,
          );
          y += 18;
        }
        text('Efectivo inicial', 26, y + 19, 10, false, muted);
        text(money(received), 394, y + 19, 10, true, navy, true);
        y += 18;
        text(
          "Fiado original ${money(sale['credit']['original'])}",
          26,
          y + 19,
          10,
          false,
          muted,
        );
        if (waived(sale) > 0) {
          text(
            'Condonado ${money(waived(sale))}',
            394,
            y + 19,
            10,
            true,
            navy,
            true,
          );
        }
        y += 18;
        text(
          'Por cobrar ${money(outstanding(sale))}',
          26,
          y + 19,
          10,
          true,
          blue,
        );
        if (outstanding(sale) > 0) {
          text(
            "Vence ${creditDate(sale['credit']['due'])}",
            394,
            y + 19,
            10,
            true,
            navy,
            true,
          );
        }
      } else if (isExternalSale(sale)) {
        text(externalMethod(sale['method']), 26, y + 19, 10, false, muted);
        text('Verificación manual', 394, y + 19, 10, false, muted, true);
      } else if (payments.containsKey('Efectivo')) {
        text(
          'Recibido   ${money(received + held)}',
          26,
          y + 19,
          10,
          false,
          muted,
        );
        text(
          "Cambio   ${money(received - sale['total'])}",
          394,
          y + 19,
          10,
          false,
          muted,
          true,
        );
      }
      if (credited > 0) {
        y += 24;
        text('Importe devuelto', 26, y + 19, 10, true, muted);
        text(money(credited), 394, y + 19, 11, true, navy, true);
      }
      y += 36;
      if (reference != null) {
        for (var i = 0; i < 46; i++) {
          rect(26.0 + i * 8, y, 4, .8);
        }
        final qr = QrImage(
          QrCode.fromData(
            data: reference,
            errorCorrectLevel: QrErrorCorrectLevel.M,
          ),
        );
        final unit = 100 / (qr.moduleCount + 8);
        c.setFillColor(color(0x000000));
        for (var i = 0; i < qr.moduleCount; i++) {
          for (var j = 0; j < qr.moduleCount; j++) {
            if (qr.isDark(i, j)) {
              c.drawRect(
                24 + (j + 4) * unit,
                height - y - 11 - (i + 5) * unit,
                unit + .03,
                unit + .03,
              );
            }
          }
        }
        c.fillPath();
        text(
          fiado
              ? 'Consulta de ticket'
              : hasWarranty
              ? 'Cambios, devoluciones y garantías'
              : 'Cambios y devoluciones',
          138,
          y + 39,
          14,
          true,
          navy,
          false,
          254,
        );
        text(
          'Muestra este QR en la tienda para localizar',
          138,
          y + 57,
          10,
          false,
          muted,
        );
        text(
          fiado
              ? 'tu compra y revisar una devolución.'
              : hasWarranty
              ? 'tu compra y revisar la cobertura.'
              : 'tu compra y cambiar o devolver productos.',
          138,
          y + 71,
          10,
          false,
          muted,
        );
        text('Gracias por tu compra', 138, y + 91, 10, true, blue);
      }
    } else {
      text('Continúa en la siguiente página', 26, y + 13, 10, false, muted);
    }
    rule(height - 37);
    text(ticketFooter, 26, height - 18, 9, false, muted);
    text(
      '${index + 1} / ${groups.length}',
      394,
      height - 18,
      9,
      true,
      muted,
      true,
    );
  }
  return doc.save();
}

class LocalTicket {
  final HttpServer _server;
  final String url;
  LocalTicket._(this._server, this.url);
  static Future<List<InternetAddress>> addresses() async {
    final interfaces = await NetworkInterface.list(
      type: InternetAddressType.IPv4,
    );
    final list = <InternetAddress>[];
    for (final interface in interfaces) {
      for (final ip in interface.addresses) {
        final b = ip.rawAddress;
        if (b[0] == 10 ||
            b[0] == 172 && b[1] >= 16 && b[1] <= 31 ||
            b[0] == 192 && b[1] == 168) {
          if (interface.name.startsWith('wlan') || interface.name == 'en0') {
            list.insert(0, ip);
          } else {
            list.add(ip);
          }
        }
      }
    }
    return list;
  }

  static Future<LocalTicket> start(
    InternetAddress ip,
    Uint8List pdf,
    int id,
  ) async {
    final server = await HttpServer.bind(ip, 0);
    final random = Random.secure();
    final token = List.generate(
      16,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    final path = '/$token/ticket-$id.pdf';
    server.idleTimeout = const Duration(seconds: 5);
    server.listen((request) async {
      final response = request.response;
      try {
        response.persistentConnection = false;
        if (request.uri.path != path ||
            !['GET', 'HEAD'].contains(request.method)) {
          response.statusCode = HttpStatus.notFound;
        } else {
          response.headers.set('Content-Type', 'application/pdf');
          response.headers.set(
            'Content-Disposition',
            'attachment; filename="ticket-$id.pdf"',
          );
          response.headers.set('Cache-Control', 'no-store');
          response.headers.set('X-Content-Type-Options', 'nosniff');
          response.contentLength = pdf.length;
          if (request.method == 'GET') response.add(pdf);
        }
        await response.close();
      } on IOException {
        /* The buyer closed the browser. */
      }
    });
    return LocalTicket._(server, 'http://${ip.address}:${server.port}$path');
  }

  Future<void> close() async {
    await _server.close(force: true);
  }
}

Future<void> showTicket(
  BuildContext context,
  Store db,
  RecordMap sale, {
  bool fresh = false,
}) async {
  final ref = db.reference(sale);
  final saved = await db.save();
  if (!context.mounted) return;
  if (!saved) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('No se pudo guardar la referencia del ticket.'),
      ),
    );
    return;
  }
  return showPointSheet<void>(
    context,
    builder: (_) => _ShareTicket(
      {
        ...sale,
        'lines': [
          for (final item in rows(sale['lines']))
            {...item, 'activeQty': db.remaining(sale, item)},
        ],
      },
      db.shop['name'],
      db.returned(sale),
      ref,
      db.credited(sale),
      db.hasCounter ? printerControl(db, sale: sale, fresh: fresh) : null,
    ),
  );
}

class _ShareTicket extends StatefulWidget {
  final RecordMap sale;
  final String branch;
  final bool returned;
  final String reference;
  final int credited;
  final Widget? printer;
  const _ShareTicket(
    this.sale,
    this.branch,
    this.returned,
    this.reference,
    this.credited,
    this.printer,
  );
  @override
  State<_ShareTicket> createState() => _ShareTicketState();
}

class _ShareTicketState extends State<_ShareTicket> {
  LocalTicket? share;
  Timer? timer;
  List<InternetAddress> ips = [];
  InternetAddress? selected;
  String? error;
  bool loading = false;
  @override
  void initState() {
    super.initState();
    start();
  }

  void stop() {
    timer?.cancel();
    share?.close();
    share = null;
  }

  @override
  void dispose() {
    stop();
    super.dispose();
  }

  Future<void> start([InternetAddress? ip]) async {
    if (loading) return;
    stop();
    setState(() {
      error = null;
      loading = true;
    });
    try {
      ips = await LocalTicket.addresses();
      selected = ip ?? ips.first;
      final pdf = await ticketPdf(
        widget.sale,
        widget.branch,
        widget.returned,
        reference: widget.reference,
        credited: widget.credited,
      );
      if (!mounted) return;
      final link = await LocalTicket.start(selected!, pdf, widget.sale['id']);
      if (!mounted) {
        await link.close();
        return;
      }
      share = link;
      timer = Timer(const Duration(minutes: 3), () {
        stop();
        if (mounted) {
          setState(
            () => error = 'El QR venció. Genera uno nuevo para compartirlo.',
          );
        }
      });
    } catch (_) {
      error = 'No se pudo compartir el ticket. Comprueba el Wi-Fi y el acceso a la red local.';
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => PointSheet(
    title: "Ticket #${widget.sale['id']}",
    footer: FilledButton(
      onPressed: () => Navigator.pop(context),
      child: const Text('Listo'),
    ),
    children: [
      Text(
        "${widget.branch} · ${money(widget.sale['total'])}",
        style: bold(16),
        textAlign: TextAlign.center,
      ),
      const SizedBox(height: 16),
      if (widget.printer != null) widget.printer!,
      if (share != null) ...[
        Center(
          child: QrImageView(
            data: share!.url,
            backgroundColor: Colors.white,
            size: 252,
            padding: const EdgeInsets.all(18),
            semanticsLabel: 'Descargar ticket PDF',
          ),
        ),
        const SizedBox(height: 14),
        Text(
          'Escanea para descargar el PDF',
          style: bold(17),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 6),
        Text(
          'Conecta ambos celulares al mismo Wi-Fi. El enlace vence en 3 minutos o al cerrar esta pantalla.',
          textAlign: TextAlign.center,
          style: context.note,
        ),
      ] else if (loading)
        const Padding(
          padding: EdgeInsets.all(32),
          child: Center(
            child: CircularProgressIndicator(
              semanticsLabel: 'Preparando el QR',
            ),
          ),
        )
      else ...[
        Icon(Icons.qr_code_2, color: context.muted, size: 48),
        const SizedBox(height: 12),
        Semantics(
          liveRegion: true,
          child: Text(
            error ?? '',
            textAlign: TextAlign.center,
            style: context.note,
          ),
        ),
        const SizedBox(height: 12),
        OutlinedButton.icon(
          onPressed: () => start(),
          icon: const Icon(Icons.refresh),
          label: const Text('Generar otro QR'),
        ),
      ],
      if (!loading && ips.length > 1) ...[
        const SizedBox(height: 12),
        DropdownButton<InternetAddress>(
          isExpanded: true,
          value: ips.contains(selected) ? selected : null,
          items: [
            for (final ip in ips)
              DropdownMenuItem(value: ip, child: Text(ip.address)),
          ],
          onChanged: start,
        ),
      ],
    ],
  );
}
