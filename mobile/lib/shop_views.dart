import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'theme.dart';
import 'shop_media.dart';

const _gap = SizedBox(height: 16);
const _space = SizedBox(height: 8);
const _colors = [
  '#2859EB',
  '#136B58',
  '#B63843',
  '#6332B5',
  '#F0B65E',
  '#192338',
];
final _hex = RegExp(r'^#[0-9A-Fa-f]{6}$');
const _fields = <String, (String, int)>{
  'description': ('Descripción del negocio', 300),
  'hours': ('Horarios de atención', 180),
  'location': ('Ubicación pública', 180),
  'contact': ('Contacto público', 120),
};

bool canPublishShop(RecordMap data) =>
    data['plan'] == 'Plus' &&
    const {'active', 'unpublished', 'inactive'}.contains(data['status']);

String _problem(Object? e) => switch (e) {
  PosFailure(status: 403) =>
    'Verifica que tengas permisos y que Plus siga activo.',
  PosFailure(status: 409) => 'El perfil o el nombre cambió. Vuelve a abrir la tienda para revisar los datos.',
  PosFailure(status: 400 || 422) =>
    'Revisa la dirección, los campos y las imágenes.',
  PosFailure() => e.toString(),
  _ => 'No pudimos consultar tu tienda. Vuelve a intentarlo.',
};

// Preserve the decoded bytes while the owner types. Recreating a Uint8List
// per keystroke also adds a new key to Flutter's decoded image cache.
class _ProfilePhoto extends StatefulWidget {
  final String source;
  final BoxFit fit;
  _ProfilePhoto(this.source, this.fit) : super(key: ValueKey(source));
  @override
  State<_ProfilePhoto> createState() => _ProfilePhotoState();
}

class _ProfilePhotoState extends State<_ProfilePhoto> {
  late final Widget image = decode();
  Widget decode() {
    try {
      return Image.memory(
        base64Decode(widget.source.substring(23)),
        fit: widget.fit,
        excludeFromSemantics: true,
        errorBuilder: (_, _, _) => const SizedBox.shrink(),
      );
    } on FormatException {
      return const SizedBox.shrink();
    }
  }

  @override
  Widget build(BuildContext context) => image;
}

class ShopPreview extends StatelessWidget {
  const ShopPreview(
    this.name,
    this.profile, {
    super.key,
    this.products = const [],
    this.domain,
  });
  final String name;
  final RecordMap profile;
  final List<RecordMap> products;
  final String? domain;

  @override
  Widget build(BuildContext context) {
    final hex = profile['color'] ?? '';
    final color = _hex.hasMatch(hex)
        ? Color(int.parse('FF${hex.substring(1)}', radix: 16))
        : context.accent;
    final textColor = color.computeLuminance() > .179
        ? Colors.black
        : Colors.white;
    Widget picture(String key, BoxFit fit) {
      final value = profile[key];
      if (value is! String || !value.startsWith('data:image/jpeg;base64,')) {
        return const SizedBox.shrink();
      }
      return _ProfilePhoto(value, fit);
    }

    return Material(
      borderRadius: BorderRadius.circular(18),
      clipBehavior: Clip.antiAlias,
      color: context.surface,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if ((profile['cover'] ?? '') != '')
            AspectRatio(aspectRatio: 2, child: picture('cover', BoxFit.cover))
          else
            Container(height: 8, color: color),
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (domain != null) Text(domain!, style: context.note),
                _space,
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if ((profile['logo'] ?? '') != '') ...[
                      ClipRRect(
                        borderRadius: BorderRadius.circular(12),
                        child: SizedBox.square(
                          dimension: 60,
                          child: picture('logo', BoxFit.contain),
                        ),
                      ),
                      const SizedBox(width: 12),
                    ],
                    Expanded(child: Text(name, style: bold(22))),
                  ],
                ),
                for (final key in _fields.keys)
                  if ((profile[key] ?? '') != '') ...[
                    _space,
                    if (key != 'description')
                      Text(_fields[key]!.$1, style: bold(14)),
                    Text(profile[key], style: context.note),
                  ],
                for (final product in products.take(3)) ...[
                  const Divider(height: 24),
                  Wrap(
                    spacing: 8,
                    alignment: WrapAlignment.spaceBetween,
                    children: [
                      Text(product['name']),
                      Text(money(product['price']), style: bold(15)),
                    ],
                  ),
                ],
                _gap,
                DecoratedBox(
                  decoration: BoxDecoration(
                    color: color,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Text(
                      'Recoge en tienda',
                      textAlign: TextAlign.center,
                      style: bold(15, textColor),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class ShopAccess extends StatelessWidget {
  final RecordMap data;
  final VoidCallback? upgrade;
  final VoidCallback reload;
  const ShopAccess(this.data, {super.key, this.upgrade, required this.reload});
  @override
  Widget build(BuildContext context) {
    final suspended = data['status'] == 'suspended';
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Text(
          suspended ? 'Tienda suspendida' : 'Tienda personalizada',
          style: bold(24),
        ),
        _space,
        Text(switch (data['status']) {
          'suspended' =>
            'Contacta a soporte para revisar la suspensión de esta sucursal.',
          'grace' => 'La dirección está en sus 30 días de gracia. Reactiva Plus para recuperar tu diseño, catálogo y pedidos nuevos.',
          'expired' => 'Tu dirección sigue reservada. Los QR antiguos abren Wallet y puedes reactivar tu tienda con Plus.',
          _ => 'Con Plus puedes ofrecer tu catálogo y recibir pedidos en una dirección propia para cada sucursal.',
        }),
        _space,
        Text(
          'Los pedidos anteriores siguen disponibles en Pedidos y tienda.',
          style: context.note,
        ),
        if (!suspended) ...[
          _gap,
          Text('Ejemplo de tienda', style: context.note),
          _space,
          const ShopPreview(
            'Café del Centro',
            {
              'description': 'Café de altura y pan del día.',
              'hours': 'Lunes a sábado de 8 a 18 h',
              'color': '#136B58',
            },
            domain: 'cafedelcentro.cobrario.com',
            products: [
              {'name': 'Café de olla', 'price': 3600},
            ],
          ),
          _gap,
          const Text(
            'Comparte el enlace en redes, imprime tu QR en bolsas y tarjetas y consulta visitas, pedidos y ventas.',
          ),
          _space,
          if (upgrade != null)
            FilledButton(
              onPressed: upgrade,
              child: const Text(r'Ver Plus · $149 MXN al mes'),
            )
          else
            Text(
              'El propietario puede activar Plus para todo el negocio.',
              style: context.note,
            ),
        ],
        TextButton(onPressed: reload, child: const Text('Actualizar estado')),
      ],
    );
  }
}

class ShopEditor extends StatefulWidget {
  final PosApi api;
  final RecordMap shop;
  final String name;
  final List<RecordMap> products;
  const ShopEditor(this.api, this.shop, this.name, this.products, {super.key});
  @override
  State<ShopEditor> createState() => _EditorState();
}

class _EditorState extends State<ShopEditor> {
  late final String original = widget.shop['slug'] ?? '';
  late final slug = TextEditingController(text: original);
  late final RecordMap initial = widget.shop['profile'] ?? <String, dynamic>{};
  late final text = {
    for (final key in [..._fields.keys, 'color'])
      key: TextEditingController(text: initial[key] ?? ''),
  };
  late final images = {
    for (final key in ['logo', 'cover']) key: initial[key] as String? ?? '',
  };
  Timer? timer;
  int request = 0;
  String? normalized, reason, error;
  bool busy = false, checking = false;
  bool get renamed =>
      (normalized ?? slug.text.trim()).isNotEmpty &&
      (normalized ?? slug.text.trim()) != original;
  bool get locked =>
      (widget.shop['renameAfter'] ?? 0) > DateTime.now().millisecondsSinceEpoch;
  bool get badColor =>
      text['color']!.text.isNotEmpty && !_hex.hasMatch(text['color']!.text);
  RecordMap get draft => {
    ...images,
    for (final e in text.entries) e.key: e.value.text.trim(),
  };

  @override
  void dispose() {
    timer?.cancel();
    slug.dispose();
    for (final controller in text.values) {
      controller.dispose();
    }
    super.dispose();
  }

  void check(String raw) {
    timer?.cancel();
    final step = ++request;
    setState(() {
      normalized = reason = error = null;
      checking = raw.trim().isNotEmpty && raw.trim() != original;
    });
    if (!checking) return;
    timer = Timer(const Duration(milliseconds: 420), () async {
      try {
        final result = await widget.api.request('shop/check', {
          'slug': raw.trim(),
        });
        if (!mounted || step != request) return;
        normalized = result['slug'];
        if (result['available'] != true) {
          reason = switch (result['reason']) {
            'taken' => 'Otra tienda usa esta dirección.',
            'reserved' => 'Nombre reservado. Elige otro.',
            _ => 'Usa de 3 a 48 letras y números, con al menos una letra.',
          };
        }
      } catch (e) {
        if (mounted && step == request) reason = _problem(e);
      } finally {
        if (mounted && step == request) setState(() => checking = false);
      }
    });
  }

  Future<void> pick(String key) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final src = await chooseShopImage(key == 'logo');
      if (src != null) images[key] = src;
    } catch (_) {
      error = 'Elige un JPEG de hasta 24 megapíxeles o un PNG de hasta 6 megapíxeles, menor de 8 MB.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> save() async {
    if (busy || checking || badColor || reason != null) return;
    if (renamed && original.isNotEmpty) {
      final yes = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          scrollable: true,
          title: const Text('¿Cambiar dirección?'),
          content: Text(
            'Tu dirección será $normalized.cobrario.com. Conservas los QR anteriores y podrás volver a cambiarla en 30 días.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Volver'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Cambiar dirección'),
            ),
          ],
        ),
      );
      if (!mounted || yes != true) return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = await widget.api.request('shop/save', {
        'version': widget.shop['version'],
        'slug': normalized ?? slug.text.trim(),
        'profile': draft,
      });
      if (mounted) Navigator.pop(context, result);
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = _problem(e);
        });
      }
    }
  }

  Widget preview() {
    final address =
        normalized ?? (slug.text.trim().isEmpty ? original : slug.text.trim());
    return ShopPreview(
      widget.name,
      draft,
      products: widget.products,
      domain: address.isEmpty
          ? 'Dirección automática'
          : '$address.cobrario.com',
    );
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= 860;
    final fields = ListView(
      padding: const EdgeInsets.all(16),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      children: [
        if (!wide) ...[preview(), _gap],
        Text('Dirección web', style: bold(18)),
        _space,
        TextField(
          controller: slug,
          enabled: !busy && !locked,
          maxLength: 96,
          autocorrect: false,
          enableSuggestions: false,
          onChanged: check,
          decoration: InputDecoration(
            labelText: 'Nombre de la dirección',
            suffixText: '.cobrario.com',
            errorText: reason,
            errorMaxLines: 4,
            hintText: 'Automático',
          ),
        ),
        Semantics(
          liveRegion: true,
          child: Text(
            locked
                ? "Podrás cambiarla el ${date(widget.shop['renameAfter'])}."
                : checking
                ? 'Comprobando disponibilidad…'
                : renamed && reason == null
                ? '$normalized.cobrario.com está disponible para reservar.'
                : original.isEmpty
                ? 'Déjalo vacío para generar tu dirección a partir del nombre del negocio.'
                : 'Se conserva tu dirección mientras no indiques una nueva.',
            style: context.note,
          ),
        ),
        if (reason != null)
          TextButton(
            onPressed: () => check(slug.text),
            child: const Text('Comprobar de nuevo'),
          ),
        _gap,
        Text('Identidad visual', style: bold(18)),
        _space,
        for (final key in images.keys)
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: busy ? null : () => pick(key),
                  icon: const Icon(Icons.image_outlined),
                  label: Text(key == 'logo' ? 'Logotipo' : 'Portada'),
                ),
              ),
              if (images[key]!.isNotEmpty)
                IconButton(
                  onPressed: busy
                      ? null
                      : () => setState(() => images[key] = ''),
                  tooltip: key == 'logo' ? 'Quitar logotipo' : 'Quitar portada',
                  icon: const Icon(Icons.delete_outline),
                ),
            ],
          ),
        Text(
          'JPEG o PNG de hasta 8 MB. La portada se centra y recorta según la pantalla.',
          style: context.note,
        ),
        _gap,
        Wrap(
          children: [
            for (final hex in _colors)
              IconButton(
                tooltip: 'Color $hex',
                onPressed: busy
                    ? null
                    : () => setState(() => text['color']!.text = hex),
                icon: Icon(
                  text['color']!.text.toUpperCase() == hex
                      ? Icons.check_circle
                      : Icons.circle,
                  color: Color(int.parse('FF${hex.substring(1)}', radix: 16)),
                  size: 34,
                ),
              ),
          ],
        ),
        _space,
        TextField(
          controller: text['color'],
          enabled: !busy,
          maxLength: 7,
          autocorrect: false,
          onChanged: (_) => setState(() {}),
          decoration: InputDecoration(
            labelText: 'Color de marca',
            hintText: '#2859EB',
            errorText: badColor ? 'Usa un color como #2859EB.' : null,
          ),
        ),
        Text('Información pública', style: bold(18)),
        _space,
        Text(
          'Escribe solo los datos que quieras publicar. La ubicación privada del negocio se mantiene separada.',
          style: context.note,
        ),
        _gap,
        for (final entry in _fields.entries)
          TextField(
            key: ValueKey(entry.key),
            controller: text[entry.key],
            enabled: !busy,
            maxLength: entry.value.$2,
            minLines: 1,
            maxLines: 4,
            decoration: InputDecoration(labelText: entry.value.$1),
            onChanged: (_) => setState(() {}),
          ),
        Text(
          widget.shop['status'] == 'active'
              ? 'Al guardar, el diseño se actualizará en la tienda pública.'
              : 'Guarda el diseño y después abre y comparte la tienda para recibir pedidos.',
          style: context.note,
        ),
        if (error != null)
          Semantics(
            liveRegion: true,
            child: Text(error!, style: context.errorText),
          ),
        if (busy || checking) const LinearProgressIndicator(),
        _space,
        FilledButton(
          onPressed: busy || checking || badColor || reason != null
              ? null
              : save,
          child: const Text('Guardar personalización'),
        ),
      ],
    );
    return Scaffold(
      appBar: AppBar(
        title: const Text('Personalizar tienda'),
        actions: [
          if (!wide)
            IconButton(
              tooltip: 'Vista previa',
              icon: const Icon(Icons.visibility_outlined),
              onPressed: () => showDialog<void>(
                context: context,
                builder: (ctx) => AlertDialog(
                  scrollable: true,
                  title: const Text('Vista previa'),
                  content: SizedBox(width: 360, child: preview()),
                  actions: [
                    TextButton(
                      onPressed: () => Navigator.pop(ctx),
                      child: const Text('Cerrar'),
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
      body: SafeArea(
        child: wide
            ? Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(child: fields),
                  Expanded(
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.all(16),
                      child: preview(),
                    ),
                  ),
                ],
              )
            : fields,
      ),
    );
  }
}

String conversion(RecordMap period) {
  final visits = period['visits'] as int;
  if (visits == 0) return '—';
  return "${(100 * period['orders'] / visits).toStringAsFixed(1)}%";
}

class ShopStats extends StatefulWidget {
  final PosApi api;
  final String name;
  const ShopStats(this.api, this.name, {super.key});
  @override
  State<ShopStats> createState() => _ShopStatsState();
}

class _ShopStatsState extends State<ShopStats> {
  int days = 30;
  late Future<RecordMap> report = load();
  Future<RecordMap> load() => widget.api.request('shop/stats', {'days': days});
  void select(int value) => setState(() {
    days = value;
    report = load();
  });
  Widget compare(RecordMap data) {
    final RecordMap now = data['current'], before = data['previous'];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final entry in const {
          'visits': 'Visitas',
          'orders': 'Pedidos recibidos',
          'completed': 'Completados',
          'conversion': 'Conversión',
          'sales': 'Ventas en línea',
        }.entries)
          Builder(
            builder: (context) {
              String format(RecordMap period) => switch (entry.key) {
                'conversion' => conversion(period),
                'sales' => money(period['sales']),
                _ => period[entry.key].toString(),
              };
              return Padding(
                padding: const EdgeInsets.symmetric(vertical: 7),
                child: Wrap(
                  alignment: WrapAlignment.spaceBetween,
                  spacing: 12,
                  children: [
                    Text(entry.value),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Text(format(now), style: bold(17)),
                        Text('Antes · ${format(before)}', style: context.note),
                      ],
                    ),
                  ],
                ),
              );
            },
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Estadísticas de tienda'),
      actions: [
        IconButton(
          tooltip: 'Actualizar',
          onPressed: () => select(days),
          icon: const Icon(Icons.refresh),
        ),
      ],
    ),
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: FutureBuilder<RecordMap>(
            future: report,
            builder: (_, snapshot) {
              final ready = snapshot.connectionState == ConnectionState.done;
              final result = ready ? snapshot.data : null;
              final branches = rows(result?['branches'] ?? []);
              final products = rows(result?['products'] ?? []);
              return ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  Text(widget.name, style: bold(22)),
                  _space,
                  Wrap(
                    spacing: 8,
                    children: [
                      for (final count in [7, 30, 90])
                        ChoiceChip(
                          label: Text('$count días'),
                          selected: days == count,
                          onSelected: (_) => select(count),
                        ),
                    ],
                  ),
                  _space,
                  Text(
                    'Últimos $days días, incluido hoy, frente a los $days anteriores. Corte diario en UTC.',
                    style: context.note,
                  ),
                  _gap,
                  if (!ready)
                    const LinearProgressIndicator()
                  else if (snapshot.hasError) ...[
                    Text(_problem(snapshot.error), style: context.errorText),
                    OutlinedButton(
                      onPressed: () => select(days),
                      child: const Text('Reintentar'),
                    ),
                  ] else if (result != null) ...[
                    Material(
                      borderRadius: BorderRadius.circular(16),
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: compare(result),
                      ),
                    ),
                    _space,
                    Text(
                      'La conversión divide los pedidos recibidos entre las visitas. Sin visitas se muestra un guion.',
                      style: context.note,
                    ),
                    _gap,
                    Text('Productos más consultados', style: bold(18)),
                    if (products.isEmpty)
                      Text(
                        'Sin consultas durante este periodo.',
                        style: context.note,
                      ),
                    for (final p in products)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(p['name']),
                        trailing: Text("${p['views']}", style: bold(16)),
                      ),
                    if (branches.length > 1) ...[
                      _gap,
                      Text('Comparar sucursales', style: bold(18)),
                      for (final branch in branches)
                        ExpansionTile(
                          key: ValueKey(branch['id']),
                          title: Text(branch['name']),
                          subtitle: Text(
                            "${branch['current']['visits']} visitas · ${money(branch['current']['sales'])}",
                          ),
                          childrenPadding: const EdgeInsets.all(12),
                          children: [compare(branch)],
                        ),
                    ],
                  ],
                ],
              );
            },
          ),
        ),
      ),
    ),
  );
}
