import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

import 'store.dart';

String printerKey(String scope) =>
    "point.thermal.v1.${const String.fromEnvironment('POINT_ENVIRONMENT', defaultValue: 'dev')}.${Uri.encodeComponent(scope)}";

bool printerAddress(String ip) {
  final parts = ip.split('.');
  if (parts.length != 4 ||
      parts.any(
        (p) => !RegExp(r'^(0|[1-9]\d{0,2})$').hasMatch(p) || int.parse(p) > 255,
      )) {
    return false;
  }
  final a = int.parse(parts[0]),
      b = int.parse(parts[1]),
      d = int.parse(parts[3]);
  return d > 0 &&
      d < 255 &&
      (a == 10 || (a == 192 && b == 168) || (a == 172 && b >= 16 && b <= 31));
}

class PrinterSettings {
  int width;
  String address;
  bool drawer;
  PrinterSettings({this.width = 58, this.address = '', this.drawer = false});
  factory PrinterSettings.parse(String? value) {
    try {
      final raw = jsonDecode(value ?? 'null');
      if (raw is! RecordMap || !const [58, 80].contains(raw['width'])) {
        return PrinterSettings();
      }
      final String ip =
          raw['address'] is String && printerAddress(raw['address'])
          ? raw['address']
          : '';
      return PrinterSettings(
        width: raw['width'],
        address: ip,
        drawer: ip.isNotEmpty && raw['drawer'] == true,
      );
    } catch (_) {
      return PrinterSettings();
    }
  }
  String encode() =>
      jsonEncode({'width': width, 'address': address, 'drawer': drawer});
}

class ThermalReceipt {
  final String store, branch;
  final String? title, box;
  final List<String>? lines;
  final RecordMap? sale;
  final List<RecordMap>? refunds;
  final int? credited;
  final bool? returned;

  const ThermalReceipt({
    required this.store,
    required this.branch,
    this.title,
    this.box,
    this.sale,
    this.lines,
    this.refunds,
    this.credited,
    this.returned,
  });

  bool get setup => sale == null && title == null && lines == null;
  List<RecordMap> get events => refunds ?? rows(sale?['refunds'] ?? []);
  int get back {
    if (sale == null) return 0;
    if (returned == true ||
        sale!['returned'] == true ||
        sale!['returned'] is int) {
      return sale!['total'];
    }
    return credited ?? sale!['credited'] ?? total(events);
  }

  bool get cashSale {
    final s = sale;
    if (s == null ||
        s['id'] is! int ||
        s['id'] <= 0 ||
        back != 0 ||
        s['exchangeOf'] != null ||
        s['layawayId'] != null) {
      return false;
    }
    return isCreditSale(s)
        ? (s['received'] ?? 0) > 0
        : (paymentsOf(s)['Efectivo'] ?? 0) > 0;
  }

  // Only values printed on a buyer's copy. No customer identity, payment
  // references, employee identifiers, costs or Wallet credentials.
  List<String> render(int width, {bool copy = false}) {
    final size = width == 80 ? 48 : 32;
    final rule = '-' * size;
    final out = <String>[];
    String clean(String value) => value
        .replaceAll('×', 'x')
        .replaceAll(RegExp('[−–—]'), '-')
        .replaceAll('·', ' / ')
        .replaceAll(RegExp(r'[^\x20-\x7eáéíóúÁÉÍÓÚñÑüÜ¡¿]', unicode: true), ' ')
        .replaceAll(RegExp(' +'), ' ')
        .trim();
    void text(String value, [bool center = false]) {
      var rest = clean(value);
      while (rest.isNotEmpty) {
        var end = rest.length > size ? size : rest.length;
        if (rest.length > size && rest.lastIndexOf(' ', size) > 0) {
          end = rest.lastIndexOf(' ', size);
        }
        final line = rest.substring(0, end);
        out.add(center ? ' ' * ((size - line.length) ~/ 2) + line : line);
        rest = rest.substring(end).trimLeft();
      }
    }

    void amount(String label, int cents) {
      final price = money(cents);
      final left = clean(label);
      if (left.length + price.length >= size) {
        text(left);
        out.add(price.padLeft(size));
      } else {
        out.add(left + price.padLeft(size - left.length));
      }
    }

    text(store.isEmpty ? 'Cobrario' : store, true);
    if (branch != store) text(branch, true);
    if (copy) text('** COPIA **', true);
    final s = sale;
    if (s == null) {
      text(title ?? 'PRUEBA DE IMPRESION', true);
      out.add(rule);
      if (lines != null) {
        for (final line in lines!) {
          text(line);
        }
      } else {
        text('Rollo de $width mm');
        text('Piña, café y azúcar');
        amount(r'1 x $12.50', 1250);
        amount('TOTAL DE PRUEBA', 1250);
        text('Sin venta ni apertura de cajón', true);
      }
      out.add(rule);
      return out;
    }
    final int gross = s['total'];
    final int deposit = s['depositTotal'] ?? 0;
    final bottles = {
      for (final item in rows(s['containers'] ?? [])) item['id']: item,
    };
    final int received = s['received'] ?? gross;
    final RecordMap? credit = s['credit'];
    final int refunded = back;
    final label = box ?? (s['box'] is String ? s['box'] : 'Caja');
    text("Ticket #${s['id']} / $label");
    text(
      DateFormat('dd/MM/yyyy, HH:mm')
          .format(DateTime.fromMillisecondsSinceEpoch(s['at'])),
    );
    if (posUrl != PosApi.productionOrigin ||
        const String.fromEnvironment('POINT_ENVIRONMENT') != 'production') {
      text('DEMOSTRACION', true);
    }
    out.add(rule);
    for (final item in rows(s['lines'])) {
      text(item['name']);
      if (item['pack'] case final RecordMap pack) {
        final int loose = item['qty'] - packedUnits(pack);
        amount(
          "${pack['count']} x ${pack['name']} de ${pack['size']}",
          pack['price'] * pack['count'],
        );
        if (loose > 0) {
          amount(
            "$loose x ${money(item['price'])}",
            loose * (item['price'] as int),
          );
        }
      } else {
        amount(
          "${displayQty(item, item['qty'])} x ${money(item['price'])}",
          lineAmount(item, item['qty'], item['price']),
        );
      }
      if (bottles[item['id']] case final RecordMap bottle) {
        text(
          "Envases al vender / Entregados ${bottle['returned']} / Pendientes ${bottle['pending']}",
        );
        if (bottle['paid'] > 0) {
          text(
            "${bottle['paid']} con depósito de ${money(bottle['deposit'])} c/u",
          );
        }
      }
    }
    out.add(rule);
    if (deposit > 0) {
      amount('Productos', gross);
      amount('Depósito de envases', deposit);
    }
    amount(refunded > 0 ? 'TOTAL ORIGINAL' : 'TOTAL MXN', gross + deposit);
    if (bottles.isNotEmpty) {
      text('Conserva el ticket para devolver envases en esta sucursal.');
      if (s['ref'] is String && RegExp(r'^PT1[0-9A-F]{32}$').hasMatch(s['ref'])) {
        text(s['ref']);
      }
    }
    text("Pago / ${s['method']}");
    if (credit != null) {
      amount('Efectivo inicial', received);
      amount('Fiado inicial', credit['original'] ?? gross - received);
    } else {
      if (s['method'] == 'Mixto') {
        final applied = paymentsOf(s);
        for (final method in methods) {
          if ((applied[method] ?? 0) > 0) amount(method, applied[method]!);
        }
      }
      if (s['exchangeOf'] != null) {
        text("Cambio del ticket #${s['exchangeOf']}");
        if (s['allowance'] != null) amount('Valor del cambio', s['allowance']);
      } else if (s['deposit'] != null) {
        amount('Abonos del apartado', s['deposit']);
      } else if (received > gross) {
        amount('Recibido', received + deposit);
        amount('Cambio', received - gross);
      }
    }
    if (refunded > 0) {
      out.add(rule);
      final exchange = events.any((r) => r['replacement'] != null);
      text(
        (exchange ? 'Cambio' : 'Devolución') +
            (refunded == gross ? ' total' : ' parcial'),
      );
      amount('Productos devueltos', refunded);
      int cash = 0, reduction = 0, cancelled = 0;
      for (final refund in events) {
        for (final item in rows(refund['lines'] ?? [])) {
          text("- ${displayQty(item, item['qty'])} ${item['name']}");
        }
        if (refund['replacement'] != null) {
          text("Cambio por #${refund['replacement']}");
        }
        cash += (refund['payments']?['Efectivo'] as int?) ?? 0;
        reduction += (refund['creditReduction'] as int?) ?? 0;
        cancelled += (refund['waivedReduction'] as int?) ?? 0;
      }
      if (credit != null) {
        if (reduction > cancelled) {
          amount('Aplicado al saldo', reduction - cancelled);
        }
        if (cancelled > 0) amount('Ajuste cancelado', cancelled);
        if (cash > 0) amount('Efectivo devuelto', cash);
      }
      amount(deposit > 0 ? 'PRODUCTOS NETOS' : 'TOTAL NETO', gross - refunded);
      if (deposit > 0) text('El reembolso del depósito se registra aparte.');
    }
    if (credit != null) {
      out.add(rule);
      if (waived(s) > 0) amount('Ajuste a favor', waived(s));
      amount(
        'Pago neto con abonos',
        gross - refunded - waived(s) - outstanding(s),
      );
      amount('SALDO DEL TICKET', outstanding(s));
      if (outstanding(s) > 0) {
        text('Vence el ${creditDate(credit['due'])}');
      } else {
        text('Sin saldo pendiente');
      }
    }
    if (s['rewardStep'] != null && credit == null) {
      final points = awardedPoints(s, refunded);
      if (points > 0) text('Puntos Wallet / $points');
    }
    out.add(rule);
    text('MXN / No es factura fiscal', true);
    return out;
  }
}

const _cp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»';
int _glyph(String ch) {
  final n = ch.codeUnitAt(0);
  if (n < 32 || (n >= 127 && n < 160)) {
    throw const FormatException('Carácter de control no válido.');
  }
  if (n < 127) return n;
  final code = _cp437.indexOf(ch);
  if (code >= 0) return code + 128;
  return const {'Á': 65, 'Í': 73, 'Ó': 79, 'Ú': 85}[ch] ?? 63;
}

Uint8List thermalBytes(List<String> lines, int width, {required bool pulse}) {
  if (!const [58, 80].contains(width) ||
      lines.isEmpty ||
      lines.length > 2000 ||
      lines.any((line) => line.length > (width == 58 ? 32 : 48))) {
    throw const FormatException('Usa la impresión del sistema.');
  }
  return Uint8List.fromList([
    27,
    64,
    27,
    116,
    0,
    for (final line in lines) ...[...line.split('').map(_glyph), 10],
    27,
    100,
    4,
    29,
    86,
    1,
    if (pulse) ...[27, 112, 0, 25, 250],
  ]);
}

typedef PrinterOpener = Future<Socket> Function(InternetAddress, int);
Future<Socket> _open(InternetAddress ip, int port) =>
    Socket.connect(ip, port, timeout: const Duration(seconds: 4));

// A completed socket write does not certify that the printer has paper.
// Never repeat a send after an ambiguous timeout.
Future<void> sendThermal(
  String ip,
  Uint8List bytes, {
  PrinterOpener open = _open,
}) async {
  if (!printerAddress(ip)) throw const FormatException('Revisa la IP privada.');
  final link = await open(
    InternetAddress(ip, type: InternetAddressType.IPv4),
    9100,
  );
  const timeout = Duration(seconds: 4);
  try {
    link.add(bytes);
    await link.flush().timeout(timeout);
    await link.close().timeout(timeout);
  } finally {
    link.destroy();
  }
}

PdfPageFormat rollFormat(int width, int count) => PdfPageFormat(
  width * PdfPageFormat.mm,
  (count * 10 + 20).toDouble(),
  marginAll: 0,
);
Future<Uint8List> thermalPdf(List<String> lines, int width) async {
  final pdf = pw.Document(title: 'Cobrario', author: 'Cobrario');
  final normal = pw.Font.courier();
  for (var i = 0; i < lines.length; i += 72) {
    final group = lines.skip(i).take(72).toList();
    pdf.addPage(
      pw.Page(
        pageFormat: rollFormat(width, group.length),
        build: (_) => pw.Padding(
          padding: const pw.EdgeInsets.all(8),
          child: pw.Column(
            crossAxisAlignment: pw.CrossAxisAlignment.start,
            children: [
              for (final line in group)
                pw.SizedBox(
                  height: 10,
                  child: pw.Text(
                    line,
                    style: pw.TextStyle(
                      font: normal,
                      fontSize: width == 58 ? 7.4 : 7.0,
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
  return pdf.save();
}
