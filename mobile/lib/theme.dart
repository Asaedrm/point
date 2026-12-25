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
