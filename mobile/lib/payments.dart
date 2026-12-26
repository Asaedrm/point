import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'theme.dart';

const tenderIcons = {
  'Efectivo': Icons.payments_outlined,
  'Tarjeta': Icons.credit_card,
  'Transferencia': Icons.account_balance_outlined,
  'NFC': Icons.contactless_outlined,
  'Mixto': Icons.call_split,
};

String tenderName(String method) => method == 'Transferencia' ? 'SPEI' : method;

// Keep the bills handed to the cashier separate from the actual allocation.
// Only cash can produce change; electronic amounts always have to match.
class PaymentDraft {
  final int total;
  final String method;
  final amounts = <String, int>{};
  final errors = <String>{};
  int received = 0;

  PaymentDraft(this.total, this.method, Map<String, String> input) {
    for (final m in methods) {
      if (method != 'Mixto' && method != m) continue;
      final text = (input[m] ?? '').trim();
      if (method != 'Mixto' && (m != 'Efectivo' || text.isEmpty)) {
        received = amounts[m] = total;
        break;
      }
      if (text.isEmpty) continue;
      if (!RegExp(r'^\d{1,9}([.,]\d{0,2})?$').hasMatch(text)) {
        errors.add(m);
        continue;
      }
      final cents = asCents(text);
      if (cents > 0) {
        amounts[m] = cents;
        received += cents;
      }
    }
  }

  int get change => received - total;
  int get cash => amounts['Efectivo'] ?? 0;
  int get electronic => received - cash;
  Map<String, int> get applied => {
    ...amounts,
    if (cash > 0 && change > 0) 'Efectivo': cash - change,
  };
  String? get issue {
    if (errors.isNotEmpty) return 'Revisa los importes';
    if (electronic > total) return 'Los pagos electrónicos superan el total.';
    if (electronic == total && cash > 0) {
      return 'Los pagos electrónicos ya cubren el total. Quita el efectivo.';
    }
    if (method == 'Mixto' &&
        amounts.length < 2 &&
        (received == 0 || received >= total)) {
      return 'Indica al menos dos formas de pago.';
    }
    if (change < 0) return 'Faltan ${money(-change)}';
    return null;
  }

  int restFor(String m) => total - received + (amounts[m] ?? 0);
}

class TenderPicker extends StatelessWidget {
  final String selected;
  final ValueChanged<String> onChanged;
  final List<String>? options;
  const TenderPicker(this.selected, this.onChanged, {this.options, super.key});

  Widget option(BuildContext context, String method) {
    final active = selected == method;
    return Semantics(
      selected: active,
      button: true,
      child: Material(
        color: active ? context.pale : Colors.transparent,
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          onTap: () => onChanged(method),
          borderRadius: BorderRadius.circular(12),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  tenderIcons[method],
                  color: active ? context.accent : context.muted,
                  size: 23,
                ),
                const SizedBox(height: 4),
                Text(
                  tenderName(method),
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: active ? context.accent : context.muted,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, bounds) {
      final width = bounds.maxWidth;
      final minWidth = MediaQuery.textScalerOf(context).scale(12) * 4.7;
      final columns = (width / minWidth).floor().clamp(
        1,
        options?.length ?? tenderIcons.length,
      );
      return Wrap(
        children: [
          for (final m in options ?? tenderIcons.keys)
            SizedBox(width: width / columns, child: option(context, m)),
        ],
      );
    },
  );
}

class SimulatedCharge extends StatefulWidget {
  final Store db;
  final Map<String, int> payments;
  const SimulatedCharge(this.db, this.payments, {super.key});

  @override
  State<SimulatedCharge> createState() => _SimulatedChargeState();
}

class _SimulatedChargeState extends State<SimulatedCharge> {
  late final steps = widget.payments.entries
      .where((e) => e.key != 'Efectivo')
      .toList();
  int index = 0;
  bool rejected = false;
  bool done = false;

  void approve() {
    if (done) return;
    if (index + 1 == steps.length) {
      done = true;
      Navigator.pop(context, true);
    } else {
      setState(() => index++);
    }
  }

  @override
  Widget build(BuildContext context) {
    final db = widget.db;
    final step = steps[index];
    final method = step.key;
    final bank = method == 'Transferencia';
    final title = switch (method) {
      'Transferencia' => 'Transferencia SPEI',
      'NFC' => 'Cobro con NFC',
      _ => 'Mercado Pago Point',
    };
    final int folio = 9001 + (db.shop['sales'] as List).length;
    final message = rejected
        ? bank
              ? 'Depósito sin confirmar'
              : 'Pago rechazado'
        : switch (method) {
            'Transferencia' => 'Esperando el depósito',
            'NFC' => 'Esperando la tarjeta',
            _ => 'Esperando a la terminal',
          };
    final hint = rejected
        ? 'La venta sigue abierta. Puedes reintentar o corregir los importes.'
        : switch (method) {
            'Transferencia' =>
              'Referencia de prueba · P${db.branch + 1}-$folio',
            'NFC' => 'Simula que la tarjeta se acerca al celular.',
            _ => 'Monto enviado a la terminal de ${db.till}.',
          };
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              steps.length > 1
                  ? 'Simulación · Pago ${index + 1} de ${steps.length}'
                  : 'Simulación · ${db.till}',
              textAlign: TextAlign.center,
              style: TextStyle(color: context.muted),
            ),
            const SizedBox(height: 20),
            Icon(
              rejected ? Icons.error_outline : tenderIcons[method],
              size: 52,
              color: rejected ? context.scheme.error : context.accent,
            ),
            const SizedBox(height: 8),
            Text(
              title,
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w600),
            ),
            Text(
              money(step.value),
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 34, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 12),
            Semantics(
              liveRegion: true,
              child: Text(
                message,
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: rejected ? context.scheme.error : context.accent,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
            const SizedBox(height: 6),
            Text(
              hint,
              textAlign: TextAlign.center,
              style: TextStyle(color: context.muted),
            ),
            for (final validated in steps.take(index))
              Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Text(
                  '${tenderName(validated.key)} · ${money(validated.value)} aprobado',
                  textAlign: TextAlign.center,
                ),
              ),
            const SizedBox(height: 20),
            const Divider(),
            Text(
              index == 0
                  ? 'Prueba local sin mover dinero'
                  : 'Al cancelar se descartan todos los pagos de prueba.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13, color: context.muted),
            ),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: rejected
                  ? () => setState(() => rejected = false)
                  : approve,
              child: Text(
                rejected
                    ? 'Reintentar'
                    : bank
                    ? 'Simular depósito'
                    : 'Simular aprobación',
              ),
            ),
            Wrap(
              alignment: WrapAlignment.spaceEvenly,
              children: [
                TextButton(
                  onPressed: () => Navigator.pop(context, false),
                  child: const Text('Cancelar cobro'),
                ),
                if (!rejected)
                  TextButton(
                    onPressed: () => setState(() => rejected = true),
                    child: Text(bank ? 'Sin depósito' : 'Simular rechazo'),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
