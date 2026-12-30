import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'catalog_csv.dart' show counterMoney;
import 'point_sheet.dart';
import 'scale.dart';
import 'store.dart';
import 'theme.dart';

Future<int?> amountForCustomer(
  BuildContext context,
  RecordMap item,
  int maximum,
  int Function(int) unitPrice,
  int Function(int) amount,
  Iterable<int> breaks,
  String confirm,
) {
  String value = '';
  return showSheetForm<int>(
    context,
    title: 'Venta por importe',
    builder: (ctx, refresh) {
      final wanted = counterMoney(value);
      final qty = measuredForAmount(
        wanted ?? 0,
        maximum,
        unitPrice,
        breaks: breaks,
      );
      final actual = qty == null ? null : amount(qty);
      return [
        Text(item['name'], style: bold(17)),
        Text(
          'Indica cuánto quiere gastar. Se calcula la cantidad más cercana en ${baseUnit(item)} con el precio vigente.',
          style: ctx.note,
        ),
        const SizedBox(height: 12),
        TextFormField(
          autofocus: true,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: const InputDecoration(
            labelText: 'Importe solicitado',
            prefixText: r'$ ',
          ),
          onChanged: (v) => refresh(() => value = v),
        ),
        const SizedBox(height: 12),
        if (qty == null && value.isNotEmpty)
          Text(
            'Revisa el importe y el máximo de ${displayQty(item, maximum)}.',
            style: ctx.alertText,
          ),
        if (qty != null) ...[
          Text(
            '${displayQty(item, qty)} a ${money(unitPrice(qty))}${perUnit(item)}',
          ),
          Text('Cobrar ${money(actual!)}', style: bold(22, ctx.accent)),
          if (actual != wanted)
            Text(
              'Redondeo al ${item['unit'] == 'kg' ? 'gramo' : 'mililitro'} más cercano. Confirma el cambio de importe con el cliente.',
              style: ctx.alertText,
            ),
        ],
        const SizedBox(height: 12),
        FilledButton(
          onPressed: qty == null ? null : () => Navigator.pop(ctx, qty),
          child: Text(confirm),
        ),
      ];
    },
  );
}

/// A keyboard wedge does not expose the transport or pairing status.
/// Only a fresh, complete and stable frame can enable the charge.
class ScaleReader extends StatefulWidget {
  final RecordMap product;
  final int maximum;
  final int Function(int) amount;
  const ScaleReader(
    this.product, {
    required this.maximum,
    required this.amount,
    super.key,
  });
  @override
  State<ScaleReader> createState() => _ScaleReaderState();
}

class _ScaleReaderState extends State<ScaleReader> with WidgetsBindingObserver {
  final focus = FocusNode();
  final watch = Stopwatch()..start();
  String buffer = '';
  String? error;
  Timer? expiry;
  int tare = 0, deadline = 0;
  ScaleFrame? last;
  bool listening = false;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    expiry?.cancel();
    focus.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed && listening) disconnect();
  }

  void disconnect() {
    expiry?.cancel();
    if (!mounted) return;
    setState(() {
      last = null;
      listening = false;
      buffer = '';
      tare = 0;
      error = 'Sin señal. Vuelve a conectar y pesa otra vez.';
    });
    focus.unfocus();
  }

  void timeout({bool partial = false}) {
    expiry?.cancel();
    deadline = watch.elapsedMilliseconds + (partial ? 2000 : 10000);
    expiry = Timer(Duration(milliseconds: partial ? 2000 : 10000), disconnect);
  }

  void listen() {
    setState(() {
      listening = true;
      last = null;
      error = null;
      buffer = '';
    });
    focus.requestFocus();
    timeout();
  }

  KeyEventResult key(FocusNode _, KeyEvent event) {
    if (!listening || event is KeyUpEvent) return KeyEventResult.ignored;
    if (event.logicalKey == LogicalKeyboardKey.escape) {
      disconnect();
      return KeyEventResult.handled;
    }
    final char = event.character;
    if (event.logicalKey == LogicalKeyboardKey.enter ||
        event.logicalKey == LogicalKeyboardKey.numpadEnter) {
      timeout();
      setState(() {
        try {
          last = parseScaleFrame(buffer);
          error = null;
        } on FormatException catch (e) {
          last = null;
          error = e.message;
        }
        buffer = '';
      });
    } else if (char != null && char.isNotEmpty) {
      if (buffer.length >= 32) {
        disconnect();
        return KeyEventResult.handled;
      }
      if (last != null) setState(() => last = null);
      buffer += char;
      timeout(partial: true);
    } else {
      return KeyEventResult.ignored;
    }
    return KeyEventResult.handled;
  }

  @override
  Widget build(BuildContext context) {
    int? net;
    String? issue = error;
    if (last != null) {
      try {
        final grams = netGrams(last!, tare);
        if (grams > widget.maximum || widget.amount(grams) < 1) {
          throw StateError(
            'Revisa el peso, precio y las existencias disponibles.',
          );
        }
        net = grams;
      } on StateError catch (e) {
        issue = e.message;
      }
    }
    return Focus(
      focusNode: focus,
      onKeyEvent: key,
      onFocusChange: (active) {
        if (!active && listening) disconnect();
      },
      child: PointSheet(
        title: 'Báscula',
        children: [
          Text(widget.product['name'], style: bold(18)),
          const Text(
            'Vincula tu báscula USB o Bluetooth como teclado. Pulsa Conectar y envía el peso estable seguido de Intro.',
          ),
          Text(
            'Ejemplo · ST,GS,0.375kg · GS bruto, NT neto.',
            style: context.note,
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: listening ? disconnect : listen,
            icon: Icon(listening ? Icons.link_off : Icons.link),
            label: Text(listening ? 'Desconectar' : 'Conectar báscula'),
          ),
          if (listening)
            Text(
              last != null
                  ? 'Lectura estable'
                  : 'Esperando la señal de la báscula…',
              style: context.note,
            ),
          if (last != null)
            Text(
              "${last!.net ? 'Peso neto recibido' : 'Peso bruto'} · ${last!.grams} g",
            ),
          if (issue != null) Text(issue, style: context.alertText),
          if (tare > 0)
            TextButton(
              onPressed: () {
                setState(() => tare = 0);
                listen();
              },
              child: Text('Quitar tara de $tare g'),
            )
          else if (last?.net == false)
            TextButton(
              onPressed: () {
                if (watch.elapsedMilliseconds >= deadline) {
                  disconnect();
                  return;
                }
                tare = last!.grams;
                listen();
              },
              child: const Text('Usar como tara'),
            ),
          if (net != null)
            Text(
              'Neto · $net g · ${money(widget.amount(net))}',
              style: bold(22, context.accent),
            ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: net == null
                ? null
                : () {
                    if (!listening ||
                        !focus.hasFocus ||
                        watch.elapsedMilliseconds >= deadline) {
                      disconnect();
                      return;
                    }
                    Navigator.pop(context, net);
                  },
            child: const Text('Usar peso neto'),
          ),
        ],
      ),
    );
  }
}
