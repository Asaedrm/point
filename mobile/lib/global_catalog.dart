import 'package:material_ui/material_ui.dart';

import 'catalog_search.dart';
import 'scan_view.dart';
import 'store.dart' show shopDomain;
import 'theme.dart';

export 'catalog_search.dart';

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
  String? selectedSize;
  void changed(String _) => setState(() => selectedSize = null);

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
              onChanged: changed,
              decoration: InputDecoration(
                labelText: 'Nombre, marca o código',
                hintText: 'Ej. Coca-Cola 500 ml',
                counterText: '',
                suffixIcon: widget.exact
                    ? null
                    : IconButton(
                        icon: const Icon(Icons.barcode_reader),
                        tooltip: 'Escanear producto',
                        onPressed: () async {
                          final code = await scanCatalogCode(context);
                          if (mounted && code != null) {
                            query.text = code;
                            changed(code);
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
                final result = widget.exact
                    ? CatalogResults([?db.exact(query.text)])
                    : db.results(query.text, selected: selectedSize);
                final hits = result.items;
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
                return Column(
                  children: [
                    if (result.sizes.length > 1)
                      SingleChildScrollView(
                        key: ValueKey(query.text),
                        scrollDirection: Axis.horizontal,
                        padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                        child: Row(
                          children: [
                            for (final size in <String?>[null, ...result.sizes])
                              Padding(
                                padding: const EdgeInsets.only(right: 8),
                                child: ChoiceChip(
                                  label: Text(size ?? 'Todas'),
                                  selected: size == selectedSize,
                                  onSelected: (active) {
                                    FocusScope.of(context).unfocus();
                                    setState(
                                      () => selectedSize = active ? size : null,
                                    );
                                  },
                                ),
                              ),
                          ],
                        ),
                      ),
                    Expanded(
                      child: ListView.separated(
                        key: ValueKey((query.text, selectedSize)),
                        keyboardDismissBehavior:
                            ScrollViewKeyboardDismissBehavior.onDrag,
                        itemCount: hits.length,
                        separatorBuilder: (_, _) => const Divider(height: 1),
                        itemBuilder: (ctx, i) {
                          final p = hits[i];
                          return ListTile(
                            title: Text(
                              p.label,
                              style: const TextStyle(
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            subtitle: Text(
                              [
                                if (p.conflict)
                                  'Verifica la presentación'
                                else if (p.pack.isEmpty)
                                  'Sin presentación',
                                p.category,
                                p.code,
                              ].where((s) => s.isNotEmpty).join(' · '),
                            ),
                            trailing: const Icon(Icons.add_circle_outline),
                            onTap: () => Navigator.pop(ctx, p),
                          );
                        },
                      ),
                    ),
                  ],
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
