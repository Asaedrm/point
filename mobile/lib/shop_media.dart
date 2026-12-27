import 'dart:convert';
import 'dart:math' as math;

import 'package:file_selector/file_selector.dart';
import 'package:flutter/foundation.dart';
import 'package:image/image.dart' as im;
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

const shopImageLimit = 8 * 1024 * 1024;

Future<String?> chooseShopImage(bool logo) async {
  const photos = XTypeGroup(
    label: 'JPEG o PNG',
    extensions: ['jpg', 'jpeg', 'png'],
    mimeTypes: ['image/jpeg', 'image/png'],
    uniformTypeIdentifiers: ['public.jpeg', 'public.png'],
  );
  final file = await openFile(acceptedTypeGroups: const [photos]);
  if (file == null) return null;
  if (await file.length() > shopImageLimit) throw const FormatException();
  final bytes = await file.readAsBytes();
  return compute(prepareShopImage, (bytes, logo));
}

// Decode bounded inputs off the UI thread. JPEG downsampling avoids allocating
// the full-size camera photo. A fresh opaque raster drops EXIF, GPS and ICC.
String prepareShopImage((Uint8List, bool) request) {
  final (bytes, logo) = request;
  if (bytes.length < 16 || bytes.length > shopImageLimit) {
    throw const FormatException();
  }
  final jpeg = bytes[0] == 0xff && bytes[1] == 0xd8;
  final im.Decoder decoder = jpeg
      ? im.JpegDecoder(maxPixels: 24000000)
      : im.PngDecoder(maxPixels: 6000000);
  final info = decoder.startDecode(bytes);
  if (info == null ||
      info.width < 1 ||
      info.height < 1 ||
      info.numFrames > 1 ||
      math.max(info.width, info.height) > 8192 ||
      info.width * info.height > (jpeg ? 24000000 : 6000000)) {
    throw const FormatException();
  }
  final width = logo ? 256 : 1280;
  final height = logo ? 256 : 640;
  final scale = [
    8,
    4,
    2,
    1,
  ].firstWhere((n) => n == 1 || math.max(info.width, info.height) >= width * n);
  final source = jpeg && scale > 1
      ? im.JpegDecoder(scale: scale, maxPixels: 24000000).decode(bytes)
      : decoder.decodeFrame(0);
  if (source == null) throw const FormatException();
  final rotated = im.bakeOrientation(source);
  final ratio = math.min(
    1.0,
    math.min(width / rotated.width, height / rotated.height),
  );
  final resized = im.copyResize(
    rotated,
    width: math.max(1, (rotated.width * ratio).round()),
    height: math.max(1, (rotated.height * ratio).round()),
    interpolation: im.Interpolation.average,
  );
  var clean = im.Image(width: resized.width, height: resized.height);
  im.fill(clean, color: im.ColorRgb8(255, 255, 255));
  im.compositeImage(clean, resized);
  for (final quality in [87, 74, 60, 54]) {
    final encoded = im.encodeJpg(
      clean,
      quality: quality,
      chroma: im.JpegChroma.yuv420,
    );
    if (encoded.length <= (logo ? 24 : 90) * 1024) {
      return 'data:image/jpeg;base64,${base64Encode(encoded)}';
    }
    if (quality < 80 && clean.width > 2 && clean.height > 2) {
      clean = im.copyResize(
        clean,
        width: (clean.width * .75).round(),
        interpolation: im.Interpolation.average,
      );
    }
  }
  throw const FormatException();
}

Future<Uint8List> shopQrPdf(String url) {
  final document = pw.Document(title: 'Tienda en línea', author: 'Cobrario');
  document.addPage(
    pw.Page(
      pageFormat: PdfPageFormat.a5,
      build: (_) => pw.Center(
        child: pw.Column(
          mainAxisSize: pw.MainAxisSize.min,
          children: [
            pw.Text(
              'Haz tu pedido',
              style: pw.TextStyle(fontSize: 22, fontWeight: pw.FontWeight.bold),
            ),
            pw.SizedBox(height: 30),
            pw.BarcodeWidget(
              barcode: pw.Barcode.qrCode(),
              data: url,
              width: 195,
              height: 195,
              drawText: false,
            ),
            pw.SizedBox(height: 30),
            pw.Text(
              url,
              textAlign: pw.TextAlign.center,
              style: const pw.TextStyle(fontSize: 8),
            ),
            pw.SizedBox(height: 12),
            pw.Text('Recoge y paga en esta sucursal.'),
          ],
        ),
      ),
    ),
  );
  return document.save();
}
