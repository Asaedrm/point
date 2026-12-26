import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import 'store.dart';

const blue = Color(0xff2859eb),
    ink = Color(0xff182137),
    muted = Color(0xff59687e),
    orange = Color(0xffa35708);
const background = Color(0xfff5f7fc);
TextStyle bold(double size, [Color color = ink]) =>
    TextStyle(fontSize: size, fontWeight: FontWeight.w600, color: color);
String date(int at) =>
    DateFormat('dd/MM/yyyy · HH:mm')
        .format(DateTime.fromMillisecondsSinceEpoch(at));
Widget thumbnail(RecordMap p) => SizedBox.square(
  dimension: 44,
  child: p['image'] == ''
      ? const Icon(Icons.inventory_2_outlined)
      : Image.asset('assets/products/${p['image']}'),
);

// Keep the reading order when a tablet is narrowed into split-screen mode.
class PanelColumns extends StatelessWidget {
  final List<Widget> first, second;
  const PanelColumns({super.key, required this.first, required this.second});

  @override
  Widget build(BuildContext context) {
    Widget stack(List<Widget> panels) => Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: panels,
    );
    return LayoutBuilder(
      builder: (context, box) {
        if (box.maxWidth < 704 ||
            MediaQuery.textScalerOf(context).scale(16) > 21) {
          return stack([...first, ...second]);
        }
        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: stack(first)),
            const SizedBox(width: 16),
            Expanded(child: stack(second)),
          ],
        );
      },
    );
  }
}
