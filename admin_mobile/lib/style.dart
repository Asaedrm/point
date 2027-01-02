import 'package:material_ui/material_ui.dart';

const blue = Color(0xff305df5),
    ink = Color(0xff152344),
    muted = Color(0xff56637b),
    paper = Color(0xfff5f7fc),
    red = Color(0xffb73724);
const heading = TextStyle(
  fontWeight: FontWeight.w800,
  fontSize: 30,
  letterSpacing: -1,
  color: ink,
);
const subtle = TextStyle(fontSize: 14, color: muted, height: 1.45);
const label = TextStyle(fontWeight: FontWeight.w700, color: ink, fontSize: 16);

ThemeData theme() {
  final outline = OutlineInputBorder(
    borderRadius: BorderRadius.circular(14),
    borderSide: const BorderSide(color: Color(0xffdbe1ee)),
  );
  return ThemeData(
    useMaterial3: true,
    scaffoldBackgroundColor: paper,
    colorScheme: ColorScheme.fromSeed(
      seedColor: blue,
      primary: blue,
      surface: Colors.white,
      onSurface: ink,
    ),
    appBarTheme: const AppBarTheme(
      backgroundColor: paper,
      scrolledUnderElevation: 0,
      centerTitle: false,
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: Colors.white,
      enabledBorder: outline,
      border: outline,
      focusedBorder: outline.copyWith(
        borderSide: const BorderSide(color: blue, width: 2),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(0, 52),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
      ),
    ),
    navigationBarTheme: const NavigationBarThemeData(
      backgroundColor: Colors.white,
      indicatorColor: Color(0xffe4ebff),
      height: 72,
    ),
    dividerColor: const Color(0xffe5eaf3),
  );
}

class Brand extends StatelessWidget {
  const Brand({super.key});
  @override
  Widget build(BuildContext context) => const FittedBox(
    alignment: Alignment.centerLeft,
    fit: BoxFit.scaleDown,
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(Icons.layers_rounded, color: blue, size: 34),
        SizedBox(width: 7),
        Text(
          'Cobrario',
          style: TextStyle(
            fontSize: 22,
            fontWeight: FontWeight.w900,
            letterSpacing: -.8,
            color: ink,
          ),
        ),
        Text(
          ' Admin',
          style: TextStyle(
            fontSize: 22,
            fontWeight: FontWeight.w500,
            letterSpacing: -.8,
            color: blue,
          ),
        ),
      ],
    ),
  );
}

class Warning extends StatelessWidget {
  const Warning(this.message, {super.key});
  final String message;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 12),
    child: Semantics(
      liveRegion: true,
      child: Text(message, style: const TextStyle(color: red)),
    ),
  );
}

class Panel extends StatelessWidget {
  final Widget child;
  const Panel({super.key, required this.child});
  @override
  Widget build(BuildContext context) => Material(
    color: Colors.white,
    borderRadius: BorderRadius.circular(19),
    clipBehavior: Clip.antiAlias,
    child: child,
  );
}
