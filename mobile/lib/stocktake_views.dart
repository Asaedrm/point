import 'package:material_ui/material_ui.dart';

import 'point_sheet.dart';
import 'scan_view.dart';
import 'stocktake.dart';
import 'stocktake_controls.dart';
import 'store.dart';
import 'team.dart';
import 'theme.dart';

class StocktakePage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const StocktakePage(this.db, {super.key, required this.save});
  @override
  State<StocktakePage> createState() => _StocktakeState();
}

class _StocktakeState extends State<StocktakePage> {
  Store get db => widget.db;
  bool camera = false;
  String filter = 'Todos';
  final search = TextEditingController();
  final scroll = ScrollController();
  @override
  void dispose() {
    search.dispose();
    scroll.dispose();
    super.dispose();
  }

  void update(void Function() change) {
    try {
      change();
      widget.save();
    } on StateError catch (e) {
      stockMessage(context, e.message);
    }
    setState(() {});
  }

  void scan(String code) {
    if (code.trim().isEmpty) return;
    final p = db.lookup(code.trim());
    if (p != null && measured(p)) {
      if (ModalRoute.isCurrentOf(context) == true) {
        edit(p, db.counted.where((line) => line.id == p['id']).firstOrNull);
      }
      return;
    }
    update(() {
      db.scanCount(code);
      search.clear();
      filter = 'Contados';
      if (scroll.hasClients) scroll.jumpTo(0);
    });
  }

  Future<void> edit(RecordMap p, CountLine? line) async {
    final stale = line?.stale == true;
    final lots = db.tracked(p);
    final qty = await inventoryQuantity(
      context,
      title: p['name'],
      hint: [
        if (stale) 'El inventario cambió. Vuelve a contar desde cero.',
        "Stock físico · ${displayQty(p, p['stock'], pieces: true)}${lots > 0 ? ' · ${displayQty(p, lots)} en lotes' : ''}",
        'Usa 0 si ya no quedan unidades.',
      ].join('\n'),
      label: measured(p)
          ? 'Conteo en ${baseUnit(p)}'
          : stale
          ? 'Nuevo conteo'
          : 'Unidades contadas',
      initial: stale ? null : line?.quantity,
      maximum: maxCount,
      remove: line == null ? null : 'Quitar del conteo',
    );
    if (!mounted || qty == null) return;
    update(() {
      if (qty < 0) {
        db.removeCount(p['id']);
      } else {
        db.setCount(p, qty, recount: stale);
      }
    });
  }

  Future<void> discard() async {
    final yes = await showSheetForm<bool>(
      context,
      title: '¿Descartar este conteo?',
      builder: (ctx, _) => [
        const Text(
          'Se perderán las cantidades de esta sucursal. El inventario seguirá igual.',
        ),
        const SizedBox(height: 18),
        FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: ctx.scheme.error,
            foregroundColor: ctx.scheme.onError,
          ),
          onPressed: () => Navigator.pop(ctx, true),
          child: const Text('Descartar borrador'),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Seguir contando'),
        ),
      ],
    );
    if (yes == true && mounted) {
      update(() {
        db.discardCount();
        filter = 'Todos';
      });
    }
  }

  String signed(int n) => n > 0 ? '+$n' : '$n';
  Future<void> review() async {
    final lines = db.counted;
    final changed = lines.where((e) => e.delta != 0);
    final entered = changed
        .where((e) => e.delta > 0)
        .fold<int>(0, (s, e) => s + e.delta);
    final removed = changed
        .where((e) => e.delta < 0)
        .fold<int>(0, (s, e) => s - e.delta);
    final blocked = lines.where((e) => e.issue != null);
    final result = await showSheetForm<bool>(
      context,
      title: 'Revisar conteo',
      builder: (ctx, _) => [
        Text(
          '${lines.length} contados · ${changed.length} ajustes',
          style: bold(16),
        ),
        if (!lines.any((l) => measured(l.entry)))
          Text('$entered entradas · $removed salidas'),
        const SizedBox(height: 10),
        Text(
          'Solo se actualizarán los productos contados. Las unidades nuevas quedarán sin lote.',
          style: TextStyle(color: context.muted),
        ),
        for (final line in lines.where(
          (e) => e.delta != 0 || e.issue != null,
        )) ...[
          const Divider(height: 22),
          Text(line.name, style: bold(15)),
          Text(
            '${line.original} → ${line.quantity} ${baseUnit(line.entry)}  (${signed(line.delta)})',
          ),
          if (line.issue != null)
            Text(line.issue!, style: bold(14, context.warning)),
        ],
        const SizedBox(height: 18),
        if (blocked.isNotEmpty)
          FilledButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Revisar conflictos'),
          )
        else
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Confirmar conteo'),
          ),
        TextButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Seguir contando'),
        ),
      ],
    );
    if (!mounted || result == null) return;
    if (!result) {
      setState(() {
        camera = false;
        filter = 'Diferencias';
        search.clear();
        if (scroll.hasClients) scroll.jumpTo(0);
      });
      return;
    }
    update(() {
      db.applyCount();
      camera = false;
      filter = 'Todos';
      search.clear();
      stockMessage(context, 'Conteo confirmado · ${changed.length} ajustes');
    });
  }

  Widget row(RecordMap? product, CountLine? line) {
    if (product == null) {
      return ListTile(
        title: Text(line!.name),
        subtitle: Text(line.issue!),
        trailing: IconButton(
          tooltip: 'Quitar del conteo',
          onPressed: () => update(() => db.removeCount(line.id)),
          icon: const Icon(Icons.close),
        ),
      );
    }
    final p = product;
    final changed = line != null && line.delta != 0;
    final lots = db.tracked(p);
    return InkWell(
      onTap: () => edit(p, line),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                thumbnail(p),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(p['name'], style: bold(15)),
                      Text(
                        p['code'],
                        style: TextStyle(color: context.muted, fontSize: 13),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            if (line?.issue != null)
              Text(line!.issue!, style: bold(14, context.warning)),
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        "Stock · ${displayQty(p, p['stock'])}",
                        style: TextStyle(color: context.muted, fontSize: 13),
                      ),
                      if (lots > 0)
                        Text(
                          '${displayQty(p, lots)} en lotes',
                          style: TextStyle(color: context.muted, fontSize: 13),
                        ),
                      if (line != null && !line.stale)
                        Text(
                          changed
                              ? '${signed(line.delta)} ${baseUnit(p)}'
                              : 'Coincide',
                          style: bold(
                            14,
                            changed ? context.warning : context.accent,
                          ),
                        ),
                    ],
                  ),
                ),
                if (line?.stale == true)
                  OutlinedButton(
                    onPressed: () => edit(p, line),
                    child: const Text('Recontar'),
                  )
                else if (measured(p))
                  TextButton(
                    onPressed: () => edit(p, line),
                    child: Text(
                      line == null ? 'Contar' : displayQty(p, line.quantity),
                    ),
                  )
                else
                  QuantityButtons(
                    p['name'],
                    line?.quantity,
                    set: (n) => update(() => db.setCount(p, n)),
                    edit: () => edit(p, line),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!db.can('inventory')) {
      return Scaffold(appBar: AppBar(title: const Text('Acceso restringido')));
    }
    final counted = db.counted;
    final byId = {for (final e in counted) e.id: e};
    final different = counted.where((e) => e.delta != 0 || e.issue != null);
    final list = <(RecordMap?, CountLine?)>[];
    if (!camera && filter == 'Todos') {
      for (final p in db.products) {
        if (inventoryMatch(p, search.text)) list.add((p, byId[p['id']]));
      }
    } else {
      for (final l in (camera || filter == 'Contados') ? counted : different) {
        if (inventoryMatch(l.product ?? l.entry, search.text)) {
          list.add((l.product, l));
        }
      }
    }
    final draft = db.stocktake, last = db.shop['lastStocktake'];
    final typing = MediaQuery.viewInsetsOf(context).bottom > 0;
    return Scaffold(
      resizeToAvoidBottomInset: ModalRoute.isCurrentOf(context) == true,
      appBar: AppBar(
        title: const Text('Conteo físico'),
        actions: [
          if (draft != null)
            IconButton(
              tooltip: 'Descartar conteo',
              icon: const Icon(Icons.delete_outline),
              onPressed: discard,
            ),
        ],
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 0, 14, 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (!typing) ...[
                Text(
                  draft == null
                      ? "${db.shop['name']} · ${db.products.length} productos"
                      : '${counted.length} contados · ${different.length} diferencias',
                  style: bold(16),
                ),
                const SizedBox(height: 4),
                if (!camera)
                  Text(
                    draft == null
                        ? last == null
                              ? 'Escanea o toca un producto para empezar.'
                              : "${last['summary']} · ${date(last['at'])}"
                        : "Borrador local · ${draft['actor']} · ${date(draft['at'])}",
                    style: TextStyle(color: context.muted, fontSize: 13),
                  ),
                const SizedBox(height: 10),
              ],
              if (camera)
                Flexible(
                  flex: 4,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxHeight: 255),
                    child: ScanView(
                      onRead: scan,
                      hint: 'Cada lectura suma una unidad',
                    ),
                  ),
                )
              else ...[
                TextField(
                  controller: search,
                  onChanged: (_) => setState(() {}),
                  onSubmitted: scan,
                  textInputAction: TextInputAction.done,
                  decoration: InputDecoration(
                    hintText: 'Nombre o código',
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: search.text.isEmpty
                        ? null
                        : IconButton(
                            tooltip: 'Limpiar',
                            icon: const Icon(Icons.close),
                            onPressed: () => setState(search.clear),
                          ),
                  ),
                ),
                if (!typing)
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        for (final key in ['Todos', 'Contados', 'Diferencias'])
                          Padding(
                            padding: const EdgeInsets.only(right: 6),
                            child: ChoiceChip(
                              label: Text(
                                key,
                                style: const TextStyle(fontSize: 13),
                              ),
                              showCheckmark: false,
                              selected: key == filter,
                              padding: EdgeInsets.zero,
                              onSelected: (_) => setState(() {
                                filter = key;
                                if (scroll.hasClients) scroll.jumpTo(0);
                              }),
                            ),
                          ),
                      ],
                    ),
                  ),
              ],
              if (camera) const SizedBox(height: 10),
              Expanded(
                flex: 6,
                child: list.isEmpty
                    ? Center(
                        child: Text(
                          camera
                              ? 'Apunta al código de barras.'
                              : filter == 'Diferencias' && search.text.isEmpty
                              ? 'Sin diferencias.'
                              : 'Sin productos en esta vista.',
                          style: TextStyle(color: context.muted),
                        ),
                      )
                    : Material(
                        color: context.surface,
                        borderRadius: BorderRadius.circular(16),
                        clipBehavior: Clip.antiAlias,
                        child: ListView.separated(
                          controller: scroll,
                          keyboardDismissBehavior:
                              ScrollViewKeyboardDismissBehavior.onDrag,
                          itemCount: list.length,
                          separatorBuilder: (_, _) => const Divider(height: 1),
                          itemBuilder: (_, i) => row(list[i].$1, list[i].$2),
                        ),
                      ),
              ),
              if (!typing) ...[
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        style: OutlinedButton.styleFrom(
                          padding: const EdgeInsets.symmetric(horizontal: 4),
                        ),
                        onPressed: () {
                          FocusScope.of(context).unfocus();
                          setState(() {
                            camera = !camera;
                            search.clear();
                            if (scroll.hasClients) scroll.jumpTo(0);
                          });
                        },
                        icon: Icon(
                          camera
                              ? Icons.keyboard_alt_outlined
                              : Icons.barcode_reader,
                        ),
                        label: Text(camera ? 'Manual' : 'Escanear'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: FilledButton(
                        style: FilledButton.styleFrom(
                          padding: const EdgeInsets.symmetric(horizontal: 4),
                        ),
                        onPressed: counted.isEmpty ? null : review,
                        child: Text('Revisar (${counted.length})'),
                      ),
                    ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
