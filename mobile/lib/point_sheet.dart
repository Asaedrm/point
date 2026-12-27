import 'package:material_ui/material_ui.dart';

import 'theme.dart';

/// One route for forms, receipts and lists. Resize the viewport above the
/// keyboard so a fixed action never covers the last input.
Future<T?> showPointSheet<T>(
  BuildContext context, {
  required WidgetBuilder builder,
}) => showModalBottomSheet<T>(
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  showDragHandle: false,
  constraints: const BoxConstraints(maxWidth: 600),
  backgroundColor: context.surface,
  shape: const RoundedRectangleBorder(
    borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
  ),
  clipBehavior: Clip.antiAlias,
  builder: (ctx) => Padding(
    padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(ctx).bottom),
    child: SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(ctx).height * .92,
        ),
        child: OutlinedButtonTheme(
          data: OutlinedButtonThemeData(
            style: OutlinedButton.styleFrom(
              minimumSize: const Size(60, 48),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
              ),
            ),
          ),
          child: Builder(builder: builder),
        ),
      ),
    ),
  ),
);

Future<T?> showSheetForm<T>(
  BuildContext context, {
  required String title,
  required List<Widget> Function(BuildContext, StateSetter) builder,
}) => showPointSheet<T>(
  context,
  builder: (ctx) => StatefulBuilder(
    builder: (ctx, refresh) =>
        PointSheet(title: title, children: builder(ctx, refresh)),
  ),
);

class PointSheet extends StatelessWidget {
  final String title, closeTooltip;
  final bool canClose;
  final List<Widget>? children;
  final Widget? body, footer;

  const PointSheet({
    super.key,
    required this.title,
    required List<Widget> this.children,
    this.footer,
    this.closeTooltip = 'Cerrar',
    this.canClose = true,
  }) : body = null;

  /// For independently scrolling lists. [body] receives bounded height.
  const PointSheet.custom({
    super.key,
    required this.title,
    required Widget this.body,
    this.footer,
    this.closeTooltip = 'Cerrar',
    this.canClose = true,
  }) : children = null;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, bounds) {
      final compact = bounds.maxHeight < 320;
      // A keyboard can leave less than one input row in landscape. Keep
      // the same scrollable and move only its action to the end in that case.
      final inlineAction =
          children != null && footer != null && bounds.maxHeight < 220;
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (!compact)
            Center(
              child: Container(
                width: 36,
                height: 4,
                margin: const EdgeInsets.only(top: 10, bottom: 4),
                decoration: BoxDecoration(
                  color: context.muted.withValues(alpha: .32),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
          Padding(
            padding: EdgeInsets.fromLTRB(
              20,
              compact ? 4 : 0,
              10,
              compact ? 0 : 6,
            ),
            child: Row(
              children: [
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(
                      title,
                      style: bold(compact ? 18 : 22, context.ink),
                      maxLines: compact ? 1 : 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
                IconButton(
                  tooltip: closeTooltip,
                  onPressed: canClose
                      ? () => Navigator.maybePop(context)
                      : null,
                  icon: Icon(
                    Icons.close_rounded,
                    size: 21,
                    color: context.muted,
                  ),
                  style: IconButton.styleFrom(
                    backgroundColor: Theme.of(context).scaffoldBackgroundColor,
                    minimumSize: const Size.square(36),
                    tapTargetSize: MaterialTapTargetSize.padded,
                  ),
                ),
              ],
            ),
          ),
          Divider(height: 1, color: context.scheme.outlineVariant),
          Flexible(
            key: const ValueKey('sheet-body'),
            child:
                body ??
                SingleChildScrollView(
                  padding: EdgeInsets.fromLTRB(
                    20,
                    16,
                    20,
                    footer == null ? 20 : 12,
                  ),
                  child: Material(
                    type: MaterialType.transparency,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        ...children!,
                        if (inlineAction) ...[
                          const SizedBox(height: 12),
                          footer!,
                        ],
                      ],
                    ),
                  ),
                ),
          ),
          if (footer != null && !inlineAction) ...[
            Divider(height: 1, color: context.scheme.outlineVariant),
            Padding(
              padding: EdgeInsets.symmetric(
                horizontal: 20,
                vertical: compact ? 6 : 12,
              ),
              child: footer,
            ),
          ],
        ],
      );
    },
  );
}
