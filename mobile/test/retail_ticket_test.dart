import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:point/ticket.dart';
import 'package:point/thermal_ticket.dart';

void main() {
  final sale = <String, dynamic>{
    'id': 47,
    'at': DateTime(2026, 12, 30, 14).millisecondsSinceEpoch,
    'box': 0,
    'method': 'Efectivo',
    'ref': 'PT100000000000000000000000000000047',
    'total': 8300,
    'depositTotal': 400,
    'received': 9600,
    'payments': {'Efectivo': 8300},
    'lines': [
      <String, dynamic>{
        'id': 7,
        'name': 'Refresco de naranja',
        'price': 1200,
        'cost': 600,
        'qty': 8,
        'total': 8300,
        'pack': <String, dynamic>{
          'name': 'Paquete',
          'size': 6,
          'price': 5900,
          'count': 1,
          'code': 'interno',
        },
      },
    ],
    'containers': [
      <String, dynamic>{
        'id': 7,
        'returned': 5,
        'pending': 1,
        'paid': 2,
        'deposit': 200,
      },
    ],
  };
  for (final width in [58, 80]) {
    test('Paquete y dos sueltas, envases y cambio a $width mm', () async {
      final receipt = ThermalReceipt(
        sale: sale,
        branch: 'Centro',
        store: 'Mi tienda',
      );
      final parts = receipt.render(width);
      expect(
        parts.every((line) => line.length <= (width == 58 ? 32 : 48)),
        isTrue,
      );
      final text = parts.join(' ').replaceAll(RegExp(r'\s+'), ' ');
      for (final label in [
        r'1 x Paquete de 6 $59.00',
        r'2 x $12.00 $24.00',
        'Entregados 5',
        'Pendientes 1',
        r'2 con depósito de $2.00 c/u',
        r'Productos $83.00',
        r'Depósito de envases $4.00',
        r'TOTAL MXN $87.00',
        r'Recibido $100.00',
        r'Cambio $13.00',
      ]) {
        expect(text, contains(label));
      }
      expect(text, isNot(contains('interno')));
      expect(thermalBytes(parts, width, pulse: false), isNotEmpty);
      expect((await thermalPdf(parts, width)).length, greaterThan(500));
      expect(
        ThermalReceipt(
          sale: sale,
          branch: 'Centro',
          store: 'Mi tienda',
          credited: 8300,
        ).render(width).join(' '),
        contains('PRODUCTOS NETOS'),
      );
    });
  }
  test('Ticket digital con el comprobante original de envases', () async {
    final pdf = await ticketPdf(
      sale,
      'Abarrotes del Centro',
      false,
      reference: sale['ref'],
    );
    expect(pdf.length, greaterThan(1800));
    if (const bool.fromEnvironment('POINT_RETAIL_PDF')) {
      final out = File('build/marketing/envases-ejemplo.pdf');
      await out.parent.create(recursive: true);
      await out.writeAsBytes(pdf);
    }
  });
}
