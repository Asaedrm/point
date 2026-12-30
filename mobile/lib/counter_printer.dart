import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'thermal.dart';

Widget printerControl(
  Store db, {
  RecordMap? sale,
  bool fresh = false,
  String? title,
  List<String>? lines,
  String? box,
}) {
  final pos = db.pos;
  if (pos == null) return const SizedBox.shrink();
  final shift = db.shop['shifts']?[db.till] as String?;
  final ticketBox = sale?['box'];
  final register =
      box ??
      (ticketBox is int &&
              ticketBox >= 0 &&
              ticketBox < (db.shop['tills'] as List).length
          ? db.tillAt(ticketBox)
          : db.till);
  return Thermal(
    store: db.shop['name'],
    branch: db.shop['name'],
    box: register,
    scope: "${pos.profile['scope']['tenant']}:${pos.api.branch}",
    sale: sale,
    fresh: fresh,
    credited: sale == null ? 0 : db.credited(sale),
    returned: sale != null && db.returned(sale),
    refunds: sale == null ? const [] : db.refunds(sale),
    reserveDrawer: fresh && sale != null && shift != null
        ? () => pos.reserveDrawer(sale, register, shift)
        : null,
    title: title,
    lines: lines,
  );
}
