import 'package:material_ui/material_ui.dart';

import 'catalog_search.dart';
import 'product_limits.dart';
import 'scan_view.dart';
import 'store.dart' show Store;
import 'team.dart';

export 'catalog_search.dart';

class CatalogConsent extends StatelessWidget {
  final bool checked;
  final ValueChanged<bool> changed;
  const CatalogConsent({
    super.key,
    required this.checked,
    required this.changed,
  });

  @override
  Widget build(BuildContext context) => CheckboxListTile(
    contentPadding: EdgeInsets.zero,
    controlAffinity: ListTileControlAffinity.leading,
    value: checked,
    onChanged: (value) => changed(value == true),
    title: const Text('Aportar al catálogo comunitario'),
    subtitle: const Text(
      'Confirmo que es de fábrica, sin personalizar. Al coincidir dos negocios '
      'se comparten solo código, nombre y categoría. Si coinciden código, nombre '
      'y presentación, se aplican automáticamente las correcciones ortográficas '
      'del Superadmin. Mis cambios prevalecen.',
    ),
  );
}

Future<CatalogItem?> pickCatalogItem(
  BuildContext context,
  Store store, {
  String initial = '',
  bool exact = false,
}) async {
  if (store.pos == null ||
      !store.can('prices') ||
      (exact && !commercialGtin(initial))) {
    return null;
  }
  FocusScope.of(context).unfocus();
  return Navigator.push<CatalogItem>(
    context,
    MaterialPageRoute(builder: (_) => _Picker(store, initial, exact)),
  );
}

class _Picker extends StatefulWidget {
  final Store store;
  final String initial;
  final bool exact;
  const _Picker(this.store, this.initial, this.exact);
  @override
  State<_Picker> createState() => _PickerState();
}

class _PickerState extends State<_Picker> {
  late final query = TextEditingController(text: widget.initial);
  String? selectedSize;
  List<CatalogItem> items = const [];
  String? message;
  bool busy = false;
  int revision = 0;

  @override
  void initState() {
    super.initState();
    if (widget.exact) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) search();
      });
    }
  }

  @override
  void dispose() {
    query.dispose();
    super.dispose();
  }

  void clearResults(String _) => setState(() {
    revision++;
    items = const [];
    message = selectedSize = null;
    busy = false;
  });

  Future<void> scan() async {
    final code = await scanCatalogCode(context);
    if (!mounted || code == null) return;
    query.clear();
    clearResults(code);
    if (!commercialGtin(code)) {
      setState(
        () => message =
            'Código interno o no admitido. Puedes darlo de alta manualmente.',
      );
      return;
    }
    query.text = code;
    await search();
  }

  Future<void> search() async {
    if (busy) return;
    final q = query.text.trim();
    if (q.length < 3 ||
        q.length > productNameLimit ||
        (RegExp(r'^[0-9]+$').hasMatch(q) && !commercialGtin(q))) {
      setState(
        () => message =
            'Escribe de 3 a $productNameLimit caracteres del nombre o un código comercial completo.',
      );
      return;
    }
    FocusScope.of(context).unfocus();
    final id = ++revision;
    setState(() {
      busy = true;
      items = const [];
      message = selectedSize = null;
    });
    try {
      final db = widget.store;
      final pos = db.pos!;
      db.requirePermission('prices');
      final reply = await pos.api.request('global-catalog', {'query': q});
      if (!mounted || revision != id) return;
      db.requirePermission('prices');
      final hits = CatalogItem.parse(reply['products'], q);
      setState(() {
        items = hits;
        if (hits.isEmpty) {
          message = 'Sin coincidencias confirmadas. Puedes registrar el producto a mano.';
        }
      });
    } catch (_) {
      if (mounted && revision == id) {
        setState(
          () => message = 'No se pudo consultar el catálogo. Revisa la conexión o registra el producto a mano.',
        );
      }
    } finally {
      if (mounted && revision == id) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final sizes = items.map((p) => p.presentation).whereType<String>().toSet();
    final visible = selectedSize == null
        ? items
        : items.where((p) => p.presentation == selectedSize).toList();
    return Scaffold(
      appBar: AppBar(title: const Text('Catálogo comunitario')),
      body: SafeArea(
        child: ListView(
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          padding: const EdgeInsets.all(16),
          children: [
            TextField(
              controller: query,
              autofocus: query.text.isEmpty,
              readOnly: widget.exact,
              minLines: 1,
              maxLines: 6,
              textInputAction: TextInputAction.search,
              onChanged: clearResults,
              onSubmitted: (_) => search(),
              decoration: InputDecoration(
                labelText: 'Nombre o código comercial',
                hintText: 'Ej. Leche entera 1 L',
                counterText: query.text.length >= productNameLimit - 30
                    ? '${query.text.length}/$productNameLimit'
                    : '',
                suffixIcon: widget.exact
                    ? null
                    : IconButton(
                        icon: const Icon(Icons.barcode_reader),
                        tooltip: 'Escanear producto',
                        onPressed: scan,
                      ),
              ),
            ),
            const SizedBox(height: 12),
            FilledButton.icon(
              onPressed: busy ? null : search,
              icon: const Icon(Icons.search),
              label: Text(busy ? 'Buscando…' : 'Buscar'),
            ),
            if (busy) const LinearProgressIndicator(),
            if (!busy && visible.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 24),
                child: Text(
                  message ?? 'Consulta en línea productos confirmados por dos negocios. Revisa el código y la presentación del envase antes de elegir.',
                ),
              ),
            if (sizes.length > 1)
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Row(
                  children: [
                    for (final size in <String?>[null, ...sizes])
                      Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: ChoiceChip(
                          label: Text(size ?? 'Todas'),
                          selected: size == selectedSize,
                          onSelected: (active) => setState(
                            () => selectedSize = active ? size : null,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            for (final p in visible)
              ListTile(
                title: Text(
                  p.name,
                  softWrap: true,
                  overflow: TextOverflow.visible,
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                subtitle: Text(
                  [p.category, p.code].where((s) => s.isNotEmpty).join(' · '),
                ),
                trailing: const Icon(Icons.add_circle_outline),
                onTap: () => Navigator.pop(context, p),
              ),
          ],
        ),
      ),
    );
  }
}
