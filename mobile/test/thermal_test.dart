import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/thermal.dart';
import 'package:point/thermal_ticket.dart';
import 'package:point/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

const sale = <String, dynamic>{
  'id': 12,
  'box': 0,
  'method': 'Fiado',
  'received': 2000,
  'total': 12000,
  'at': 1700000000000,
  'sellerId': 'privado',
  'paymentRef': 'privado',
  'credit': <String, dynamic>{
    'id': 781245,
    'due': '2030-02-11',
    'original': 10000,
    'outstanding': 6000,
  },
  'lines': [
    <String, dynamic>{
      'name': 'Piña\x1bp\n',
      'cost': 53823,
      'unit': 'kg',
      'qty': 500,
      'price': 24000,
    },
  ],
};

const scope = 'tenant:centro';
const address = '192.168.2.40';
const pulse = '\x1bp\x00\x19\xfa';

Future<void> tap(WidgetTester tester, String text) async {
  final target = find.text(text);
  await tester.ensureVisible(target);
  await tester.pumpAndSettle();
  await tester.tap(target);
  await tester.pumpAndSettle();
}

void main() {
  test('Private IPv4, scoped settings, invalid formats and control bytes', () {
    expect(printerKey(scope), isNot(printerKey('tenant:otra')));
    expect(printerKey(scope), isNot(printerKey('otro:centro')));
    for (final ip in [address, '10.0.1.8', '172.16.1.1', '172.31.10.10']) {
      expect(printerAddress(ip), isTrue);
    }
    for (final ip in [
      '8.8.8.8',
      '127.0.0.1',
      '::1',
      '10.0.1.255',
      '172.33.0.1',
      '10.1.2.3:9100',
      '192.168.01.2',
      'printer',
    ]) {
      expect(printerAddress(ip), isFalse);
    }
    expect(
      PrinterSettings.parse('{"width":80,"address":"8.8.8.8","drawer":true}')
          .drawer,
      isFalse,
    );
    expect(PrinterSettings.parse('bad').width, 58);
    expect(
      () => thermalBytes(['\x1bp'], 58, pulse: false),
      throwsFormatException,
    );
    expect(
      () => thermalBytes(['A' * 33], 58, pulse: false),
      throwsFormatException,
    );
    expect(
      () => thermalBytes(['A' * 49], 80, pulse: false),
      throwsFormatException,
    );
    expect(
      () => thermalBytes(List.filled(2001, 'a'), 80, pulse: false),
      throwsFormatException,
    );
  });

  test(
    'Los tickets térmicos conservan la presentación al ajustar nombres largos',
    () {
      final name = "${'Leche'.padRight(143, 'x')} 500 ml";
      final receipt = ThermalReceipt(
        store: 'Prueba',
        branch: 'Centro',
        sale: {
          ...sale,
          'lines': [
            {
              ...(sale['lines'] as List).first as Map<String, dynamic>,
              'name': name,
            },
          ],
        },
      );
      for (final width in [58, 80]) {
        final lines = receipt.render(width);
        expect(
          lines.join().replaceAll(' ', ''),
          contains(name.replaceAll(' ', '')),
        );
        expect(thermalBytes(lines, width, pulse: false), isNotEmpty);
      }
    },
  );

  test('Fiado, weight, copy, returns and valid thermal PDFs', () async {
    const receipt = ThermalReceipt(store: 'Café', branch: 'Centro', sale: sale);
    expect(receipt.cashSale, isTrue);
    expect(
      ThermalReceipt(
        store: '',
        branch: '',
        sale: {...sale, 'received': 0},
      ).cashSale,
      isFalse,
    );
    for (final width in [58, 80]) {
      final lines = receipt.render(width, copy: true);
      final text = lines.join('\n');
      expect(lines.every((l) => l.length <= (width == 58 ? 32 : 48)), isTrue);
      expect(text, contains('COPIA'));
      expect(text, contains('11/02/2030'));
      expect(text, contains(r'0.5 kg x $240.00'));
      expect(text, contains(r'$60.00'));
      expect(text, isNot(matches(RegExp('privado|53823|781245|\x1b'))));
      final bytes = await thermalPdf([
        ...lines,
        ...List.filled(100, 'Piña'),
      ], width);
      expect(String.fromCharCodes(bytes.take(5)), '%PDF-');
      final back = ThermalReceipt(
        store: 'Café',
        branch: 'Centro',
        sale: {
          ...sale,
          'credit': <String, dynamic>{'outstanding': 0, 'original': 10000},
        },
        refunds: const [
          <String, dynamic>{
            'total': 12000,
            'creditReduction': 6000,
            'waivedReduction': 500,
            'payments': {'Efectivo': 6000},
          },
        ],
      );
      expect(back.cashSale, isFalse);
      final printed = back.render(width).join('\n');
      expect(printed, contains('Devolución total'));
      expect(printed, contains('Aplicado al saldo'));
      expect(printed, contains(r'$55.00'));
      expect(printed, contains('Ajuste cancelado'));
      expect(printed, contains('Efectivo devuelto'));
      expect(printed, isNot(contains('Vence el')));
    }
    final statement = const ThermalReceipt(
      store: 'Café',
      branch: 'Centro',
      title: 'Corte de caja',
      lines: ['Caja 1', r'Efectivo $20.00'],
    );
    expect(statement.cashSale, isFalse);
    expect(statement.render(80).join(), contains('Corte de caja'));
  });

  test(
    'Local TCP receiver sees CP437, one pulse, safe copy, and no retries',
    () async {
      final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      final port = server.port;
      final received = server.take(2).asyncMap((link) async {
        final bytes = await link.fold<List<int>>(
          <int>[],
          (all, b) => all..addAll(b),
        );
        link.destroy();
        return String.fromCharCodes(bytes);
      }).toList();
      int connections = 0;
      Future<Socket> local(InternetAddress ip, int service) {
        connections++;
        expect(ip.address, address);
        expect(service, 9100);
        return Socket.connect(InternetAddress.loopbackIPv4, port);
      }

      for (final first in [true, false]) {
        await sendThermal(
          address,
          thermalBytes(['Piña'], 58, pulse: first),
          open: local,
        );
      }
      final results = await received.timeout(const Duration(seconds: 5));
      expect(results[0], contains('Pi\xa4a'));
      expect(results[0], endsWith(pulse));
      expect(results[1], isNot(contains(pulse)));
      await server.close();
      await expectLater(
        sendThermal(address, Uint8List(0), open: local),
        throwsA(isA<SocketException>()),
      );
      expect(connections, 3);
    },
  );

  testWidgets(
    'Lost authorization prints the ticket without pulsing the drawer',
    (tester) async {
      final sent = <String>[];
      var claims = 0;
      SharedPreferences.setMockInitialValues({
        printerKey(scope): PrinterSettings(
          address: address,
          drawer: true,
        ).encode(),
      });
      await tester.pumpWidget(
        MaterialApp(
          theme: pointTheme(Brightness.dark),
          home: Scaffold(
            body: Thermal(
              scope: scope,
              store: 'Café',
              branch: 'Centro',
              sale: sale,
              fresh: true,
              reserveDrawer: () async {
                claims++;
                throw const SocketException('lost');
              },
              send: (ip, data) async {
                sent.add(String.fromCharCodes(data));
              },
            ),
          ),
        ),
      );
      await tap(tester, 'Imprimir ticket');
      await tap(tester, 'Imprimir y abrir cajón');
      expect(find.textContaining('No se autorizó el cajón'), findsOneWidget);
      await tap(tester, 'Imprimir copia');
      expect(claims, 1);
      expect(sent.length, 2);
      expect(sent.join(), isNot(contains(pulse)));
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'A failed first send cannot repeat the pulse, even after reopening the same sale',
    (tester) async {
      final sent = <String>[];
      var claimed = 0;
      SharedPreferences.setMockInitialValues({
        printerKey(scope): PrinterSettings(
          address: address,
          drawer: true,
        ).encode(),
      });
      await tester.pumpWidget(
        MaterialApp(
          theme: pointTheme(Brightness.light),
          home: Scaffold(
            body: Thermal(
              scope: scope,
              store: 'Café',
              branch: 'Centro',
              sale: sale,
              fresh: true,
              reserveDrawer: () async {
                claimed++;
                return true;
              },
              send: (ip, data) async {
                expect(ip, address);
                sent.add(String.fromCharCodes(data));
                if (sent.length == 1) throw const SocketException('lost');
              },
            ),
          ),
        ),
      );
      await tap(tester, 'Imprimir ticket');
      await tap(tester, 'Imprimir y abrir cajón');
      expect(find.textContaining('No se confirmó'), findsOneWidget);
      await tap(tester, 'Imprimir copia');
      await tester.tap(find.byTooltip('Cerrar'));
      await tester.pumpAndSettle();
      await tap(tester, 'Reimprimir ticket');
      await tap(tester, 'Imprimir copia');
      expect(claimed, 1);
      expect(sent.first, endsWith(pulse));
      expect(sent.length, 3);
      for (final copy in sent.skip(1)) {
        expect(copy, isNot(contains(pulse)));
        expect(copy, contains('COPIA'));
      }
      expect(tester.takeException(), isNull);
    },
  );
}
