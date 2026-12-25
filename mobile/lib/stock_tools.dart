import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'team.dart';
import 'theme.dart';
import 'ticket.dart';

part 'layaways.dart';
part 'lot_views.dart';

const _gap = SizedBox(height: 14);
const _hint = TextStyle(color: muted, fontSize: 14);
const _warning = TextStyle(color: Color(0xffa13219), fontSize: 14);
String _day(DateTime value) => DateFormat('dd/MM/yyyy').format(value);
DateTime _at(int value) => DateTime.fromMillisecondsSinceEpoch(value);

Widget _panel(List<Widget> items) => Container(
  margin: const EdgeInsets.only(bottom: 12),
  padding: const EdgeInsets.all(16),
  decoration: BoxDecoration(
    color: Colors.white,
    borderRadius: BorderRadius.circular(16),
  ),
  child: Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: items,
  ),
);

Widget _pair(String label, String value, {Color color = ink}) => Padding(
  padding: const EdgeInsets.symmetric(vertical: 4),
  child: Wrap(
    alignment: WrapAlignment.spaceBetween,
    spacing: 10,
    children: [
      Text(label, style: _hint),
      Text(value, style: bold(16, color)),
    ],
  ),
);

void _notice(BuildContext context, String value) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(value)));
}

Future<T?> _sheet<T>(
  BuildContext context,
  List<Widget> Function(BuildContext, StateSetter) body,
) => showModalBottomSheet<T>(
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  showDragHandle: true,
  builder: (ctx) => StatefulBuilder(
    builder: (ctx, refresh) => SafeArea(
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          20,
          0,
          20,
          MediaQuery.viewInsetsOf(ctx).bottom + 24,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: body(ctx, refresh),
        ),
      ),
    ),
  ),
);

Widget _datePicker(
  BuildContext context,
  String label,
  DateTime selected,
  ValueChanged<DateTime> onChanged, {
  bool past = false,
}) => ListTile(
  contentPadding: EdgeInsets.zero,
  leading: const Icon(Icons.calendar_today_outlined, color: blue, size: 20),
  title: Text(label, style: _hint),
  trailing: Text(_day(selected), style: bold(15, blue)),
  onTap: () async {
    final result = await showDatePicker(
      context: context,
      helpText: label,
      confirmText: 'Elegir',
      cancelText: 'Cancelar',
      builder: (ctx, child) => Localizations.override(
        context: ctx,
        locale: const Locale('es', 'MX'),
        delegates: GlobalMaterialLocalizations.delegates,
        child: child,
      ),
      initialDate: selected,
      firstDate: past ? DateTime(2000) : today(),
      lastDate: DateTime(today().year + 20),
    );
    if (result != null && context.mounted) onChanged(result);
  },
);

Future<RecordMap?> chooseStockProduct(BuildContext context, Store db) {
  var query = '';
  return showModalBottomSheet<RecordMap>(
    context: context,
    useSafeArea: true,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, refresh) {
        final matches = db.products
            .where(
              (p) => "${p['name']} ${p['code']}".toLowerCase().contains(query),
            )
            .toList();
        return Padding(
          padding: EdgeInsets.fromLTRB(
            16,
            0,
            16,
            MediaQuery.viewInsetsOf(ctx).bottom + 12,
          ),
          child: SizedBox(
            height: MediaQuery.sizeOf(ctx).height * .64,
            child: Column(
              children: [
                TextField(
                  decoration: const InputDecoration(
                    labelText: 'Buscar producto o código',
                    prefixIcon: Icon(Icons.search),
                  ),
                  onChanged: (v) =>
                      refresh(() => query = v.trim().toLowerCase()),
                ),
                Expanded(
                  child: matches.isEmpty
                      ? const Center(child: Text('Sin coincidencias'))
                      : ListView.builder(
                          itemCount: matches.length,
                          itemBuilder: (_, index) {
                            final p = matches[index];
                            return ListTile(
                              contentPadding: EdgeInsets.zero,
                              leading: thumbnail(p),
                              title: Text(p['name']),
                              subtitle: Text(
                                "${money(p['price'])} · ${p['stock']} en stock",
                              ),
                              onTap: () => Navigator.pop(ctx, p),
                            );
                          },
                        ),
                ),
              ],
            ),
          ),
        );
      },
    ),
  );
}

Widget _number(
  String label,
  String initial,
  ValueChanged<String> update, {
  bool currency = false,
}) => TextFormField(
  initialValue: initial,
  onChanged: update,
  keyboardType: TextInputType.numberWithOptions(decimal: currency),
  decoration: InputDecoration(
    labelText: label,
    prefixText: currency ? r'$ ' : null,
  ),
);
int _cents(String value) =>
    RegExp(r'^\d{1,9}([.,]\d{1,2})?$').hasMatch(value.trim())
    ? asCents(value.trim())
    : 0;
int _quantity(String value) =>
    RegExp(r'^\d{1,9}$').hasMatch(value.trim()) ? int.parse(value.trim()) : 0;

class PromotionsPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const PromotionsPage(this.db, {super.key, required this.save});
  @override
  State<PromotionsPage> createState() => _PromotionsPageState();
}

class _PromotionsPageState extends State<PromotionsPage> {
  Store get db => widget.db;

  Future<void> edit([RecordMap? offer]) async {
    final product = offer != null
        ? db.find(offer['product'])
        : await chooseStockProduct(context, db);
    if (product == null || !mounted) return;
    var name = offer?['defaultName'] == true ? '' : offer?['name'] ?? '',
        percent = offer?['percent']?.toString() ?? '10',
        count = offer?['min']?.toString() ?? '1';
    var start = offer != null ? _at(offer['from']) : today();
    var end = offer != null ? _at(offer['until']) : afterDays(7);
    String? error;
    final result = await _sheet<bool>(context, (ctx, refresh) {
      final pct = _quantity(percent);
      final int unit = (product['price'] * (100 - pct) + 50) ~/ 100;
      return [
        Text(
          offer == null ? 'Nueva promoción' : 'Editar promoción',
          style: bold(22),
        ),
        Text(product['name'], style: _hint),
        _gap,
        TextFormField(
          initialValue: name,
          onChanged: (v) => name = v,
          decoration: const InputDecoration(labelText: 'Nombre (opcional)'),
        ),
        _gap,
        _number('Descuento (%)', percent, (v) => refresh(() => percent = v)),
        _gap,
        _number('Unidades mínimas', count, (v) => count = v),
        _datePicker(
          ctx,
          'Inicio',
          start,
          (v) => refresh(() => start = v),
          past: true,
        ),
        _datePicker(ctx, 'Fin', end, (v) => refresh(() => end = v), past: true),
        if (pct > 0 && pct < 100)
          _pair('Precio por unidad', money(unit > 0 ? unit : 1), color: blue),
        if (error != null) Text(error!, style: _warning),
        _gap,
        FilledButton(
          onPressed: () {
            try {
              db.createPromotion(
                product,
                pct,
                _quantity(count),
                start,
                end,
                label: name,
                existing: offer,
              );
              Navigator.pop(ctx, true);
            } on StateError catch (e) {
              refresh(() => error = e.message);
            }
          },
          child: const Text('Guardar promoción'),
        ),
      ];
    });
    if (!mounted || result != true) return;
    setState(() {});
    widget.save();
    _notice(context, 'Promoción guardada');
  }

  Widget offerCard(RecordMap offer) {
    final p = db.find(offer['product']);
    final now = today().millisecondsSinceEpoch;
    final status = !offer['enabled']
        ? 'Pausada'
        : now > offer['until']
        ? 'Finalizada'
        : now < offer['from']
        ? 'Programada'
        : 'Activa';
    return _panel([
      Row(
        children: [
          thumbnail(p),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(offer['name'], style: bold(17)),
                Text(p['name'], style: _hint),
              ],
            ),
          ),
          Switch(
            value: offer['enabled'],
            onChanged: (_) {
              setState(() => db.togglePromotion(offer));
              widget.save();
            },
          ),
        ],
      ),
      _gap,
      _pair(
        "Desde ${offer['min']} uds.",
        "−${offer['percent']} %",
        color: blue,
      ),
      Text(
        "${_day(_at(offer['from']))} – ${_day(_at(offer['until']))}",
        style: _hint,
      ),
      Row(
        children: [
          Expanded(
            child: Text(
              status,
              style: bold(14, status == 'Activa' ? blue : muted),
            ),
          ),
          TextButton(onPressed: () => edit(offer), child: const Text('Editar')),
        ],
      ),
    ]);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Promociones')),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          FilledButton.icon(
            onPressed: edit,
            icon: const Icon(Icons.add),
            label: const Text('Nueva promoción'),
          ),
          _gap,
          const Text(
            'La caja aplica el mayor descuento vigente a todas las unidades del producto al alcanzar el mínimo.',
            style: _hint,
          ),
          _gap,
          if (db.promotions.isEmpty)
            _panel([
              Text('Precio normal en todos los productos', style: bold(17)),
              const Text(
                'Selecciona un producto y elige el porcentaje y las fechas de la oferta.',
                style: _hint,
              ),
            ]),
          for (final offer in db.promotions) offerCard(offer),
        ],
      ),
    ),
  );
}
