import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'store.dart';
import 'shared_screen.dart';

const _brand = Color(0xff2859eb);

ThemeData pointTheme(Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final scheme = ColorScheme.fromSeed(seedColor: _brand, brightness: brightness)
      .copyWith(
        primary: dark ? const Color(0xff9abaff) : _brand,
        surface: dark ? const Color(0xff182235) : Colors.white,
        onSurface: dark ? const Color(0xffedf3ff) : const Color(0xff182137),
        onSurfaceVariant: dark
            ? const Color(0xffb1bfd6)
            : const Color(0xff59687e),
        primaryContainer: dark
            ? const Color(0xff253e6a)
            : const Color(0xffe4edff),
        onPrimaryContainer: dark ? const Color(0xffc5d9ff) : _brand,
        outlineVariant: dark
            ? const Color(0xff35435b)
            : const Color(0xffe1e7f1),
      );
  return ThemeData(
    colorScheme: scheme,
    scaffoldBackgroundColor: dark
        ? const Color(0xff0e1625)
        : const Color(0xfff5f7fc),
    canvasColor: scheme.surface,
    appBarTheme: AppBarTheme(
      backgroundColor: scheme.surface,
      foregroundColor: scheme.onSurface,
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: scheme.surface,
      indicatorColor: scheme.primaryContainer,
      height: 70,
      labelTextStyle: const WidgetStatePropertyAll(TextStyle(fontSize: 12)),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: scheme.surface,
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(60, 50),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    ),
  );
}

class PointAppearance extends StatefulWidget {
  final SharedPreferences prefs;
  final Widget home;
  const PointAppearance({super.key, required this.prefs, required this.home});

  @override
  State<PointAppearance> createState() => _PointAppearanceState();
}

class _PointAppearanceState extends State<PointAppearance> {
  static const key = 'point.theme';
  late bool dark = widget.prefs.getString(key) == 'dark';
  final lightTheme = pointTheme(Brightness.light);
  final darkTheme = pointTheme(Brightness.dark);

  Future<void> toggle() async {
    setState(() => dark = !dark);
    await widget.prefs.setString(key, dark ? 'dark' : 'light');
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Cobrario',
    debugShowCheckedModeBanner: false,
    theme: lightTheme,
    darkTheme: darkTheme,
    themeMode: dark ? ThemeMode.dark : ThemeMode.light,
    builder: (context, child) => SharedScreen(child: child!),
    home: widget.home,
  );
}

class ThemeButton extends StatelessWidget {
  const ThemeButton({super.key});
  @override
  Widget build(BuildContext context) {
    final appearance = context.findAncestorStateOfType<_PointAppearanceState>();
    if (appearance == null) return const SizedBox.shrink();
    return IconButton(
      tooltip: context.isDark ? 'Usar tema claro' : 'Usar tema oscuro',
      icon: Icon(
        context.isDark ? Icons.light_mode_outlined : Icons.dark_mode_outlined,
      ),
      onPressed: appearance.toggle,
    );
  }
}

extension PointColors on BuildContext {
  ColorScheme get scheme => Theme.of(this).colorScheme;
  bool get isDark => scheme.brightness == Brightness.dark;
  Color get surface => scheme.surface;
  Color get ink => scheme.onSurface;
  Color get muted => scheme.onSurfaceVariant;
  Color get accent => scheme.primary;
  Color get pale => scheme.primaryContainer;
  Color get warning =>
      isDark ? const Color(0xffffbd79) : const Color(0xffa35708);
  Color get success =>
      isDark ? const Color(0xff6edcb6) : const Color(0xff087853);
  TextStyle get note => TextStyle(color: muted, fontSize: 14);
  TextStyle get small => TextStyle(color: muted, fontSize: 13);
  TextStyle get errorText => TextStyle(color: scheme.error, fontSize: 14);
  TextStyle get alertText => bold(14, warning);
}

TextStyle bold(double size, [Color? color]) =>
    TextStyle(fontSize: size, fontWeight: FontWeight.w600, color: color);
String date(int at) =>
    DateFormat('dd/MM/yyyy · HH:mm')
        .format(DateTime.fromMillisecondsSinceEpoch(at));
Widget thumbnail(RecordMap p) => SizedBox.square(
  dimension: 44,
  child: p['image'] == ''
      ? const Icon(Icons.inventory_2_outlined)
      : Image.asset(
          'assets/products/${p['image']}',
          errorBuilder: (_, _, _) => const Icon(Icons.inventory_2_outlined),
        ),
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
