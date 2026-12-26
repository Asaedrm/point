import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'theme.dart';

class PausedSales extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const PausedSales(this.db, this.save, {super.key});

  @override
  State<PausedSales> createState() => _PausedSalesState();
}

class _PausedSalesState extends State<PausedSales> {
  Store get db => widget.db;

  Future<void> discard(RecordMap draft) async {
    final remove = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text("¿Descartar venta P${draft['id']}?"),
        content: const Text('Se quitará de la lista sin mover el inventario.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Descartar'),
          ),
        ],
      ),
    );
    if (remove != true || !mounted) return;
    db.send('paused', {'action': 'discard', 'id': draft['id']});
    setState(() => db.paused.remove(draft));
    widget.save();
    if (db.paused.isEmpty) Navigator.pop(context);
  }

  Future<void> resume(RecordMap draft, List<RecordMap> items) async {
    final changed = db.draftChanged(draft, items);
    if (changed) {
      final accepted = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Cambios en el ticket'),
          scrollable: true,
          content: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              for (final item in rows(draft['lines'])) ...[
                changeLine(
                  item,
                  items.where((p) => p['id'] == item['id']).firstOrNull,
                ),
              ],
              const Divider(),
              Text("Total actual · ${money(total(items))}"),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Cancelar'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Aplicar y retomar'),
            ),
          ],
        ),
      );
      if (!mounted || accepted != true) return;
    }
    try {
      db.resumeSale(draft, acceptChanges: changed);
      widget.save();
      Navigator.pop(context, draft['id']);
    } on StateError catch (e) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(e.message)));
    }
  }

  Widget changeLine(RecordMap before, RecordMap? now) {
    if (now?['qty'] == before['qty'] && now?['price'] == before['price']) {
      return const SizedBox.shrink();
    }
    String describe(RecordMap line) =>
        "${line['qty']} × ${money(line['price'])}";
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Text(
        "${before['name']}\n${describe(before)} → ${now == null ? 'Agotado' : describe(now)}",
      ),
    );
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: ListView.separated(
      shrinkWrap: true,
      padding: const EdgeInsets.fromLTRB(20, 12, 12, 24),
      itemCount: db.paused.length + 1,
      separatorBuilder: (_, _) => const Divider(),
      itemBuilder: (_, i) {
        if (i == 0) {
          return Row(
            children: [
              Expanded(
                child: Text(
                  'Ventas en pausa',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
              ),
              IconButton(
                tooltip: 'Cerrar',
                icon: const Icon(Icons.close),
                onPressed: () => Navigator.pop(context),
              ),
            ],
          );
        }
        final draft = db.paused[i - 1];
        final when = DateFormat('dd/MM · HH:mm')
            .format(DateTime.fromMillisecondsSinceEpoch(draft['at']));
        final items = db.refreshedLines(draft);
        final changed = db.draftChanged(draft, items);
        final details = rows(draft['lines'])
            .map((l) => "${l['qty']} × ${l['name']}")
            .join(', ');
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    "P${draft['id']} · ${draft['box']} · $when",
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                ),
                IconButton(
                  tooltip: 'Descartar venta',
                  icon: const Icon(Icons.delete_outline),
                  onPressed: () => discard(draft),
                ),
              ],
            ),
            Text(details, maxLines: 2, overflow: TextOverflow.ellipsis),
            if (draft['wallet'] != null) const Text('Wallet vinculada'),
            if (changed)
              Text(
                items.isEmpty
                    ? 'Sin existencias'
                    : 'Revisa los nuevos precios o cantidades.',
                style: TextStyle(color: context.warning),
              ),
            Row(
              children: [
                Expanded(
                  child: Text(
                    money(draft['total']),
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 18,
                    ),
                  ),
                ),
                TextButton.icon(
                  icon: const Icon(Icons.play_arrow_rounded),
                  label: Text(
                    changed && items.isNotEmpty ? 'Revisar' : 'Retomar',
                  ),
                  onPressed: items.isEmpty ? null : () => resume(draft, items),
                ),
              ],
            ),
          ],
        );
      },
    ),
  );
}
