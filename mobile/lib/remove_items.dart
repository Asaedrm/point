import 'package:material_ui/material_ui.dart';

import 'point_sheet.dart';
import 'store.dart';
import 'theme.dart';

// One selection UI for the local ticket and a snapshot from a linked till.
Future<Map<int, int>?> pickItems(BuildContext context, List<RecordMap> lines) {
  final picked = <int, int>{};
  return showPointSheet<Map<int, int>>(
    context,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, refresh) {
        final units = picked.values.fold<int>(0, (s, n) => s + n);
        final amount = lines.fold<int>(
          0,
          (s, l) => s + refundAmount(l, l['qty'], picked[l['id']] ?? 0),
        );
        final byWeight = lines.any(
          (l) => measured(l) && picked.containsKey(l['id']),
        );
        final all = lines.every((l) => picked[l['id']] == l['qty']);
        void choose(int id, int qty) => refresh(() {
          if (qty <= 0) {
            picked.remove(id);
          } else {
            picked[id] = qty;
          }
        });
        return PointSheet.custom(
          title: 'Quitar productos',
          closeTooltip: 'Cancelar',
          body: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton(
                        onPressed: () => refresh(() {
                          picked.clear();
                          if (!all) {
                            for (final l in lines) {
                              picked[l['id']] = l['qty'];
                            }
                          }
                        }),
                        child: Text(
                          all ? 'Desmarcar todo' : 'Seleccionar todo',
                        ),
                      ),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.only(right: 16),
                    child: Text(
                      byWeight ? '${picked.length} productos' : '$units uds.',
                      style: context.note,
                    ),
                  ),
                ],
              ),
              const Divider(height: 1),
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: lines.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (_, i) {
                    final l = lines[i];
                    final int id = l['id'], qty = l['qty'], n = picked[id] ?? 0;
                    void toggle() => choose(id, n > 0 ? 0 : qty);
                    return Material(
                      color: n > 0
                          ? context.scheme.error.withValues(alpha: .08)
                          : context.surface,
                      child: InkWell(
                        onTap: toggle,
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            vertical: 10,
                            horizontal: 6,
                          ),
                          child: Row(
                            children: [
                              Checkbox(
                                value: n == 0
                                    ? false
                                    : n == qty
                                    ? true
                                    : null,
                                tristate: true,
                                activeColor: context.scheme.error,
                                checkColor: context.scheme.onError,
                                onChanged: (_) => toggle(),
                              ),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      l['name'],
                                      style: const TextStyle(
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                    Text(
                                      '${displayQty(l, qty)} × ${money(l['price'])}${perUnit(l)}',
                                      style: context.small,
                                    ),
                                  ],
                                ),
                              ),
                              if (qty > 1 && !measured(l)) ...[
                                IconButton(
                                  tooltip: 'Quitar menos',
                                  onPressed: n > 0
                                      ? () => choose(id, n - 1)
                                      : null,
                                  icon: const Icon(Icons.remove),
                                ),
                                Text('$n', style: bold(16)),
                                IconButton(
                                  tooltip: 'Quitar más',
                                  onPressed: n < qty
                                      ? () => choose(id, n + 1)
                                      : null,
                                  icon: const Icon(Icons.add),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ),
                    );
                  },
                ),
              ),
            ],
          ),
          footer: FilledButton(
            onPressed: units == 0 ? null : () => Navigator.pop(ctx, picked),
            style: FilledButton.styleFrom(
              backgroundColor: context.scheme.error,
              foregroundColor: context.scheme.onError,
            ),
            child: Text(
              units == 0
                  ? 'Elige los productos'
                  : byWeight
                  ? 'Quitar selección · ${money(amount)}'
                  : 'Quitar $units · ${money(amount)}',
            ),
          ),
        );
      },
    ),
  );
}
