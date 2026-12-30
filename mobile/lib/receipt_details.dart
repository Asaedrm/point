import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'theme.dart';

/// The PC sends the box name and unit prices directly. Saved tickets also
/// have a returns ledger and can include warranties.
class ReceiptDetails extends StatelessWidget {
  final RecordMap sale;
  final Store? db;

  const ReceiptDetails(this.sale, {super.key, required Store this.db});
  const ReceiptDetails.fromPC(this.sale, {super.key}) : db = null;

  @override
  Widget build(BuildContext context) {
    final store = db;
    final box = store == null ? sale['box'] : store.tillAt(sale['box']);
    final returned = store?.returned(sale) == true;
    final partial = !returned && (store?.credited(sale) ?? 0) > 0;
    final fiado = isCreditSale(sale);
    final status = store == null
        ? 'Venta confirmada por la caja'
        : returned
        ? 'Devuelto'
        : fiado
        ? outstanding(sale) > 0
              ? 'Fiado'
              : 'Sin saldo pendiente'
        : partial
        ? 'Devolución parcial'
        : 'Pagado';
    final color = returned
        ? context.muted
        : partial || outstanding(sale) > 0
        ? context.warning
        : context.success;
    return LayoutBuilder(
      builder: (context, bounds) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (returned || partial) Text('Total original', style: context.note),
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 12,
            runSpacing: 4,
            children: [
              Text(money(sale['total']), style: bold(30, context.ink)),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    returned || partial
                        ? Icons.assignment_return_outlined
                        : Icons.check_circle_outline,
                    color: color,
                    size: 18,
                  ),
                  const SizedBox(width: 6),
                  Flexible(child: Text(status, style: bold(14, color))),
                ],
              ),
            ],
          ),
          Text("${date(sale['at'])} · $box", style: context.note),
          if (sale['containers'] != null) ...[
            Text(
              "Depósito adicional · ${money(sale['depositTotal'])} en efectivo",
              style: bold(15, color),
            ),
            Text(
              "Cobro total · ${money(sale['total'] + sale['depositTotal'])}",
            ),
            for (final row in rows(sale['containers']))
              Text(
                "${row['name']} · ${row['returned']} entregados, ${row['paid']} con depósito y ${row['pending']} pendientes al vender.",
                style: context.note,
              ),
          ],
          if (isExternalSale(sale)) ...[
            Text(
              "${externalMethod(sale['method'])} · ${sale['external']['reference']}",
              style: context.note,
            ),
            Text(
              sale['external']['matchedAt'] != null
                  ? 'Conciliado con extracto'
                  : 'Verificación manual',
              style: context.note,
            ),
          ],
          if (fiado) ...[
            if (sale['credit']['provisional'] != null)
              Text(
                "Folio provisional ${sale['credit']['provisional']}",
                style: context.note,
              ),
            Text(
              "Efectivo inicial ${money(sale['received'])} · Fiado original ${money(sale['credit']['original'])}",
              style: context.note,
            ),
            if (waived(sale) > 0)
              Text('Condonado ${money(waived(sale))}', style: context.note),
            Text(
              "Por cobrar ${money(outstanding(sale))}${outstanding(sale) > 0 ? ' · Vence ${creditDate(sale['credit']['due'])}' : ''}",
              style: bold(15, color),
            ),
          ],
          const Divider(height: 24),
          for (final item in rows(sale['lines']))
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(child: Text(item['name'], style: bold(15))),
                      const SizedBox(width: 12),
                      ConstrainedBox(
                        constraints: BoxConstraints(
                          maxWidth: bounds.maxWidth * .48,
                        ),
                        child: Text(
                          money(
                            store == null
                                ? lineAmount(item, item['qty'], item['price'])
                                : item['total'],
                          ),
                          textAlign: TextAlign.end,
                          style: bold(15),
                        ),
                      ),
                    ],
                  ),
                  Text(
                    item['pack'] != null
                        ? packLabel(item)
                        : "${displayQty(item, item['qty'])} × ${money(item['price'])}${perUnit(item)}",
                    style: context.note,
                  ),
                  if (store != null && item['warrantyDays'] != null)
                    Text(
                      "Garantía · ${store.warrantyStatus(sale, item)}\nHasta el ${warrantyDate(sale, item)}",
                      style: context.small,
                    ),
                ],
              ),
            ),
          const Divider(height: 24),
        ],
      ),
    );
  }
}
