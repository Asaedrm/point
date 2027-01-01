import 'dart:convert';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'catalog_csv.dart';
import 'categories.dart';
import 'global_catalog.dart';
import 'counter_common.dart';
import 'point_sheet.dart';
import 'store.dart';
import 'team.dart';
import 'theme.dart';

Future<String?> readCsvFile() async {
  final file = await openFile(
    acceptedTypeGroups: const [
      XTypeGroup(
        label: 'CSV',
        extensions: ['csv', 'txt', 'tsv'],
        mimeTypes: [
          'text/csv',
          'text/plain',
          'text/tab-separated-values',
          'application/vnd.ms-excel',
        ],
        uniformTypeIdentifiers: [
          'public.comma-separated-values-text',
          'public.plain-text',
        ],
      ),
    ],
  );
  if (file == null) return null;
  if (await file.length() > catalogByteLimit) {
    throw const FormatException('El archivo supera 1 MB.');
  }
  final bytes = await file.readAsBytes();
  String csv;
  try {
    csv = utf8.decode(bytes);
  } on FormatException {
    throw const FormatException('Guarda el archivo como CSV UTF-8.');
  }
  return csv;
}

Future<RecordMap?> quickProduct(
  BuildContext context,
  Store db,
  String code, {
  bool sell = true,
}) async {
  if (!db.canImport || db.shop['lanActive'] == true) {
    throw StateError('Solicita el alta al encargado.');
  }
  if (code.isEmpty ||
      code.length > 40 ||
      code.contains(RegExp(r'[\x00-\x1f]'))) {
    throw StateError('El código debe tener de 1 a 40 caracteres imprimibles.');
  }
  final before = lookupProduct(db.allProducts, code);
  if (before != null) {
    if (before['archived'] == true) {
      throw StateError(
        'El código ya está archivado. Reactívalo desde el inventario.',
      );
    }
    return before;
  }
  var name = '', price = '', stock = '1', unit = 'pza', cost = '';
  String? suggestedCategory;
  int selection = 0;
  var shareCatalog = false;
  final eligible = db.pos != null && commercialGtin(code);
  final categories = CategoryCatalog(db.products);
  final saved = await showSheetForm<RecordMap>(
    context,
    title: 'Alta rápida',
    builder: (ctx, refresh) {
      final product = <String, dynamic>{if (unit != 'pza') 'unit': unit};
      final category =
          suggestedCategory ?? categories.suggestion(name) ?? uncategorized;
      final value = counterMoney(price),
          qty = parseQty(product, stock),
          purchase = counterMoney(cost);
      final valid =
          name.trim().isNotEmpty &&
          value != null &&
          value > 0 &&
          qty != null &&
          qty > 0 &&
          qty <= 999999 &&
          (cost.isEmpty || purchase != null);
      Widget number(String label, String text, ValueChanged<String> changed) =>
          TextFormField(
            initialValue: text,
            decoration: InputDecoration(labelText: label),
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            onChanged: (v) => refresh(() => changed(v)),
          );
      return [
        SelectableText('Código · $code', style: bold(16)),
        if (eligible && unit == 'pza')
          OutlinedButton.icon(
            icon: const Icon(Icons.search),
            onPressed: () async {
              final item = await pickCatalogItem(
                ctx,
                db,
                initial: code,
                exact: true,
              );
              if (item == null ||
                  !ctx.mounted ||
                  gtinKey(item.code) != gtinKey(code)) {
                return;
              }
              refresh(() {
                selection++;
                name = item.name;
                shareCatalog = false;
                suggestedCategory = item.category;
              });
            },
            label: const Text('Consultar código en catálogo comunitario'),
          ),
        if (sell) Text('El ticket actual se conserva.', style: ctx.note),
        counterGap,
        TextFormField(
          key: ValueKey(selection),
          initialValue: name,
          maxLength: 100,
          autofocus: true,
          textInputAction: TextInputAction.next,
          decoration: const InputDecoration(labelText: 'Nombre del producto'),
          onChanged: (v) => refresh(() {
            name = v;
            shareCatalog = false;
            suggestedCategory = null;
          }),
        ),
        counterGap,
        number(
          unit == 'pza' ? 'Precio por pieza' : 'Precio por $unit',
          price,
          (v) => price = v,
        ),
        counterGap,
        DropdownButtonFormField<String>(
          initialValue: unit,
          decoration: const InputDecoration(labelText: 'Unidad'),
          items: const [
            DropdownMenuItem(value: 'pza', child: Text('Pieza')),
            DropdownMenuItem(value: 'kg', child: Text('Kilogramo')),
            DropdownMenuItem(value: 'L', child: Text('Litro')),
          ],
          onChanged: (v) => refresh(() {
            unit = v!;
            shareCatalog = false;
          }),
        ),
        counterGap,
        number('Existencias iniciales ($unit)', stock, (v) => stock = v),
        if (qty == null || qty < 1 || qty > 999999)
          Text(
            'Anota la existencia incluyendo la unidad que se vende.',
            style: ctx.alertText,
          ),
        if (db.can('finance')) ...[
          counterGap,
          number('Costo por $unit (opcional)', cost, (v) => cost = v),
        ],
        if (eligible && unit == 'pza') ...[
          Text('Categoría · $category'),
          CatalogConsent(
            checked: shareCatalog,
            changed: (value) => refresh(() => shareCatalog = value),
          ),
        ],
        counterGap,
        FilledButton(
          onPressed: valid
              ? () => Navigator.pop(ctx, <String, dynamic>{
                  ...product,
                  'code': code,
                  'name': name.trim(),
                  'price': value,
                  'stock': qty,
                  'min': 0,
                  'category': category,
                  'cost': ?purchase,
                })
              : null,
          child: Text(sell ? 'Crear y agregar al ticket' : 'Crear producto'),
        ),
      ];
    },
  );
  if (saved == null || !context.mounted) return null;
  db.editProduct(null, saved, shareCatalog: shareCatalog);
  final result = lookupProduct(db.products, code);
  if (!await db.save()) {
    throw StateError(
      'No se pudo guardar. Libera espacio y revisa el catálogo.',
    );
  }
  return result;
}

Future<bool> requestProduct(BuildContext ctx, Store db, String code) async {
  if (code.isEmpty || code.length > 40) {
    throw StateError('Revisa el código leído.');
  }
  if (!await confirmCounter(
    ctx,
    '¿Solicitar el alta?',
    'El encargado de ${db.shop['name']} recibirá el código $code. Tu ticket se conserva.',
    'Enviar solicitud',
  )) {
    return false;
  }
  await db.pos!.counterChange({'action': 'request', 'code': code});
  return true;
}

class CounterCatalog extends StatefulWidget {
  final Store db;
  const CounterCatalog(this.db, {super.key});
  @override
  State<CounterCatalog> createState() => _CatalogState();
}

class _CatalogState extends State<CounterCatalog> {
  Store get db => widget.db;
  PosSync get pos => db.pos!;
  List<RecordMap> requests = [], batches = [];
  CatalogPreview? preview;
  bool busy = false;
  String? notice, error;
  @override
  void initState() {
    super.initState();
    run(load);
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy || !mounted) return;
    setState(() {
      busy = true;
      error = notice = null;
    });
    try {
      await action();
    } catch (e) {
      error = counterError(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> load() async {
    final result = await pos.counterList();
    requests = rows(result['requests'] ?? []);
    batches = rows(result['batches'] ?? []);
  }

  Future<void> inspect(String raw) async {
    preview = null;
    if (utf8.encode(raw).length > catalogByteLimit) {
      throw const FormatException('El archivo supera 1 MB.');
    }
    final parsed = CatalogPreview.parse(
      raw,
      finance: db.can('finance'),
      existing: db.allProducts,
    );
    if (!parsed.valid) {
      preview = parsed;
      return;
    }
    try {
      checkPosBody({
        'action': 'import',
        'requestId': '0' * 32,
        'rows': parsed.items,
      });
    } on StateError {
      throw const FormatException(
        'Los datos superan 256 KiB. Divide el archivo en lotes más pequeños.',
      );
    }
    final server = await pos.counterList(parsed.items);
    final problems = rows(server['errors']);
    if (server['valid'] != true && problems.isEmpty ||
        server['valid'] == true && server['count'] != parsed.items.length) {
      throw const PosFailure(502);
    }
    preview = CatalogPreview(parsed.items, problems);
  }

  Future<void> read() async {
    final csv = await readCsvFile();
    if (csv != null) await inspect(csv);
  }

  Future<void> paste() async {
    var text = '';
    final raw = await showSheetForm<String>(
      context,
      title: 'Pegar catálogo',
      builder: (ctx, refresh) => [
        const Text(
          'Incluye la fila de encabezados. Puedes copiar las columnas directamente de una hoja de cálculo.',
        ),
        counterGap,
        TextFormField(
          minLines: 4,
          maxLines: 10,
          autocorrect: false,
          enableSuggestions: false,
          decoration: const InputDecoration(labelText: 'Datos del catálogo'),
          onChanged: (v) => text = v,
        ),
        counterGap,
        FilledButton(
          onPressed: () => Navigator.pop(ctx, text),
          child: const Text('Revisar filas'),
        ),
      ],
    );
    if (raw != null) await run(() => inspect(raw));
  }

  Future<void> import() async {
    final items = preview;
    if (items == null ||
        !items.valid ||
        !await confirmCounter(
          context,
          '¿Importar ${items.items.length} productos?',
          'Se agregarán con sus existencias iniciales a ${db.shop['name']}. Podrás revertir el lote si ningún producto se ha vendido o modificado.',
          'Confirmar importación',
        )) {
      return;
    }
    await run(() async {
      final result = await pos.counterChange({
        'action': 'import',
        'rows': items.items,
      });
      preview = null;
      notice =
          "Lote #${result['id']} · ${result['count']} productos importados.";
      await load();
    });
  }

  Future<void> undo(RecordMap batch) async {
    if (!await confirmCounter(
      context,
      "¿Revertir el lote #${batch['id']}?",
      "Se quitarán sus ${batch['count']} productos. Si hay ventas o ediciones, se conservará el lote completo.",
      'Revertir lote',
    )) {
      return;
    }
    await run(() async {
      try {
        await pos.counterChange({'action': 'undo', 'id': batch['id']});
      } on PosFailure catch (e) {
        if (e.status == 409) {
          throw StateError(
            'No se puede revertir un lote que ya se usó, cambió o revirtió. Actualiza para revisar el estado.',
          );
        }
        rethrow;
      }
      notice = 'Importación revertida.';
      preview = null;
      await load();
    });
  }

  Future<void> resolve(RecordMap row, bool create) async {
    if (create) {
      try {
        final product = await quickProduct(
          context,
          db,
          row['code'],
          sell: false,
        );
        if (product == null) return;
        await pos.sync();
        if (pos.pending > 0) {
          throw StateError('El alta se confirmará al sincronizar la caja.');
        }
        if (mounted) await run(load);
      } catch (e) {
        if (mounted) setState(() => error = counterError(e));
      }
    } else if (await confirmCounter(
      context,
      '¿Descartar solicitud?',
      row['code'],
      'Descartar',
    )) {
      await run(() async {
        await pos.counterChange({'action': 'dismiss', 'id': row['id']});
        await load();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = preview;
    final template = db.can('finance')
        ? catalogTemplate
        : catalogTemplate
              .replaceAll(',5.00,', ',,')
              .replaceAll(',25.00,', ',,');
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Altas de productos'),
          actions: [
            IconButton(
              tooltip: 'Actualizar solicitudes',
              onPressed: busy ? null : () => run(load),
              icon: const Icon(Icons.refresh),
            ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 760),
              child: busy
                  ? const Center(child: CircularProgressIndicator())
                  : ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        Text(db.shop['name'], style: bold(18)),
                        counterGap,
                        if (error != null)
                          Text(error!, style: context.alertText),
                        if (notice != null)
                          Text(notice!, style: bold(16, context.success)),
                        if (db.canImport)
                          counterCard([
                            Text('Importar catálogo', style: bold(18)),
                            const Text(
                              'Hasta 500 productos nuevos por lote. Usa CSV UTF-8 y marca la columna código como texto para conservar los ceros.',
                            ),
                            ExpansionTile(
                              tilePadding: EdgeInsets.zero,
                              title: const Text('Plantilla y ejemplo'),
                              children: [
                                SelectableText(template),
                                const Text(
                                  'Escribe el precio en pesos y la cantidad en piezas, kg o litros. Sustituye los ejemplos antes de importar.',
                                ),
                                TextButton.icon(
                                  onPressed: () async {
                                    await Clipboard.setData(
                                      ClipboardData(text: template),
                                    );
                                    if (context.mounted) {
                                      ScaffoldMessenger.of(context)
                                          .showSnackBar(
                                            const SnackBar(
                                              content: Text(
                                                'Plantilla CSV copiada.',
                                              ),
                                            ),
                                          );
                                    }
                                  },
                                  icon: const Icon(Icons.copy),
                                  label: const Text('Copiar plantilla CSV'),
                                ),
                              ],
                            ),
                            FilledButton.icon(
                              onPressed: () => run(read),
                              icon: const Icon(Icons.upload_file),
                              label: const Text('Elegir archivo CSV'),
                            ),
                            TextButton(
                              onPressed: paste,
                              child: const Text('Pegar desde una hoja'),
                            ),
                            if (p != null) ...[
                              const Divider(),
                              if (!p.valid) ...[
                                Text(
                                  '${p.errors.length} errores. No se agregó ningún producto.',
                                  style: context.alertText,
                                ),
                                for (final e in p.errors)
                                  Text(
                                    "Fila ${e['row'] + 1} · ${e['message']}",
                                  ),
                              ] else ...[
                                Text(
                                  '${p.items.length} filas validadas',
                                  style: bold(16, context.success),
                                ),
                                ExpansionTile(
                                  initiallyExpanded: p.items.length <= 5,
                                  tilePadding: EdgeInsets.zero,
                                  title: const Text('Vista previa'),
                                  children: [
                                    for (final item in p.items)
                                      ListTile(
                                        contentPadding: EdgeInsets.zero,
                                        title: Text(
                                          "${item['code']} · ${item['name']}",
                                        ),
                                        subtitle: Text(
                                          [
                                            "${item['category']}",
                                            money(item['price']) +
                                                perUnit(item),
                                            displayQty(
                                              item,
                                              item['stock'],
                                              pieces: true,
                                            ),
                                            if (item['cost'] != null)
                                              "Costo ${money(item['cost'])}",
                                            if (item['min'] != null)
                                              "Mínimo ${displayQty(item, item['min'])}",
                                          ].join(' · '),
                                        ),
                                      ),
                                  ],
                                ),
                                FilledButton(
                                  onPressed: import,
                                  child: Text(
                                    'Importar ${p.items.length} productos',
                                  ),
                                ),
                              ],
                            ],
                          ]),
                        Text('Solicitudes pendientes', style: bold(18)),
                        if (requests.isEmpty)
                          const Text('No hay solicitudes en esta sucursal.'),
                        for (final row in requests)
                          counterCard([
                            SelectableText(row['code'], style: bold(17)),
                            Text(
                              "${row['actor']} · ${date(row['at'])}",
                              style: context.note,
                            ),
                            if (db.can('prices'))
                              Wrap(
                                children: [
                                  if (db.canImport)
                                    TextButton(
                                      onPressed: () => resolve(row, true),
                                      child: const Text('Crear producto'),
                                    ),
                                  TextButton(
                                    onPressed: () => resolve(row, false),
                                    child: const Text('Descartar'),
                                  ),
                                ],
                              ),
                          ]),
                        if (batches.isNotEmpty) ...[
                          counterGap,
                          Text('Importaciones', style: bold(18)),
                          for (final batch in batches)
                            counterCard([
                              Text(
                                "Lote #${batch['id']} · ${batch['count']} productos",
                              ),
                              Text(
                                "${batch['actor']} · ${date(batch['at'])}",
                                style: context.note,
                              ),
                              if (batch['undone'] == true)
                                const Text('Revertido')
                              else
                                OutlinedButton(
                                  onPressed: () => undo(batch),
                                  child: const Text('Revertir lote'),
                                ),
                            ]),
                        ],
                      ],
                    ),
            ),
          ),
        ),
      ),
    );
  }
}
