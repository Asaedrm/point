import 'dart:convert';

import 'package:flutter/foundation.dart' show compute;
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'growth.dart' show normalizeSearch;
import 'scan_view.dart';
import 'store.dart' show RecordMap, shopDomain;
import 'theme.dart';

class CatalogItem {
  final String code, name, brand, pack, category, search;
  CatalogItem(RecordMap row)
    : code = row['code'],
      name = row['name'],
      brand = row['brand'],
      pack = row['pack'],
      category = row['category'],
      search = normalizeSearch(
        ['name', 'brand', 'pack', 'code'].map((k) => row[k]).join(' '),
      );

  String get label {
    var text = name;
    for (final extra in [brand, pack]) {
      if (extra.isNotEmpty &&
          text.length + extra.length < 100 &&
          !normalizeSearch(text)
              .replaceAll(' ', '')
              .contains(normalizeSearch(extra).replaceAll(' ', ''))) {
        text += ' $extra';
      }
    }
    return text.characters.take(100).toString().trim();
  }
}

String gtinKey(String input) =>
    RegExp(r'^(?:[0-9]{8}|[0-9]{12,14})$').hasMatch(input)
    ? input.padLeft(14, '0')
    : input;

class MexicanCatalog {
  final Map<String, CatalogItem> _index;
  MexicanCatalog(Iterable<CatalogItem> rows)
    : _index = {for (final item in rows) gtinKey(item.code): item};
  int get length => _index.length;
  CatalogItem? exact(String code) => _index[gtinKey(code.trim())];
  Iterable<CatalogItem> search(String text) {
    final q = normalizeSearch(text);
    if (q.length < 3) return const [];
    final match = exact(q);
    if (match != null) return [match];
    final parts = q.split(RegExp(r'\s+'));
    return _index.values
        .where((row) => parts.every(row.search.contains))
        .take(40);
  }

  static MexicanCatalog parse(String data) {
    final rows = jsonDecode(data)['products'] as List;
    return MexicanCatalog(rows.cast<RecordMap>().map(CatalogItem.new));
  }

  static Future<MexicanCatalog>? _cache;
  static Future<MexicanCatalog> load() => _cache ??= _read();
  static Future<MexicanCatalog> _read() async {
    try {
      final data = await rootBundle.loadString(
        'assets/catalogo-mx.txt',
        cache: false,
      );
      return await compute(parse, data);
    } catch (_) {
      _cache = null;
      rethrow;
    }
  }
}

Future<String?> scanCatalogCode(BuildContext context) {
  var read = false;
  return Navigator.push<String>(
    context,
    MaterialPageRoute(
      builder: (ctx) => Scaffold(
        appBar: AppBar(title: const Text('Escanear producto')),
        body: SafeArea(
          child: Center(
            child: SizedBox(
              height: 320,
              child: ScanView(
                onRead: (code) {
                  if (read) return;
                  read = true;
                  Navigator.pop(ctx, code);
                },
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

Future<CatalogItem?> pickCatalogItem(
  BuildContext context, {
  String initial = '',
  bool exact = false,
}) {
  FocusScope.of(context).unfocus();
  return Navigator.push<CatalogItem>(
    context,
    MaterialPageRoute(builder: (_) => _Picker(initial, exact)),
  );
}

class _Picker extends StatefulWidget {
  final String initial;
  final bool exact;
  const _Picker(this.initial, this.exact);
  @override
  State<_Picker> createState() => _PickerState();
}

class _PickerState extends State<_Picker> {
  late final query = TextEditingController(text: widget.initial);
  late final catalog = MexicanCatalog.load();
  @override
  void dispose() {
    query.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Catálogo mexicano')),
    body: SafeArea(
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.all(16),
            child: TextField(
              controller: query,
              autofocus: query.text.isEmpty,
              readOnly: widget.exact,
              maxLength: 100,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                labelText: 'Nombre, marca o código',
                counterText: '',
                suffixIcon: widget.exact
                    ? null
                    : IconButton(
                        icon: const Icon(Icons.barcode_reader),
                        tooltip: 'Escanear producto',
                        onPressed: () async {
                          final code = await scanCatalogCode(context);
                          if (mounted && code != null) {
                            setState(() => query.text = code);
                          }
                        },
                      ),
              ),
            ),
          ),
          Expanded(
            child: FutureBuilder<MexicanCatalog>(
              future: catalog,
              builder: (_, snapshot) {
                if (snapshot.hasError) {
                  return const Center(
                    child: Text(
                      'No se pudo abrir el catálogo. Puedes capturar el producto a mano.',
                    ),
                  );
                }
                final db = snapshot.data;
                if (db == null) {
                  return const Center(child: CircularProgressIndicator());
                }
                final hits = widget.exact
                    ? [?db.exact(query.text)]
                    : db.search(query.text).toList();
                if (hits.isEmpty) {
                  return Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Text(
                        query.text.trim().length < 3
                            ? 'Escribe al menos tres caracteres o escanea un código.'
                            : 'Sin coincidencias. Puedes registrar el producto a mano.',
                      ),
                    ),
                  );
                }
                return ListView.separated(
                  itemCount: hits.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (ctx, i) {
                    final p = hits[i];
                    return ListTile(
                      title: Text(p.name),
                      subtitle: Text(
                        [
                          p.brand,
                          p.pack,
                          p.category,
                          p.code,
                        ].where((s) => s.isNotEmpty).join(' · '),
                      ),
                      trailing: const Icon(Icons.add_circle_outline),
                      onTap: () => Navigator.pop(ctx, p),
                    );
                  },
                );
              },
            ),
          ),
          TextButton(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (ctx) => AlertDialog(
                title: const Text('Datos del catálogo'),
                scrollable: true,
                content: SelectableText(
                  'Contiene información de Open Food Facts, disponible bajo la Open Database License (ODbL). Contenidos DbCL 1.0.\n\nAdaptado de https://github.com/Minepacman/codigos-barras-mx\n\nhttps://opendatacommons.org/licenses/odbl/1-0/\n\nDescarga la base utilizada en https://app.$shopDomain/catalogo-mx.txt',
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.pop(ctx),
                    child: const Text('Cerrar'),
                  ),
                ],
              ),
            ),
            child: Text(
              'Open Food Facts · ODbL · Ver fuentes',
              style: context.note,
            ),
          ),
        ],
      ),
    ),
  );
}
