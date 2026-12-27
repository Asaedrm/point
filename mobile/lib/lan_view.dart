import 'package:material_ui/material_ui.dart';

import 'lan_register.dart';
import 'point_sheet.dart';
import 'receipt_details.dart';
import 'store.dart';
import 'theme.dart';

Future<void> showPCReceipt(BuildContext context, RecordMap sale) =>
    showPointSheet<void>(
      context,
      builder: (ctx) => PointSheet(
        title: sale['seq'] != null
            ? "Ticket #${sale['seq']}"
            : 'Ticket de venta',
        footer: FilledButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Listo'),
        ),
        children: [
          ReceiptDetails.fromPC(sale),
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            spacing: 12,
            children: [
              Text("Efectivo ${money(sale['received'])}", style: bold(16)),
              Text(
                "Cambio ${money(sale['received'] - sale['total'])}",
                style: bold(16, context.success),
              ),
            ],
          ),
          const SizedBox(height: 12),
          SelectableText("Referencia · ${sale['ref']}", style: context.note),
        ],
      ),
    );

/// A charge without an acknowledgement takes the place of the ticket,
/// keeping navigation and the original request available for recovery.
class PendingCharge extends StatelessWidget {
  final RecordMap request;
  final LanRegister? pc;
  final bool closed;
  final VoidCallback link, retry, reconcile;
  const PendingCharge(
    this.request, {
    super.key,
    required this.pc,
    required this.closed,
    required this.link,
    required this.retry,
    required this.reconcile,
  });

  @override
  Widget build(BuildContext context) {
    final amount = rows(request['lines'])
        .fold<int>(0, (s, l) => s + (l['price'] * l['qty'] as int));
    final original = pc?.sameShift == true;
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Icon(Icons.pending_actions, color: context.warning, size: 42),
        const SizedBox(height: 12),
        Text('Cobro sin confirmar', style: bold(22)),
        const SizedBox(height: 8),
        Text("Total ${money(amount)} · Recibido ${money(request['received'])}"),
        const SizedBox(height: 12),
        Text(
          original
              ? 'No cobres de nuevo. Confirma la venta con la misma solicitud.'
              : closed || pc != null
              ? 'El cobro es de otro turno. Revisa el efectivo y los tickets en la PC antes de conciliar.'
              : 'No cobres de nuevo. Escanea el QR del mismo turno para confirmar la venta.',
        ),
        const SizedBox(height: 16),
        if (original)
          FilledButton(
            onPressed: retry,
            child: const Text('Confirmar solicitud original'),
          )
        else ...[
          if (pc == null)
            FilledButton.icon(
              onPressed: link,
              icon: const Icon(Icons.qr_code_scanner),
              label: const Text('Vincular con PC'),
            ),
          if (closed || pc != null)
            OutlinedButton(
              onPressed: reconcile,
              child: const Text('Conciliar manualmente'),
            ),
        ],
        const SizedBox(height: 16),
        SelectableText(
          "Solicitud · ${request['requestId']}",
          style: context.note,
        ),
      ],
    );
  }
}
