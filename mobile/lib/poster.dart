import 'dart:convert';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import 'package:qr_flutter/qr_flutter.dart'
    show QrCode, QrErrorCorrectLevel, QrImage, QrImageView;

import 'store.dart';
import 'theme.dart';

// Use the same vector artwork at every paper size and keep the quiet zone clear.
Future<String> posterSvg(String url, String shop) async {
  final template = await rootBundle.loadString('assets/cartel.svg');
  final qr = QrImage(
    QrCode.fromData(data: url, errorCorrectLevel: QrErrorCorrectLevel.M),
  );
  final path = StringBuffer();
  for (var y = 0; y < qr.moduleCount; y++) {
    for (var x = 0; x < qr.moduleCount;) {
      if (!qr.isDark(y, x)) {
        x++;
        continue;
      }
      final left = x;
      while (x < qr.moduleCount && qr.isDark(y, x)) {
        x++;
      }
      path.write('M$left ${y}h${x - left}v1H${left}Z');
    }
  }
  return template
      .replaceFirst('__MODULES__', path.toString())
      .replaceFirst('__SCALE__', (200 / qr.moduleCount).toString())
      .replaceFirst('__SIZE__', min(13.0, 340 / max(1, shop.length)).toString())
      .replaceFirst('__SHOP__', const HtmlEscape().convert(shop.trim()));
}

Future<Uint8List> posterPdf(
  String svg, {
  PdfPageFormat format = PdfPageFormat.letter,
}) async {
  final doc = pw.Document(title: 'Cobrario Wallet · Registro', author: 'Cobrario');
  final width = min(
    162 * PdfPageFormat.mm,
    min(format.availableWidth, format.availableHeight * 432 / 604),
  );
  doc.addPage(
    pw.Page(
      pageFormat: format,
      margin: pw.EdgeInsets.zero,
      build: (_) => pw.Center(
        child: pw.SvgImage(
          svg: svg,
          width: width,
          height: width * 604 / 432,
          customFontLookup: (_, _, weight) =>
              weight == 'bold' || weight == '700'
              ? pw.Font.helveticaBold()
              : pw.Font.helvetica(),
        ),
      ),
    ),
  );
  return doc.save();
}

Future<void> showWalletSignup(BuildContext context, Store db) {
  final url = db.walletApi.signup();
  return showModalBottomSheet<void>(
    context: context,
    useSafeArea: true,
    isScrollControlled: true,
    builder: (ctx) => SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(22, 12, 22, 20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(
                  Icons.account_balance_wallet_outlined,
                  color: context.accent,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    'Cobrario Wallet',
                    style: Theme.of(ctx).textTheme.titleLarge,
                  ),
                ),
                IconButton(
                  tooltip: 'Cerrar',
                  icon: const Icon(Icons.close),
                  onPressed: () => Navigator.pop(ctx),
                ),
              ],
            ),
            const Text(
              'El comprador escanea este QR con su celular. Un solo registro sirve para todas las tiendas.',
              style: TextStyle(fontSize: 16),
            ),
            FutureBuilder<String>(
              future: url,
              builder: (context, data) {
                if (data.hasError) {
                  return Padding(
                    padding: EdgeInsets.symmetric(vertical: 20),
                    child: Text(
                      'Sin conexión a Wallet. Revisa el enlace con la Mac y vuelve a intentarlo.',
                      style: TextStyle(color: context.scheme.error),
                    ),
                  );
                }
                if (!data.hasData) return const LinearProgressIndicator();
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: QrImageView(
                        data: data.data!,
                        size: 244,
                        backgroundColor: Colors.white,
                        semanticsLabel: 'Registro en Cobrario Wallet',
                      ),
                    ),
                    const Text(
                      'Demo local · Usa el mismo Wi-Fi y datos ficticios.',
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 20),
                    FilledButton(
                      onPressed: () => Navigator.pop(ctx),
                      child: const Text('Listo'),
                    ),
                    TextButton.icon(
                      onPressed: () => showStorePoster(ctx, db),
                      icon: const Icon(Icons.print_outlined),
                      label: const Text('Imprimir o compartir cartel'),
                    ),
                  ],
                );
              },
            ),
          ],
        ),
      ),
    ),
  );
}

Future<void> showStorePoster(BuildContext context, Store db) =>
    showModalBottomSheet<void>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      builder: (_) => _StorePoster(db),
    );

class _StorePoster extends StatefulWidget {
  final Store db;
  const _StorePoster(this.db);
  @override
  State<_StorePoster> createState() => _StorePosterState();
}

class _StorePosterState extends State<_StorePoster> {
  String? svg, error;
  Uint8List? preview;
  bool busy = false;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final url = await widget.db.walletApi.signup();
      final artwork = await posterSvg(url, widget.db.shop['name']);
      final sample = await posterPdf(
        artwork,
        format: const PdfPageFormat(432, 604),
      );
      final raster = await Printing.raster(sample, pages: [0], dpi: 144).first;
      preview = await raster.toPng();
      svg = artwork;
    } catch (_) {
      error = 'No se pudo preparar el cartel. Revisa el Wi-Fi de la caja.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> output({bool share = false}) async {
    if (busy || svg == null) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (share) {
        await Printing.sharePdf(
          bytes: await posterPdf(svg!),
          filename: 'Cobrario-registro.pdf',
        );
      } else {
        await Printing.layoutPdf(
          name: 'Cobrario Wallet · Registro',
          format: PdfPageFormat.letter,
          onLayout: (format) => posterPdf(svg!, format: format),
        );
      }
    } catch (_) {
      error = 'No se pudo abrir la impresión. Intenta compartir el PDF.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 8, 20, 18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'Cartel de registro',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
              ),
              IconButton(
                tooltip: 'Cerrar cartel',
                onPressed: () => Navigator.pop(context),
                icon: const Icon(Icons.close),
              ),
            ],
          ),
          if (error != null)
            Text(error!, style: TextStyle(color: context.scheme.error)),
          if (preview != null) ...[
            Image.memory(
              preview!,
              height: min(415.0, MediaQuery.sizeOf(context).height * .47),
              fit: BoxFit.contain,
              semanticLabel: 'QR para registrar clientes',
            ),
            const SizedBox(height: 12),
            const Text(
              'Registro en Cobrario Wallet',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 5),
            const Text(
              'El comprador se registra en su dispositivo. Usa el mismo Wi-Fi que la demo de Wallet.',
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 5),
            Text(
              'Si cambia la dirección de la demo, vuelve a imprimir el cartel.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13, color: context.muted),
            ),
            const SizedBox(height: 18),
            FilledButton.icon(
              onPressed: busy ? null : output,
              icon: const Icon(Icons.print_outlined),
              label: const Text('Imprimir cartel'),
            ),
            TextButton.icon(
              onPressed: busy ? null : () => output(share: true),
              icon: const Icon(Icons.ios_share),
              label: const Text('Compartir PDF'),
            ),
          ] else if (busy)
            const LinearProgressIndicator()
          else
            OutlinedButton(onPressed: load, child: const Text('Reintentar')),
        ],
      ),
    ),
  );
}
