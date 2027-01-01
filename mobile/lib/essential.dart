import 'package:file_selector/file_selector.dart';
import 'package:material_ui/material_ui.dart';

import 'catalog_csv.dart' show counterMoney;
import 'counter_common.dart';
import 'essential_backup.dart';
import 'essential_register.dart';
import 'global_catalog.dart';
import 'growth.dart' show normalizeSearch;
import 'store.dart' show RecordMap, money;
import 'theme.dart';

class EssentialPage extends StatefulWidget {
  const EssentialPage({super.key});
  @override
  State<EssentialPage> createState() => _EssentialPageState();
}

class _EssentialPageState extends State<EssentialPage> {
  EssentialRegister? db;
  final search = TextEditingController();
  final cart = <int, int>{};
  bool busy = false, history = false, ad = true;
  String? failure;
  @override
  void initState() {
    super.initState();
    read();
  }

  @override
  void dispose() {
    search.dispose();
    super.dispose();
  }

  Future<void> read() async {
    try {
      final current = await EssentialRegister.read();
      if (mounted) {
        setState(() {
          db = current;
          failure = null;
          cart.clear();
        });
      }
    } catch (_) {
      if (mounted) {
        setState(
          () => failure = 'No se pudo leer la caja local. Desbloquea el teléfono y vuelve a intentar. Los datos no se sobrescribieron.',
        );
      }
    }
  }

  void message(String value) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(value)));
  }

  Future<void> commit(
    EssentialRegister Function() action,
    String notice,
  ) async {
    if (busy || db == null) return;
    setState(() => busy = true);
    try {
      final next = action();
      await next.save();
      if (!mounted) return;
      setState(() {
        db = next;
        cart.clear();
        search.clear();
      });
      message(notice);
    } on FormatException {
      message('Comprueba las cantidades y los datos del producto.');
    } on StateError catch (e) {
      message(e.message);
    } catch (_) {
      if (mounted) {
        setState(() {
          db = null;
          failure = 'No se pudo confirmar el guardado. Vuelve a abrir y revisa el historial antes de repetir la operación.';
        });
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<String?> askPassword(bool saving) => showDialog<String>(
    context: context,
    barrierDismissible: false,
    builder: (_) => _BackupDialog(saving),
  );

  Future<void> backup(String action) async {
    if (busy || db == null || cart.isNotEmpty) return;
    final saving = action == 'save';
    if (!saving && db!.items.isNotEmpty) return;
    EssentialRegister? restore;
    setState(() => busy = true);
    try {
      if (saving) {
        final password = await askPassword(true);
        if (!mounted || password == null) return;
        if (await db!.export(password)) message('Copia cifrada guardada.');
        return;
      }
      final file = await openFile();
      if (file == null || !mounted) return;
      if (await file.length() >
          EssentialRegister.maxBytes + EssentialBackup.overhead) {
        message('La copia supera el límite de 8 MiB.');
        return;
      }
      final bytes = await file.readAsBytes();
      if (!mounted) return;
      final encrypted = EssentialBackup.encrypted(bytes);
      final EssentialRegister data;
      if (encrypted) {
        final password = await askPassword(false);
        if (!mounted || password == null) return;
        data = EssentialRegister.decode(
          await EssentialBackup.open(bytes, password),
        );
      } else {
        // Only original JSON exports are eligible for explicit migration.
        if (!file.name.toLowerCase().endsWith('.json') ||
            bytes.isEmpty ||
            bytes.first != 123) {
          throw const FormatException();
        }
        data = EssentialRegister.decode(bytes);
      }
      if (!mounted) return;
      final confirmed = await confirmCounter(
        context,
        'Restaurar en este teléfono',
        '${encrypted ? '' : 'Esta copia antigua no está cifrada. Úsala solo si conoces su origen y crea una copia cifrada después. '}'
            'Se cargarán ${data.items.length} productos y ${data.sales.length} ventas.',
        'Restaurar',
      );
      if (confirmed) restore = data;
    } catch (_) {
      message(
        saving ? 'No se pudo guardar la copia cifrada.' : 'Contraseña incorrecta o copia no válida. No se cambiaron los datos.',
      );
    } finally {
      if (mounted) setState(() => busy = false);
    }
    final next = restore;
    if (next != null && mounted && db!.items.isEmpty) {
      await commit(() => next, 'Copia restaurada.');
    }
  }

  Future<void> edit([int? i]) async {
    final item = await Navigator.push<RecordMap>(
      context,
      MaterialPageRoute(builder: (_) => _ItemEditor(db!, i, search.text)),
    );
    if (!mounted || item == null) return;
    await commit(() => db!.edit(item, index: i), 'Producto guardado.');
  }

  void adjust(int i, int delta) {
    final qty = (cart[i] ?? 0) + delta;
    if (qty > db!.items[i]['stock']) return;
    if (qty > 0 && !cart.containsKey(i) && cart.length >= 500) {
      message('Máximo 500 productos en el ticket.');
      return;
    }
    setState(() {
      if (qty <= 0) {
        cart.remove(i);
      } else {
        cart[i] = qty;
      }
    });
  }

  Future<void> charge() async {
    final current = db!;
    final total = cart.entries.fold<int>(
      0,
      (sum, e) => sum + (current.items[e.key]['price'] as int) * e.value,
    );
    if (!await confirmCounter(
          context,
          'Cobrar ${money(total)}',
          'Confirma que recibiste el efectivo. La venta se guardará solo en este dispositivo.',
          'Confirmar cobro',
        ) ||
        !mounted) {
      return;
    }
    await commit(
      () => current.charge(cart),
      'Venta en efectivo guardada · ${money(total)}',
    );
  }

  @override
  Widget build(BuildContext context) {
    final current = db;
    final q = normalizeSearch(search.text);
    final filtered = current?.items.indexed.where((e) {
      final p = e.$2;
      return q.isEmpty ||
          normalizeSearch("${p['name']} ${p['category']} ${p['code']}")
              .contains(q) ||
          gtinKey(q) == gtinKey(p['code']);
    }).toList();
    final total = cart.entries.fold<int>(
      0,
      (sum, e) => sum + (current?.items[e.key]['price'] as int? ?? 0) * e.value,
    );
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(
          title: Text(history ? 'Historial local' : 'Esencial local'),
          actions: [
            if (current != null)
              PopupMenuButton<String>(
                enabled: !busy && cart.isEmpty,
                onSelected: backup,
                tooltip: 'Copias locales',
                itemBuilder: (_) => [
                  const PopupMenuItem(
                    value: 'save',
                    child: Text('Guardar copia'),
                  ),
                  if (current.items.isEmpty)
                    const PopupMenuItem(
                      value: 'restore',
                      child: Text('Restaurar copia'),
                    ),
                ],
              ),
          ],
        ),
        body: SafeArea(
          child: current == null
              ? Center(
                  child: failure == null
                      ? const CircularProgressIndicator()
                      : Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(failure!),
                              TextButton(
                                onPressed: read,
                                child: const Text('Volver a leer'),
                              ),
                            ],
                          ),
                        ),
                )
              : AbsorbPointer(
                  absorbing: busy,
                  child: Column(
                    children: [
                      if (busy) const LinearProgressIndicator(),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                'Solo en este dispositivo · Sin sincronización',
                                style: context.note,
                              ),
                            ),
                            TextButton(
                              onPressed: cart.isEmpty
                                  ? () => setState(() => history = !history)
                                  : null,
                              child: Text(history ? 'Caja' : 'Historial'),
                            ),
                          ],
                        ),
                      ),
                      if (history)
                        Expanded(
                          child: current.sales.isEmpty
                              ? const Center(child: Text('Aún no hay ventas.'))
                              : ListView.builder(
                                  itemCount: current.sales.length,
                                  itemBuilder: (ctx, i) {
                                    final s = current.sales[i];
                                    return ExpansionTile(
                                      title: Text(
                                        "${money(s['total'])} · ${s['returned'] ? 'Devuelta' : 'Efectivo'}",
                                      ),
                                      subtitle: Text(
                                        DateTime.fromMillisecondsSinceEpoch(
                                          s['at'],
                                        ).toString().split('.').first,
                                      ),
                                      children: [
                                        for (final l in s['lines'])
                                          ListTile(
                                            title: Text(
                                              "${l['qty']} × ${l['name']}",
                                            ),
                                            trailing: Text(
                                              money(l['price'] * l['qty']),
                                            ),
                                          ),
                                        if (!s['returned'])
                                          TextButton(
                                            onPressed: () async {
                                              if (await confirmCounter(
                                                    context,
                                                    'Devolver venta',
                                                    'Se repondrán todas las piezas y se registrará la devolución en efectivo.',
                                                    'Confirmar devolución',
                                                  ) &&
                                                  mounted) {
                                                await commit(
                                                  () => current.refund(i),
                                                  'Devolución registrada.',
                                                );
                                              }
                                            },
                                            child: const Text(
                                              'Devolver venta completa',
                                            ),
                                          ),
                                      ],
                                    );
                                  },
                                ),
                        )
                      else ...[
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 16),
                          child: TextField(
                            controller: search,
                            onChanged: (_) => setState(() {}),
                            decoration: InputDecoration(
                              labelText: 'Buscar en mi inventario',
                              suffixIcon: IconButton(
                                icon: const Icon(Icons.barcode_reader),
                                tooltip: 'Escanear',
                                onPressed: () async {
                                  final code = await scanCatalogCode(context);
                                  if (mounted && code != null) {
                                    setState(() => search.text = code);
                                  }
                                },
                              ),
                            ),
                          ),
                        ),
                        Expanded(
                          child: filtered!.isEmpty
                              ? ListView(
                                  padding: const EdgeInsets.all(24),
                                  children: [
                                    Text(
                                      current.items.isEmpty
                                          ? 'Agrega tu primer producto desde el catálogo mexicano o escríbelo a mano.'
                                          : 'Sin coincidencias en tu inventario.',
                                    ),
                                    if (current.items.isEmpty) ...[
                                      counterGap,
                                      Text(
                                        'Guarda copias periódicas. Si desinstalas la app o pierdes el teléfono, necesitarás una copia. Cualquier persona con acceso al dispositivo desbloqueado puede abrir esta caja.',
                                        style: context.note,
                                      ),
                                    ],
                                  ],
                                )
                              : ListView.builder(
                                  itemCount: filtered.length,
                                  itemBuilder: (ctx, index) {
                                    final (i, p) = filtered[index];
                                    final qty = cart[i] ?? 0;
                                    final available = qty < p['stock'];
                                    return ListTile(
                                      title: Text(p['name']),
                                      subtitle: Text(
                                        "${money(p['price'])} · ${p['stock']} piezas\n${p['code']}",
                                      ),
                                      onTap: available
                                          ? () => adjust(i, 1)
                                          : null,
                                      trailing: Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          if (cart.isEmpty)
                                            IconButton(
                                              tooltip: 'Editar',
                                              icon: const Icon(
                                                Icons.edit_outlined,
                                              ),
                                              onPressed: () => edit(i),
                                            ),
                                          if (qty > 0) ...[
                                            IconButton(
                                              tooltip: 'Quitar pieza',
                                              icon: const Icon(Icons.remove),
                                              onPressed: () => adjust(i, -1),
                                            ),
                                            Text('$qty'),
                                          ],
                                          IconButton(
                                            tooltip: 'Agregar pieza',
                                            icon: const Icon(
                                              Icons.add_circle_outline,
                                            ),
                                            onPressed: available
                                                ? () => adjust(i, 1)
                                                : null,
                                          ),
                                        ],
                                      ),
                                    );
                                  },
                                ),
                        ),
                        if (cart.isEmpty &&
                            ad &&
                            MediaQuery.viewInsetsOf(context).bottom == 0)
                          ListTile(
                            dense: true,
                            title: Text(
                              r'Publicidad de Cobrario · Pro por $79 MXN al mes',
                              style: context.note,
                            ),
                            trailing: IconButton(
                              tooltip: 'Ocultar anuncio',
                              icon: const Icon(Icons.close, size: 18),
                              onPressed: () => setState(() => ad = false),
                            ),
                          ),
                        Padding(
                          padding: const EdgeInsets.all(12),
                          child: SizedBox(
                            width: double.infinity,
                            child: cart.isEmpty
                                ? FilledButton.icon(
                                    onPressed: edit,
                                    icon: const Icon(Icons.add),
                                    label: const Text('Nuevo producto'),
                                  )
                                : FilledButton(
                                    onPressed: charge,
                                    child: Text('Cobrar ${money(total)}'),
                                  ),
                          ),
                        ),
                        if (cart.isNotEmpty)
                          TextButton(
                            onPressed: () => setState(() {
                              cart.clear();
                              search.clear();
                            }),
                            child: const Text('Vaciar ticket'),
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

class _ItemEditor extends StatefulWidget {
  final EssentialRegister register;
  final int? index;
  final String initial;
  const _ItemEditor(this.register, this.index, this.initial);
  @override
  State<_ItemEditor> createState() => _ItemEditorState();
}

class _ItemEditorState extends State<_ItemEditor> {
  final fields = <String, TextEditingController>{};
  String? error;
  @override
  void initState() {
    super.initState();
    final p = widget.index == null
        ? null
        : widget.register.items[widget.index!];
    for (final k in ['name', 'code', 'category', 'price', 'cost', 'stock']) {
      final v = p?[k];
      fields[k] = TextEditingController(
        text: v == null
            ? ''
            : k == 'price' || k == 'cost'
            ? (v / 100).toStringAsFixed(2)
            : v.toString(),
      );
    }
    if (p == null && RegExp(r'^\d{8,14}$').hasMatch(widget.initial)) {
      fields['code']!.text = widget.initial;
    }
  }

  @override
  void dispose() {
    for (final f in fields.values) {
      f.dispose();
    }
    super.dispose();
  }

  String value(String k) => fields[k]!.text.trim();
  Future<void> suggest() async {
    final p = await pickCatalogItem(
      context,
      initial: value('code').isNotEmpty
          ? value('code')
          : value('name').isNotEmpty
          ? value('name')
          : widget.initial,
    );
    if (!mounted || p == null) return;
    fields['name']!.text = p.label;
    fields['category']!.text = p.category;
    if (gtinKey(value('code')) != gtinKey(p.code)) {
      fields['code']!.text = p.code;
    }
    setState(() => error = null);
  }

  void save() {
    final item = <String, dynamic>{
      'name': value('name'),
      'code': value('code'),
      'category': value('category'),
      'price': counterMoney(value('price')),
      'cost': value('cost').isEmpty ? 0 : counterMoney(value('cost')),
      'stock': int.tryParse(value('stock'), radix: 10),
    };
    try {
      widget.register.edit(item, index: widget.index);
      Navigator.pop(context, item);
    } on StateError catch (e) {
      setState(() => error = e.message);
    } catch (_) {
      setState(
        () => error = 'Revisa el nombre, precio mayor a cero, costo y existencias enteras.',
      );
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.index == null ? 'Nuevo producto' : 'Editar producto'),
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (widget.index == null)
            OutlinedButton.icon(
              onPressed: suggest,
              icon: const Icon(Icons.search),
              label: const Text('Buscar en catálogo mexicano'),
            ),
          for (final e in const {
            'name': 'Nombre',
            'code': 'Código de barras',
            'category': 'Categoría',
            'price': 'Precio MXN',
            'cost': 'Costo MXN',
            'stock': 'Existencias en piezas',
          }.entries)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: TextField(
                controller: fields[e.key],
                maxLength: e.key == 'code' ? 40 : 100,
                keyboardType: ['price', 'cost', 'stock'].contains(e.key)
                    ? TextInputType.numberWithOptions(decimal: e.key != 'stock')
                    : TextInputType.text,
                decoration: InputDecoration(
                  labelText: e.value,
                  counterText: '',
                  suffixIcon: e.key != 'code'
                      ? null
                      : IconButton(
                          icon: const Icon(Icons.barcode_reader),
                          tooltip: 'Escanear código de barras',
                          onPressed: () async {
                            final code = await scanCatalogCode(context);
                            if (mounted && code != null) {
                              fields['code']!.text = code;
                            }
                          },
                        ),
                ),
              ),
            ),
          counterGap,
          if (error != null) Text(error!, style: context.alertText),
          FilledButton(
            onPressed: save,
            child: const Text('Guardar en inventario'),
          ),
        ],
      ),
    ),
  );
}

class _BackupDialog extends StatefulWidget {
  final bool saving;
  const _BackupDialog(this.saving);

  @override
  State<_BackupDialog> createState() => _BackupDialogState();
}

class _BackupDialogState extends State<_BackupDialog> {
  final password = TextEditingController(), repeat = TextEditingController();
  String? error;

  @override
  void dispose() {
    password.dispose();
    repeat.dispose();
    super.dispose();
  }

  void submit() {
    if (!EssentialBackup.valid(password.text)) {
      setState(() => error = 'Usa al menos 12 caracteres.');
    } else if (widget.saving && password.text != repeat.text) {
      setState(() => error = 'Las contraseñas no coinciden.');
    } else {
      Navigator.pop(context, password.text);
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    scrollable: true,
    title: Text(widget.saving ? 'Cifrar copia' : 'Abrir copia'),
    content: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          widget.saving
              ? 'Usa una contraseña única de al menos 12 caracteres. La necesitarás para restaurar en otro dispositivo. Cobrario no puede recuperarla.'
              : 'Escribe la contraseña que usaste al guardar esta copia.',
        ),
        for (final c in [password, if (widget.saving) repeat])
          Padding(
            padding: const EdgeInsets.only(top: 16),
            child: TextField(
              controller: c,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              enableIMEPersonalizedLearning: false,
              maxLength: 128,
              decoration: InputDecoration(
                labelText: c == password
                    ? 'Contraseña de la copia'
                    : 'Repetir contraseña',
                counterText: '',
              ),
              textInputAction: widget.saving && c == password
                  ? TextInputAction.next
                  : TextInputAction.done,
              onSubmitted: widget.saving && c == password
                  ? null
                  : (_) => submit(),
            ),
          ),
        if (error != null) Text(error!, style: context.alertText),
      ],
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Cancelar'),
      ),
      FilledButton(
        onPressed: submit,
        child: Text(widget.saving ? 'Cifrar y guardar' : 'Abrir copia'),
      ),
    ],
  );
}
