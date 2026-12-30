import 'package:material_ui/material_ui.dart';

import 'package:printing/printing.dart';

import 'categories.dart';
import 'category_field.dart';
import 'inventory.dart';
import 'inventory_pdf.dart';
import 'store.dart';
import 'till.dart';
import 'subscription.dart';
import 'team.dart';
import 'theme.dart';

class InventoryView extends StatefulWidget {
  final Till till;
  final bool low;
  final Future<void> Function([RecordMap?]) edit;
  const InventoryView(
    this.till, {
    super.key,
    required this.low,
    required this.edit,
  });

  @override
  State<InventoryView> createState() => _InventoryViewState();
}

class _InventoryViewState extends State<InventoryView> {
  Store get db => widget.till.db;
  bool get metrics => db.canReport && db.can('inventory');
  final search = TextEditingController();
  final selected = <int, CategorySelection>{};
  String category = '';
  bool selecting = false;
  late bool low = widget.low;
  InventoryOrder order = InventoryOrder.catalog;
  int days = 30;
  int revision = 0;
  bool loading = false;
  InventoryReport? report;
  late RecordMap source;

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void didUpdateWidget(InventoryView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (source != db.shop || widget.till.local || !db.can('prices')) {
      selecting = false;
      selected.clear();
    }
    if (widget.till.local) return;
    if (source != db.shop ||
        (!loading &&
            db.products.isNotEmpty &&
            (report == null ||
                report!.partial &&
                    db.pos?.pending == 0 &&
                    db.pos?.failure == null))) {
      load();
    }
  }

  @override
  void dispose() {
    search.dispose();
    super.dispose();
  }

  Future<void> load() async {
    source = db.shop;
    final token = ++revision;
    if (!metrics || widget.till.local || db.products.isEmpty) {
      report = null;
      loading = false;
      return;
    }
    loading = true;
    InventoryReport? next;
    try {
      next = await InventoryReport.load(db, days);
    } on PosFailure {
      // Do not keep a paid report visible after a permissions change.
    } on StateError {
      // The session may have ended while the network request was in flight.
    }
    if (!mounted || token != revision) return;
    setState(() {
      loading = false;
      report = next;
      days = next?.days ?? 30;
    });
  }

  void toggle(RecordMap product) {
    setState(() {
      if (selected.remove(product['id']) == null) {
        selected[product['id']] = CategorySelection(product);
      }
    });
  }

  Future<void> assign() async {
    FocusScope.of(context).unfocus();
    final batch = selected.values.toList();
    final form = GlobalKey<FormState>();
    String value = '';
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Asignar categoría'),
        scrollable: true,
        content: Form(
          key: form,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                batch.length == 1
                    ? 'Se actualizará un producto.'
                    : 'Se actualizarán ${batch.length} productos.',
              ),
              for (final s in batch.take(5))
                Text(
                  '• ${s.product['name']}',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              if (batch.length > 5) Text('Y ${batch.length - 5} más'),
              const SizedBox(height: 16),
              CategoryField(
                CategoryCatalog(db.products, suggestions: false),
                required: true,
                onSaved: (name) => value = name,
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () {
              if (!form.currentState!.validate()) return;
              form.currentState!.save();
              Navigator.pop(ctx, true);
            },
            child: const Text('Aplicar'),
          ),
        ],
      ),
    );
    if (!mounted || confirmed != true || widget.till.local) return;
    String message;
    try {
      final changed = db.assignCategory(batch, value);
      if (changed == 0) {
        message = 'Los productos ya tienen esa categoría.';
      } else if (!await db.save()) {
        message = 'No se pudo guardar en el dispositivo. Libera espacio y vuelve a sincronizar.';
      } else {
        message = (db.pos?.pending ?? 0) > 0
            ? 'Categoría guardada en el teléfono. Sincronización pendiente.'
            : changed == 1
            ? 'Categoría actualizada en un producto.'
            : 'Categoría actualizada en $changed productos.';
      }
    } on StateError catch (e) {
      message = e.message;
    }
    if (!mounted) return;
    setState(() {
      selecting = false;
      selected.clear();
      category = '';
    });
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> trends(List<RecordMap> products, String name) async {
    final data = report;
    if (loading || data == null) return;
    FocusScope.of(context).unfocus();
    if (data.advanced) {
      final groups = products.map(baseUnit).toSet();
      if (groups.length > 1) {
        final choice = await showDialog<String>(
          context: context,
          builder: (ctx) => SimpleDialog(
            title: const Text('Comparar productos por'),
            children: [
              for (final key in groups)
                SimpleDialogOption(
                  onPressed: () => Navigator.pop(ctx, key),
                  child: Text(switch (key) {
                    'g' => 'Kilogramos',
                    'ml' => 'Litros',
                    _ => 'Piezas',
                  }),
                ),
            ],
          ),
        );
        if (!mounted || choice == null) return;
        products = products.where((p) => baseUnit(p) == choice).toList();
      }
      await Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => _Trends(data, products, name, db.shop['name'], db),
        ),
      );
      return;
    }
    final plans = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Ventas por día y hora'),
        content: Text(
          data.partial
              ? 'Conecta la caja y sincroniza los pendientes para consultar las tendencias de tu plan.'
              : 'Con Pro y Plus puedes ver qué productos se venden más cada día y a qué hora. ${db.isOwner ? "Consulta precios y aplica un cupón." : "Pide al propietario que revise la suscripción."}',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cerrar'),
          ),
          if (!data.partial && db.isOwner)
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Ver planes'),
            ),
        ],
      ),
    );
    if (mounted && plans == true) {
      await Navigator.push(
        context,
        MaterialPageRoute<void>(builder: (_) => SubscriptionPage(db)),
      );
      if (mounted) {
        setState(() {
          load();
        });
      }
    }
  }

  Widget picker<T>(
    String label,
    T value,
    Map<T, String> options,
    ValueChanged<T> choose,
  ) => PopupMenuButton<T>(
    tooltip: label,
    initialValue: value,
    onSelected: choose,
    itemBuilder: (_) => [
      for (final e in options.entries)
        PopupMenuItem(value: e.key, child: Text(e.value)),
    ],
    child: Container(
      padding: const EdgeInsets.fromLTRB(12, 9, 6, 9),
      decoration: BoxDecoration(
        color: context.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: context.scheme.outlineVariant),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(
            child: Text(
              options[value]!,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ),
          const Icon(Icons.arrow_drop_down),
        ],
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final till = widget.till;
    final all = till.products;
    final q = inventoryKey(search.text);
    final categories = {
      '': 'Todas las categorías',
      for (final option in CategoryCatalog(all, suggestions: false).options)
        categoryKey(option): option,
    };
    final active = categories.containsKey(category) ? category : '';
    final products = (low ? till.low : all)
        .where((p) => active.isEmpty || categoryKey(p['category']) == active)
        .where(
          (p) =>
              q.isEmpty ||
              inventoryKey(
                "${p['name']} ${p['code']} ${p['category'] ?? uncategorized}",
              ).contains(q),
        )
        .toList();
    final data = report;
    data?.sort(products, order);
    final name = [
      if (q.isNotEmpty) search.text.trim(),
      if (low) 'Stock bajo',
      if (active.isNotEmpty) categories[active]!,
    ].join(' · ');
    final daysOptions = [
      7,
      30,
      if (days == 90 || data?.advanced == true) 90,
      if (days == 365 || data?.plan == 'Plus') 365,
    ];
    final totals = <String, int>{};
    for (final p in products) {
      final key = baseUnit(p);
      totals[key] = (totals[key] ?? 0) + (data?.units(p['id']) ?? 0);
    }
    final summary = totals.keys.any((k) => k != 'uds.')
        ? totals.entries.map((e) => '${e.value} ${e.key}').join(' · ')
        : '${totals['uds.'] ?? 0} uds. netas';
    return CustomScrollView(
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      slivers: [
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 2),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: search,
                        onChanged: (_) => setState(selected.clear),
                        textInputAction: TextInputAction.search,
                        decoration: InputDecoration(
                          hintText: 'Nombre o código',
                          prefixIcon: const Icon(Icons.search),
                          suffixIcon: q.isEmpty
                              ? null
                              : IconButton(
                                  onPressed: () => setState(() {
                                    search.clear();
                                    selected.clear();
                                  }),
                                  icon: const Icon(Icons.clear),
                                  tooltip: 'Borrar búsqueda',
                                ),
                        ),
                      ),
                    ),
                    if (!till.local && db.can('prices') && !selecting)
                      TextButton.icon(
                        onPressed: () => widget.edit(),
                        icon: const Icon(Icons.add),
                        label: const Text('Producto'),
                      ),
                  ],
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    FilterChip(
                      selected: low,
                      label: const Text('Stock bajo'),
                      onSelected: (v) => setState(() {
                        selected.clear();
                        low = v;
                      }),
                    ),
                    if (categories.length > 1)
                      picker(
                        'Categoría',
                        active,
                        categories,
                        (v) => setState(() {
                          selected.clear();
                          category = v;
                        }),
                      ),
                    if (!till.local && db.can('prices') && all.isNotEmpty)
                      ActionChip(
                        label: Text(selecting ? 'Cancelar' : 'Categorías'),
                        avatar: Icon(
                          selecting ? Icons.close : Icons.label_outline,
                        ),
                        onPressed: () => setState(() {
                          selected.clear();
                          selecting = !selecting;
                        }),
                      ),
                    if (selecting) ...[
                      TextButton(
                        onPressed: products.isEmpty
                            ? null
                            : () => setState(() {
                                if (selected.length == products.length) {
                                  selected.clear();
                                } else {
                                  for (final p in products) {
                                    selected[p['id']] = CategorySelection(p);
                                  }
                                }
                              }),
                        child: Text(
                          selected.isNotEmpty &&
                                  selected.length == products.length
                              ? 'Quitar selección'
                              : 'Seleccionar visibles',
                        ),
                      ),
                      FilledButton(
                        onPressed: selected.isEmpty ? null : assign,
                        child: Text('Asignar (${selected.length})'),
                      ),
                    ],
                    if (!till.local && metrics)
                      picker('Orden de productos', order, {
                        for (final o in InventoryOrder.values) o: o.label,
                      }, (v) => setState(() => order = v)),
                    if (!till.local && metrics)
                      picker(
                        'Periodo de ventas',
                        days,
                        {for (final d in daysOptions) d: '$d días'},
                        (v) => setState(() {
                          days = v;
                          report = null;
                          load();
                        }),
                      ),
                  ],
                ),
                if (loading) const LinearProgressIndicator(),
                if (till.local)
                  Text(
                    till.waiting
                        ? 'Última sincronización. Vincula la PC para ver las existencias actuales.'
                        : 'Existencias de la PC. Podrás editar al cerrar el turno.',
                    style: context.note,
                  )
                else if (data != null) ...[
                  Row(
                    children: [
                      Expanded(child: Text(summary, style: bold(14))),
                      TextButton.icon(
                        onPressed: products.isEmpty || loading
                            ? null
                            : () => trends(products, name),
                        icon: Icon(
                          data.advanced ? Icons.insights : Icons.lock_outline,
                          size: 18,
                        ),
                        label: const Text('Días y horas'),
                      ),
                    ],
                  ),
                  if (data.partial)
                    Text(
                      'Datos locales parciales. Sincroniza para actualizar.',
                      style: context.alertText,
                    ),
                ] else if (metrics && !loading && all.isNotEmpty)
                  Text(
                    'Vuelve a ingresar para ver tus métricas.',
                    style: context.alertText,
                  ),
              ],
            ),
          ),
        ),
        if (products.isEmpty)
          const SliverFillRemaining(
            hasScrollBody: false,
            child: Center(child: Text('No hay coincidencias')),
          )
        else
          SliverList.separated(
            itemCount: products.length,
            separatorBuilder: (_, _) => const Divider(height: 1, indent: 72),
            itemBuilder: (_, i) {
              final p = products[i];
              final available = till.available(p);
              final code = p['code'].isEmpty ? 'Sin código' : p['code'];
              final stock = available < p['stock']
                  ? "${displayQty(p, available)} de ${displayQty(p, p['stock'])} disponibles"
                  : displayQty(p, p['stock'], pieces: true);
              return ListTile(
                tileColor: context.surface,
                leading: selecting
                    ? Checkbox(
                        value: selected.containsKey(p['id']),
                        onChanged: (_) => toggle(p),
                      )
                    : thumbnail(p),
                title: Text(
                  p['name'],
                  style: bold(15),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                subtitle: Text(
                  "$code · $stock · ${p['category'] ?? uncategorized}",
                  style: TextStyle(
                    color: available <= p['min']
                        ? context.warning
                        : context.muted,
                  ),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                trailing: data == null || selecting
                    ? null
                    : SizedBox(
                        width: 74,
                        child: TextButton(
                          style: TextButton.styleFrom(
                            padding: const EdgeInsets.symmetric(horizontal: 4),
                          ),
                          onPressed: loading
                              ? null
                              : () => trends([p], p['name']),
                          child: FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  displayQty(p, data.units(p['id'])),
                                  style: bold(15, context.accent),
                                ),
                                Text('vendidas', style: context.small),
                              ],
                            ),
                          ),
                        ),
                      ),
                onTap: till.local
                    ? null
                    : selecting
                    ? () => toggle(p)
                    : () => widget.edit(p),
              );
            },
          ),
      ],
    );
  }
}

class _Trends extends StatefulWidget {
  final InventoryReport report;
  final List<RecordMap> products;
  final String name, branch;
  final Store db;
  const _Trends(this.report, this.products, this.name, this.branch, this.db);

  @override
  State<_Trends> createState() => _TrendsState();
}

class _TrendsState extends State<_Trends> {
  static const days = weekdays;
  bool exporting = false;

  Future<void> share() async {
    if (exporting ||
        !widget.db.can('export') ||
        widget.db.pos?.locked == true) {
      return;
    }
    setState(() => exporting = true);
    try {
      final pdf = await inventoryPdf(
        report: widget.report,
        products: widget.products,
        filter: widget.name,
        branch: widget.branch,
        day: day,
        hour: hour,
      );
      if (!mounted) return;
      final box = context.findRenderObject() as RenderBox;
      await Printing.sharePdf(
        bytes: pdf,
        filename: 'Cobrario-inventario-${posDate(DateTime.now())}.pdf',
        bounds: box.localToGlobal(Offset.zero) & box.size,
      );
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('No se pudo compartir el PDF. Inténtalo de nuevo.'),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => exporting = false);
    }
  }

  int? day, hour;
  final scroll = ScrollController();

  @override
  void dispose() {
    scroll.dispose();
    super.dispose();
  }

  Widget bar(
    String label,
    int count,
    int max,
    bool selected,
    VoidCallback action,
  ) => Material(
    color: selected ? context.pale : Colors.transparent,
    child: InkWell(
      onTap: count == 0 ? null : action,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(
          children: [
            Expanded(
              flex: 2,
              child: Text(label, style: selected ? bold(14) : context.note),
            ),
            const SizedBox(width: 8),
            Expanded(
              flex: 3,
              child: LinearProgressIndicator(
                minHeight: 9,
                value: max == 0 ? 0 : count / max,
                backgroundColor: context.scheme.outlineVariant,
                borderRadius: BorderRadius.circular(5),
              ),
            ),
            const SizedBox(width: 12),
            SizedBox(
              width: 52,
              child: FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerRight,
                child: Text('$count', style: bold(14)),
              ),
            ),
          ],
        ),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final report = widget.report;
    final filtered = report.breakdown(
      {for (final p in widget.products) p['id'] as int},
      day: day,
      hour: hour,
    );
    final ranked =
        widget.products
            .where((p) => filtered.products.containsKey(p['id']))
            .toList()
          ..sort(
            (a, b) => filtered.products[b['id']]!.compareTo(
              filtered.products[a['id']]!,
            ),
          );
    final hours = [
      for (var i = 0; i < 24; i++)
        if (filtered.hours[i] > 0) i,
    ]..sort((a, b) => filtered.hours[b].compareTo(filtered.hours[a]));
    final max = filtered.weekdays.reduce((a, b) => a > b ? a : b);
    final period = [
      day == null ? 'Todos los días' : days[day!],
      if (hour != null) clockHour(hour!),
    ].join(' · ');
    return Scaffold(
      appBar: AppBar(
        title: const Text('Días y horas'),
        actions: [
          if (widget.db.can('export'))
            IconButton(
              onPressed: exporting ? null : share,
              icon: const Icon(Icons.picture_as_pdf_outlined),
              tooltip: 'Compartir métricas en PDF',
            ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: ListView(
              controller: scroll,
              padding: const EdgeInsets.all(16),
              children: [
                Text(
                  widget.name.isEmpty ? 'Todo el inventario' : widget.name,
                  style: bold(22),
                ),
                Text(
                  '${widget.products.any(measured) ? 'Ventas en ${baseUnit(widget.products.first)}' : 'Unidades netas'} · Últimos ${report.days} días · Hora local',
                  style: context.note,
                ),
                const SizedBox(height: 16),
                if (max == 0)
                  const Text('Aún no hay ventas netas para este filtro.')
                else ...[
                  Text('¿Qué se vende más?', style: bold(18)),
                  Row(
                    children: [
                      Expanded(child: Text(period, style: context.note)),
                      if (day != null || hour != null)
                        TextButton(
                          onPressed: () => setState(() {
                            day = null;
                            hour = null;
                          }),
                          child: const Text('Restablecer'),
                        ),
                    ],
                  ),
                  for (final p in ranked.take(5))
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      dense: true,
                      leading: thumbnail(p),
                      title: Text(p['name']),
                      trailing: Text(
                        displayQty(
                          p,
                          filtered.products[p['id']]!,
                          pieces: true,
                        ),
                        style: bold(15, context.accent),
                      ),
                    ),
                  const SizedBox(height: 10),
                  Text('Elige un día para filtrar', style: bold(16)),
                  const SizedBox(height: 8),
                  Material(
                    color: context.surface,
                    borderRadius: BorderRadius.circular(12),
                    clipBehavior: Clip.antiAlias,
                    child: Column(
                      children: [
                        for (var i = 0; i < 7; i++)
                          bar(
                            days[i],
                            filtered.weekdays[i],
                            max,
                            day == i,
                            () => setState(() {
                              day = day == i ? null : i;
                              hour = null;
                            }),
                          ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 18),
                  Text(
                    'Horas con ventas · ${day == null ? "Toda la semana" : days[day!]}',
                    style: bold(16),
                  ),
                  Text(
                    'Toca una hora para ver sus productos.',
                    style: context.note,
                  ),
                  const SizedBox(height: 8),
                  Material(
                    color: context.surface,
                    borderRadius: BorderRadius.circular(12),
                    clipBehavior: Clip.antiAlias,
                    child: Column(
                      children: [
                        for (final i in hours)
                          bar(
                            clockHour(i),
                            filtered.hours[i],
                            filtered.hours[hours.first],
                            hour == i,
                            () {
                              setState(() => hour = hour == i ? null : i);
                              if (MediaQuery.disableAnimationsOf(context)) {
                                scroll.jumpTo(0);
                              } else {
                                scroll.animateTo(
                                  0,
                                  duration: const Duration(milliseconds: 250),
                                  curve: Curves.easeOut,
                                );
                              }
                            },
                          ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
