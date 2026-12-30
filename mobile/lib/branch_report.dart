import 'package:material_ui/material_ui.dart';

import 'store.dart';

// One query per projection and period. A rebuilt parent should not restart
// HTTP calls. A local write immediately invalidates the cached totals.
class BranchReport<T> extends StatelessWidget {
  final Store db;
  final Object period;
  final Future<T> Function() fetch;
  final Widget Function(T? data, String? notice) builder;
  const BranchReport(
    this.db,
    this.period,
    this.fetch,
    this.builder, {
    super.key,
  });

  @override
  Widget build(BuildContext context) {
    final pos = db.pos;
    if (pos == null) return builder(null, null);
    return ListenableBuilder(
      listenable: pos,
      builder: (_, _) {
        if (pos.pending != 0 || pos.storageFailed) {
          return builder(
            null,
            'Importes parciales · hay movimientos pendientes.',
          );
        }
        return _Read<T>(
          key: ValueKey((db.shop, period, today())),
          fetch: fetch,
          builder: builder,
        );
      },
    );
  }
}

class _Read<T> extends StatefulWidget {
  final Future<T> Function() fetch;
  final Widget Function(T? data, String? notice) builder;
  const _Read({required super.key, required this.fetch, required this.builder});
  @override
  State<_Read<T>> createState() => _ReadState<T>();
}

class _ReadState<T> extends State<_Read<T>> {
  late final Future<T> result = widget.fetch();

  @override
  Widget build(BuildContext context) => FutureBuilder<T>(
    future: result,
    builder: (_, snapshot) => widget.builder(
      snapshot.data,
      snapshot.hasData
          ? null
          : snapshot.hasError
          ? 'Importes parciales · actualiza la sucursal con conexión.'
          : 'Importes parciales · consultando el periodo completo…',
    ),
  );
}
