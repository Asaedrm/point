import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'theme.dart';

const counterGap = SizedBox(height: 12);
String counterError(Object error) => switch (error) {
  StateError() => error.message,
  FormatException() => error.message,
  PosFailure(status: 409) => 'Cambió la información de la sucursal. Actualiza y verifica antes de repetir.',
  PosFailure(status: 503) =>
    'Se necesita internet. Comprueba la conexión y vuelve a intentar.',
  PosFailure() => error.toString(),
  _ => 'No se pudo comprobar el resultado. Revisa la conexión y actualiza.',
};

Future<bool> confirmCounter(
  BuildContext context,
  String title,
  String detail,
  String action,
) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: Text(title),
        content: Text(detail),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Volver'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(action),
          ),
        ],
      ),
    ) ==
    true;

Widget counterCard(List<Widget> children) => Card(
  elevation: 0,
  margin: const EdgeInsets.only(bottom: 12),
  child: Padding(
    padding: const EdgeInsets.all(16),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: children,
    ),
  ),
);

Widget counterMetric(String title, int amount, {bool alert = false}) => Builder(
  builder: (ctx) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 3),
    child: Wrap(
      alignment: WrapAlignment.spaceBetween,
      spacing: 8,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Text(title, style: ctx.note),
        Text(money(amount), style: bold(17, alert ? ctx.warning : ctx.ink)),
      ],
    ),
  ),
);
