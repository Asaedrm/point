import 'dart:io';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/ticket.dart';
import 'package:point/store.dart';

void main() {
  test('El enlace sirve un único PDF y se cierra con el ticket', () async {
    final lines = [
      {'name': 'Refresco Cola 600 ml', 'price': 2000, 'qty': 1, 'total': 2000},
      {'name': 'Leche entera 1 L', 'price': 2850, 'qty': 1, 'total': 2850},
    ];
    final sale = <String, dynamic>{
      'id': 9003,
      'at': DateTime(2026, 12, 24, 15).millisecondsSinceEpoch,
      'box': 0,
      'method': 'Efectivo',
      'lines': lines,
      'received': 5000,
      'total': 4850,
    };
    final pdf = await ticketPdf(
      sale,
      'Sucursal Centro',
      false,
      reference: 'PT100112233445566778899AABBCCDDEEFF',
    );
    expect(ascii.decode(pdf.take(5).toList()), '%PDF-');
    final link = await LocalTicket.start(
      InternetAddress.loopbackIPv4,
      pdf,
      9003,
    );
    final url = Uri.parse(link.url);
    final client = HttpClient();
    addTearDown(() => client.close(force: true));
    try {
      final wrong = await (await client.getUrl(url.resolve('/ticket-9003.pdf')))
          .close();
      expect(wrong.statusCode, 404);
      await wrong.drain<void>();
      final response = await (await client.getUrl(url)).close();
      expect(response.statusCode, 200);
      expect(response.headers.contentType?.mimeType, 'application/pdf');
      expect(
        response.headers.value('content-disposition'),
        contains('attachment'),
      );
      expect(await response.expand((e) => e).toList(), pdf);
    } finally {
      await link.close();
    }
    await expectLater(client.getUrl(url), throwsA(isA<SocketException>()));
    final items = List.generate(
      42,
      (i) => <String, dynamic>{
        'name':
            'Café de grano tostado y molido, presentación familiar ${i + 1}',
        'price': 8900,
        'qty': 2,
        'total': 17800,
      },
    );
    final long = await ticketPdf(
      {
        ...sale,
        'lines': items,
        'total': total(items),
        'received': total(items),
      },
      'Sucursal Norte',
      true,
      reference: 'PT100112233445566778899AABBCCDDEEFF',
      credited: total(items),
    );
    expect(long.length, greaterThan(pdf.length));
    final dir = Platform.environment['POINT_SAMPLES_DIR'];
    if (dir != null) {
      await File('$dir/mobile.pdf').writeAsBytes(pdf);
      await File('$dir/mobile-long.pdf').writeAsBytes(long);
    }
  });
}
