import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import 'reader_link.dart';
import 'wallet.dart';

// Keep updating the last sighting while the item stays in the frame. A fixed
// cooldown alone would charge it repeatedly if the cashier stopped moving.
class ReadGate {
  String? _code;
  int _seen = 0;
  bool accept(String code, int now) {
    final repeated = code == _code && now - _seen < 1300;
    _seen = now;
    _code = code;
    return !repeated;
  }
}

bool isReceipt(String code) =>
    RegExp(r'^PT1[A-F0-9]{32}$', caseSensitive: false).hasMatch(code.trim());

Future<String?> scanCatalogCode(BuildContext context) {
  var read = false;
  return Navigator.push<String>(
    context,
    MaterialPageRoute(
      builder: (ctx) => Scaffold(
        appBar: AppBar(title: const Text('Escanear producto')),
        body: SafeArea(
          child: Center(
            child: SizedBox(
              height: 320,
              child: ScanView(
                onRead: (code) {
                  if (read) return;
                  read = true;
                  Navigator.pop(ctx, code);
                },
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

class ScanView extends StatefulWidget {
  final bool qr;
  final bool acceptReceipt;
  final bool blocked;
  final ValueChanged<String> onRead;
  final String hint;
  const ScanView({
    super.key,
    required this.onRead,
    this.qr = false,
    this.acceptReceipt = false,
    this.blocked = false,
    this.hint = 'Centra el código de barras',
  });
  @override
  State<ScanView> createState() => _ScanViewState();
}

class _ScanViewState extends State<ScanView> with WidgetsBindingObserver {
  final controller = MobileScannerController(
    detectionTimeoutMs: 160,
    cameraResolution: const Size(1280, 720),
    formats: const [
      BarcodeFormat.ean8,
      BarcodeFormat.ean13,
      BarcodeFormat.upcA,
      BarcodeFormat.upcE,
      BarcodeFormat.code128,
      BarcodeFormat.code39,
      BarcodeFormat.code93,
      BarcodeFormat.itf14,
      BarcodeFormat.codabar,
      BarcodeFormat.qrCode,
    ],
  );
  final gate = ReadGate();
  final clock = Stopwatch();
  bool paused = false;
  bool active = true;
  @override
  void initState() {
    super.initState();
    controller.addListener(syncClock);
    WidgetsBinding.instance.addObserver(this);
  }

  // Time spent reviewing a ticket is not evidence that the cashier has
  // removed the barcode from the camera. Count visible scan time only.
  void syncClock() {
    if (active && !paused && controller.value.isRunning) {
      clock.start();
    } else {
      clock.stop();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    controller.removeListener(syncClock);
    unawaited(controller.dispose());
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!mounted) return;
    active = state == AppLifecycleState.resumed;
    syncClock();
    if (!controller.value.hasCameraPermission ||
        paused ||
        ModalRoute.isCurrentOf(context) != true) {
      return;
    }
    if (!active) {
      unawaited(controller.stop());
    } else if (!controller.value.isStarting && !controller.value.isRunning) {
      unawaited(controller.start());
    }
  }

  void detected(BarcodeCapture capture) {
    if (!mounted ||
        widget.blocked ||
        paused ||
        !active ||
        ModalRoute.isCurrentOf(context) != true) {
      return;
    }
    final candidates = capture.barcodes
        .where(
          (b) =>
              widget.qr == (b.format == BarcodeFormat.qrCode) ||
              widget.acceptReceipt &&
                  (isReceipt(b.rawValue ?? '') ||
                      isWalletCode(b.rawValue ?? '')),
        )
        .map((b) => b.rawValue?.trim())
        .whereType<String>()
        .where((v) => widget.qr ? v.isNotEmpty : validProductCode(v))
        .toSet();
    if (candidates.length != 1) return;
    final value = candidates.single;
    if (gate.accept(value, clock.elapsedMilliseconds)) widget.onRead(value);
  }

  void toggle() => setState(() => paused = !paused);

  Widget cameraError(BuildContext context, MobileScannerException error) {
    final denied = error.errorCode == MobileScannerErrorCode.permissionDenied;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(
              Icons.no_photography_outlined,
              size: 26,
              color: Colors.white,
            ),
            const SizedBox(height: 6),
            Text(
              denied
                  ? 'Permite el uso de la cámara en los ajustes de Cobrario.'
                  : 'No se pudo abrir la cámara.',
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.white),
            ),
            TextButton(
              onPressed: () => controller.start(),
              child: const Text(
                'Reintentar',
                style: TextStyle(
                  color: Colors.white,
                  decoration: TextDecoration.underline,
                  decorationColor: Colors.white,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (ModalRoute.isCurrentOf(context) != true) {
      return const ColoredBox(color: Color(0xff162036));
    }
    return ClipRRect(
      borderRadius: BorderRadius.circular(18),
      child: ColoredBox(
        color: const Color(0xff162036),
        child: LayoutBuilder(
          builder: (ctx, b) {
            final width = widget.qr
                ? math.min(b.maxWidth * .74, b.maxHeight * .68)
                : b.maxWidth * .82;
            final height = widget.qr
                ? width
                : math.min(b.maxHeight * .51, width * .45);
            final frame = Rect.fromCenter(
              center: Offset(b.maxWidth / 2, b.maxHeight / 2 - 7),
              width: width,
              height: height,
            );
            return Stack(
              fit: StackFit.expand,
              children: [
                if (!paused)
                  MobileScanner(
                    controller: controller,
                    onDetect: detected,
                    errorBuilder: cameraError,
                    tapToFocus: true,
                    scanWindow: frame,
                    placeholderBuilder: (_) => const Center(
                      child: CircularProgressIndicator.adaptive(
                        backgroundColor: Colors.white,
                      ),
                    ),
                  ),
                ValueListenableBuilder(
                  valueListenable: controller,
                  builder: (_, state, child) {
                    if (paused) {
                      return Center(
                        child: TextButton.icon(
                          onPressed: toggle,
                          icon: const Icon(Icons.play_arrow),
                          label: const Text('Reanudar cámara'),
                          style: TextButton.styleFrom(
                            foregroundColor: Colors.white,
                          ),
                        ),
                      );
                    }
                    if (!state.isRunning) return const SizedBox.shrink();
                    return Stack(
                      fit: StackFit.expand,
                      children: [
                        IgnorePointer(
                          child: CustomPaint(painter: _Brackets(frame)),
                        ),
                        Positioned(
                          left: 8,
                          top: 6,
                          child: IconButton.filled(
                            tooltip: 'Pausar cámara',
                            onPressed: toggle,
                            style: IconButton.styleFrom(
                              backgroundColor: Colors.black54,
                              foregroundColor: Colors.white,
                            ),
                            icon: const Icon(Icons.pause, size: 20),
                          ),
                        ),
                        if (state.torchState != TorchState.unavailable)
                          Positioned(
                            right: 8,
                            top: 6,
                            child: IconButton.filled(
                              tooltip: 'Linterna',
                              onPressed: controller.toggleTorch,
                              style: IconButton.styleFrom(
                                backgroundColor: Colors.black54,
                                foregroundColor: Colors.white,
                              ),
                              icon: Icon(
                                state.torchState == TorchState.on
                                    ? Icons.flash_on
                                    : Icons.flash_off,
                                size: 20,
                              ),
                            ),
                          ),
                        Positioned(
                          bottom: 9,
                          left: 8,
                          right: 8,
                          child: Center(
                            child: DecoratedBox(
                              decoration: BoxDecoration(
                                color: Colors.black54,
                                borderRadius: BorderRadius.circular(18),
                              ),
                              child: Padding(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 12,
                                  vertical: 5,
                                ),
                                child: Text(
                                  widget.hint,
                                  textAlign: TextAlign.center,
                                  style: const TextStyle(
                                    color: Colors.white,
                                    fontSize: 13,
                                    fontWeight: FontWeight.w500,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ],
                    );
                  },
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _Brackets extends CustomPainter {
  final Rect frame;
  _Brackets(this.frame);
  @override
  void paint(Canvas c, Size s) {
    c.drawPath(
      Path()
        ..fillType = PathFillType.evenOdd
        ..addRect(Offset.zero & s)
        ..addRRect(RRect.fromRectAndRadius(frame, const Radius.circular(12))),
      Paint()..color = Colors.black38,
    );
    final paint = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round;
    for (final x in [-1, 1]) {
      for (final y in [-1, 1]) {
        c.save();
        c.translate(
          x == 1 ? frame.left : frame.right,
          y == 1 ? frame.top : frame.bottom,
        );
        c.scale(x.toDouble(), y.toDouble());
        c.drawPath(
          Path()
            ..moveTo(0, 24)
            ..lineTo(0, 11)
            ..quadraticBezierTo(0, 0, 11, 0)
            ..lineTo(24, 0),
          paint,
        );
        c.restore();
      }
    }
  }

  @override
  bool shouldRepaint(_Brackets old) => old.frame != frame;
}
