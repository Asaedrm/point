import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'theme.dart';

// One selection UI for the local ticket and a snapshot from a linked till.
Future<Map<int, int>?> pickItems(BuildContext context, List<RecordMap> lines) {
  final picked = <int, int>{};
  return showModalBottomSheet<Map<int, int>>(
    context: context,
    useSafeArea: true,
    isScrollControlled: true,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, refresh) {
        final units = picked.values.fold<int>(0, (s, n) => s + n);
        final amount = lines.fold<int>(
          0,
          (s, l) => s + (l['price'] as int) * (picked[l['id']] ?? 0),
        );
        final all = lines.every((l) => picked[l['id']] == l['qty']);
        void choose(int id, int qty) => refresh(() {
          if (qty <= 0) {
            picked.remove(id);
          } else {
            picked[id] = qty;
          }
        });
        return SafeArea(
          child: SizedBox(
            height: MediaQuery.sizeOf(ctx).height * .78,
            child: Column(
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 10, 8, 0),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          'Quitar productos',
                          style: Theme.of(ctx).textTheme.titleLarge,
                        ),
                      ),
                      IconButton(
                        onPressed: () => Navigator.pop(ctx),
                        tooltip: 'Cancelar',
                        icon: const Icon(Icons.close),
                      ),
                    ],
                  ),
                ),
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
                      child: Text('$units uds.'),
                    ),
                  ],
                ),
                const Divider(height: 1),
                Expanded(
                  child: ListView.separated(
                    itemCount: lines.length,
                    separatorBuilder: (_, _) => const Divider(height: 1),
                    itemBuilder: (_, i) {
                      final l = lines[i];
                      final int id = l['id'],
                          qty = l['qty'],
                          n = picked[id] ?? 0;
                      void toggle() => choose(id, n > 0 ? 0 : qty);
                      return Material(
                        color: n > 0
                            ? context.scheme.errorContainer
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
                                  onChanged: (_) => toggle(),
                                ),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        l['name'],
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                      Text(
                                        '$qty × ${money(l['price'])}',
                                        style: const TextStyle(fontSize: 13),
                                      ),
                                    ],
                                  ),
                                ),
                                if (qty > 1) ...[
                                  IconButton(
                                    tooltip: 'Quitar menos',
                                    onPressed: n > 0
                                        ? () => choose(id, n - 1)
                                        : null,
                                    icon: const Icon(Icons.remove),
                                  ),
                                  Text('$n'),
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
                Padding(
                  padding: const EdgeInsets.all(14),
                  child: SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      onPressed: units == 0
                          ? null
                          : () => Navigator.pop(ctx, picked),
                      style: FilledButton.styleFrom(
                        backgroundColor: context.scheme.error,
                        foregroundColor: context.scheme.onError,
                      ),
                      child: Text(
                        units == 0
                            ? 'Elige los productos'
                            : 'Quitar $units · ${money(amount)}',
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    ),
  );
}
