import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:printing/printing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'point_sheet.dart';
import 'store.dart';
import 'theme.dart';
import 'thermal_ticket.dart';

/// Configuration when no document is supplied. Only a fresh sale can offer
/// the drawer. The server still authorizes each pulse before a direct send.
class Thermal extends StatefulWidget {
  final String store, branch, scope;
  final String? box, title;
  final RecordMap? sale;
  final List<RecordMap>? refunds;
  final int? credited;
  final bool? returned;
  final List<String>? lines;
  final bool fresh;
  final Future<bool> Function()? reserveDrawer;
  final Future<void> Function(String, Uint8List) send;
  const Thermal({
    super.key,
    required this.store,
    required this.branch,
    required this.scope,
    this.box,
    this.sale,
    this.credited,
    this.returned,
    this.refunds,
    this.title,
    this.lines,
    this.fresh = false,
    this.reserveDrawer,
    this.send = sendThermal,
  });

  @override
  State<Thermal> createState() => _ThermalState();
}

class _ThermalState extends State<Thermal> {
  bool used = false, opening = false;
  int generation = 0;
  @override
  void didUpdateWidget(Thermal old) {
    super.didUpdateWidget(old);
    if (old.scope != widget.scope ||
        old.sale?['id'] != widget.sale?['id'] ||
        old.sale?['at'] != widget.sale?['at'] ||
        old.title != widget.title) {
      generation++;
      used = false;
    }
  }

  Future<void> open() async {
    if (opening || widget.scope.isEmpty) return;
    opening = true;
    final current = generation;
    bool active() => mounted && generation == current;
    try {
      final key = printerKey(widget.scope);
      var settings = PrinterSettings();
      try {
        settings = PrinterSettings.parse(
          (await SharedPreferences.getInstance()).getString(key),
        );
      } catch (_) {
        /* Keep system printing available even with damaged preferences. */
      }
      if (!active()) return;
      final receipt = ThermalReceipt(
        store: widget.store,
        branch: widget.branch,
        box: widget.box,
        sale: widget.sale,
        lines: widget.lines,
        title: widget.title,
        credited: widget.credited,
        returned: widget.returned,
        refunds: widget.refunds,
      );
      if (!mounted) return;
      await showPointSheet<void>(
        context,
        builder: (_) => _PrinterSheet(
          receipt: receipt,
          settings: settings,
          storage: key,
          fresh: widget.fresh && !used,
          active: active,
          consume: () {
            if (active()) {
              setState(() => used = true);
            }
          },
          reserve: widget.reserveDrawer,
          send: widget.send,
        ),
      );
    } finally {
      opening = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final setup =
        widget.sale == null && widget.lines == null && widget.title == null;
    final copy = widget.sale != null && (!widget.fresh || used);
    return OutlinedButton.icon(
      onPressed: widget.scope.isEmpty ? null : open,
      icon: const Icon(Icons.print_outlined, size: 20),
      label: Text(
        setup
            ? 'Impresora térmica'
            : copy
            ? 'Reimprimir ticket'
            : 'Imprimir ticket',
      ),
    );
  }
}

class _PrinterSheet extends StatefulWidget {
  final ThermalReceipt receipt;
  final PrinterSettings settings;
  final String storage;
  final bool fresh;
  final bool Function() active;
  final VoidCallback consume;
  final Future<bool> Function()? reserve;
  final Future<void> Function(String, Uint8List) send;
  const _PrinterSheet({
    required this.receipt,
    required this.settings,
    required this.storage,
    required this.fresh,
    required this.active,
    required this.consume,
    required this.reserve,
    required this.send,
  });
  @override
  State<_PrinterSheet> createState() => _PrinterSheetState();
}

class _PrinterSheetState extends State<_PrinterSheet> {
  bool busy = false, used = false;
  String error = '', notice = '';
  PrinterSettings get p => widget.settings;
  ThermalReceipt get receipt => widget.receipt;
  bool get valid => printerAddress(p.address);
  bool get copy => receipt.sale != null && (!widget.fresh || used);
  bool get drawer =>
      valid && p.drawer && !copy && widget.reserve != null && receipt.cashSale;
  void edit(VoidCallback change) => setState(() {
    error = notice = '';
    change();
  });

  Future<void> save() async {
    if (busy || !widget.active()) return;
    if (p.address.isNotEmpty && !valid) {
      edit(
        () => error = 'Escribe una IPv4 privada o deja el campo vacío para usar el sistema.',
      );
      return;
    }
    edit(() => busy = true);
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!mounted || !widget.active()) return;
      if (!await prefs.setString(widget.storage, p.encode())) {
        throw StateError('Preferencias');
      }
      notice = 'Preferencias guardadas en este equipo para ${receipt.branch}.';
    } catch (_) {
      error = 'No se pudo guardar la configuración en este equipo.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> output(bool direct) async {
    if (busy || (direct && !valid)) return;
    if (!widget.active()) {
      edit(
        () => error = 'La caja cambió. Cierra esta vista y vuelve a abrir el comprobante.',
      );
      return;
    }
    final width = p.width, ip = p.address;
    final lines = receipt.render(width, copy: copy);
    if (direct && lines.length > 2000) {
      edit(
        () =>
            error = 'Usa la impresión del sistema para este comprobante largo.',
      );
      return;
    }
    final ask = direct && drawer;
    edit(() {
      busy = used = true;
    });
    widget.consume();
    try {
      if (direct) {
        bool pulse = false;
        if (ask) {
          try {
            pulse = await widget.reserve!();
          } catch (_) {
            pulse = false;
          }
        }
        if (!mounted || !widget.active()) return;
        await widget.send(ip, thermalBytes(lines, width, pulse: pulse));
        notice = pulse
            ? 'Ticket y pulso de cajón enviados. Verifica el papel.'
            : ask
            ? 'Ticket enviado. No se autorizó el cajón. Verifica el papel.'
            : 'Envío realizado sin abrir el cajón. Verifica el papel.';
      } else {
        final pdf = await thermalPdf(lines, width);
        if (!mounted || !widget.active()) return;
        final accepted = await Printing.layoutPdf(
          name: 'Cobrario · Comprobante',
          dynamicLayout: false,
          format: rollFormat(width, lines.length.clamp(1, 72)),
          onLayout: (_) async => pdf,
        );
        notice = accepted
            ? 'Impresión del sistema sin pulso de cajón.'
            : 'Impresión cancelada.';
      }
    } catch (_) {
      error = direct
          ? 'No se confirmó el envío. Revisa la IP, el Wi-Fi y el papel.${ask ? ' Comprueba el cajón, no se repetirá el pulso.' : ''}'
          : 'No se pudo abrir el diálogo de impresión.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    const gap = SizedBox(height: 12);
    final setup = receipt.setup;
    final lines = receipt.render(p.width, copy: copy);
    return PopScope(
      canPop: !busy,
      child: PointSheet(
        title: setup ? 'Impresora térmica' : receipt.title ?? 'Imprimir ticket',
        canClose: !busy,
        children: [
          Text('${receipt.branch} · Este equipo', style: context.note),
          gap,
          SegmentedButton<int>(
            segments: const [
              ButtonSegment(value: 58, label: Text('58 mm')),
              ButtonSegment(value: 80, label: Text('80 mm')),
            ],
            selected: {p.width},
            onSelectionChanged: busy
                ? null
                : (v) => edit(() => p.width = v.first),
          ),
          if (setup) ...[
            gap,
            TextFormField(
              initialValue: p.address,
              enabled: !busy,
              decoration: const InputDecoration(
                labelText: 'IP de la impresora ESC/POS',
                hintText: '192.168.1.50',
                counterText: '',
              ),
              keyboardType: TextInputType.url,
              autocorrect: false,
              maxLength: 15,
              onChanged: (v) => edit(() {
                p.address = v.trim();
                p.drawer = false;
              }),
            ),
            const SizedBox(height: 6),
            Text(
              'Usa una red privada de confianza. El envío por el puerto 9100 no está cifrado.',
              style: context.small,
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Abrir cajón al imprimir en efectivo'),
              value: p.drawer,
              onChanged: busy || !valid
                  ? null
                  : (v) => edit(() => p.drawer = v),
            ),
            Text(
              'Solo en la primera impresión directa de una venta autorizada. Cajón 1, pin 2. Las pruebas y copias se imprimen sin pulso.',
              style: context.small,
            ),
          ] else if (!valid) ...[
            gap,
            Text(
              'Para envío directo, configura la impresora en Cajas.',
              style: context.small,
            ),
          ],
          gap,
          Container(
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(12),
              color: Theme.of(context).scaffoldBackgroundColor,
              border: Border.all(color: context.scheme.outlineVariant),
            ),
            constraints: const BoxConstraints(maxHeight: 260),
            padding: const EdgeInsets.all(12),
            child: SingleChildScrollView(
              primary: false,
              child: Center(
                child: SingleChildScrollView(
                  primary: false,
                  scrollDirection: Axis.horizontal,
                  child: Container(
                    color: Colors.white,
                    padding: const EdgeInsets.all(12),
                    child: Text(
                      lines.join('\n'),
                      softWrap: false,
                      textDirection: TextDirection.ltr,
                      style: TextStyle(
                        fontFamily: 'monospace',
                        fontSize: p.width == 58 ? 12 : 10.5,
                        height: 1.45,
                        color: const Color(0xff202536),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
          if (valid) ...[
            gap,
            Text(
              '${p.address} · ${drawer ? 'Con apertura de cajón' : 'Sin apertura de cajón'}',
              style: context.note,
            ),
          ],
          if (error.isNotEmpty || notice.isNotEmpty) ...[
            gap,
            Semantics(
              liveRegion: true,
              child: Text(
                error.isEmpty ? notice : error,
                style: error.isEmpty
                    ? bold(14, context.success)
                    : context.errorText,
              ),
            ),
          ],
          gap,
          if (setup) ...[
            FilledButton(
              onPressed: busy ? null : save,
              child: const Text('Guardar preferencias'),
            ),
            gap,
          ],
          if (valid) ...[
            FilledButton.icon(
              onPressed: busy ? null : () => output(true),
              icon: const Icon(Icons.print_outlined),
              label: Text(
                busy
                    ? 'Procesando…'
                    : setup
                    ? 'Imprimir prueba'
                    : copy
                    ? 'Imprimir copia'
                    : drawer
                    ? 'Imprimir y abrir cajón'
                    : 'Enviar a impresora',
              ),
            ),
            gap,
          ],
          OutlinedButton(
            onPressed: busy ? null : () => output(false),
            child: Text(
              setup ? 'Prueba con el sistema' : 'Imprimir con el sistema',
            ),
          ),
        ],
      ),
    );
  }
}
