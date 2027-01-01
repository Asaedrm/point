import 'package:material_ui/material_ui.dart';

import 'categories.dart';

class CategoryField extends StatefulWidget {
  final CategoryCatalog catalog;
  final String initial;
  final String? suggestion;
  final bool required;
  final ValueChanged<String> onSaved;
  final VoidCallback? onChanged;

  const CategoryField(
    this.catalog, {
    super.key,
    this.initial = '',
    this.suggestion,
    this.required = false,
    required this.onSaved,
    this.onChanged,
  });

  @override
  State<CategoryField> createState() => _CategoryFieldState();
}

class _CategoryFieldState extends State<CategoryField> {
  late final controller = TextEditingController(text: widget.initial);

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  void select(String value) {
    setState(() => controller.text = value);
    widget.onChanged?.call();
    FocusScope.of(context).unfocus();
  }

  @override
  Widget build(BuildContext context) {
    final suggestion = widget.suggestion;
    final options = {...widget.catalog.options, uncategorized};
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        TextFormField(
          controller: controller,
          textInputAction: widget.required
              ? TextInputAction.done
              : TextInputAction.next,
          onChanged: (_) {
            setState(() {});
            widget.onChanged?.call();
          },
          decoration: InputDecoration(
            labelText: 'Categoría',
            hintText: widget.required ? 'Escribe o elige una' : uncategorized,
            errorMaxLines: 2,
            suffixIcon: PopupMenuButton<String>(
              tooltip: 'Elegir categoría',
              onSelected: select,
              itemBuilder: (_) => [
                for (final option in options)
                  PopupMenuItem(value: option, child: Text(option)),
              ],
            ),
          ),
          validator: (value) {
            if (widget.required && (value ?? '').trim().isEmpty) {
              return 'Escribe o elige una categoría.';
            }
            try {
              widget.catalog.resolve(value ?? '');
            } on StateError catch (e) {
              return e.message;
            }
            return null;
          },
          onSaved: (value) => widget.onSaved(
            value == widget.initial && widget.initial.isNotEmpty
                ? widget.initial
                : widget.catalog.resolve(value ?? ''),
          ),
        ),
        if (suggestion != null &&
            categoryKey(controller.text) != categoryKey(suggestion))
          TextButton.icon(
            onPressed: () => select(suggestion),
            icon: const Icon(Icons.lightbulb_outline),
            label: Text('Usar $suggestion'),
          ),
      ],
    );
  }
}
