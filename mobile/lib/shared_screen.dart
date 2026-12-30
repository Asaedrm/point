import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'counter_common.dart';
import 'store.dart';
import 'team.dart';

Future<bool> confirmOperator(
  BuildContext context,
  Store db,
  String action,
) async {
  if (!db.sharedRegister) return true;
  if (db.pos!.counterLocked || !context.mounted) return false;
  return await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => AlertDialog(
          scrollable: true,
          title: Text(action),
          content: _Identity(
            db,
            onVerified: () {
              if (ctx.mounted && ModalRoute.isCurrentOf(ctx) == true) {
                Navigator.pop(ctx, true);
              }
            },
            onCancel: () => Navigator.pop(ctx, false),
          ),
        ),
      ) ==
      true;
}

/// Covers every navigator route, even if a form or print preview was open.
class SharedScreen extends StatefulWidget {
  final Widget child;
  const SharedScreen({super.key, required this.child});
  static SharedScreenState? of(BuildContext ctx) =>
      ctx.findAncestorStateOfType<SharedScreenState>();
  @override
  State<SharedScreen> createState() => SharedScreenState();
}

class SharedScreenState extends State<SharedScreen>
    with WidgetsBindingObserver {
  PosSync? active;
  Future<void> Function()? switchUser;
  Timer? timer;
  bool enabled = false;
  bool get locked => active?.counterLocked == true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  void attach(PosSync pos, Future<void> Function()? leave) {
    if (active == pos) return;
    active?.removeListener(update);
    active = pos;
    switchUser = leave;
    pos.addListener(update);
    enabled = false;
    update();
  }

  void update() {
    final current = active;
    final next = current != null && current.store.sharedRegister;
    if (next != enabled) {
      enabled = next;
      touch();
    }
  }

  void detach(PosSync pos) {
    if (pos != active) return;
    active = null;
    switchUser = null;
    pos.removeListener(update);
    enabled = false;
    timer?.cancel();
    if (pos.counterLocked) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) setState(() {});
      });
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused && enabled) lock();
  }

  void touch() {
    if (!enabled || locked) return;
    timer?.cancel();
    timer = Timer(const Duration(minutes: 5), lock);
  }

  void lock() {
    if (!mounted || locked || !enabled) return;
    timer?.cancel();
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() => active!.counterLocked = true);
  }

  void unlock(PosSync pos) {
    if (!mounted || active != pos || pos.locked) return;
    setState(() => pos.counterLocked = false);
    touch();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    active?.removeListener(update);
    timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final pos = active;
    return Focus(
      canRequestFocus: false,
      onKeyEvent: (_, event) {
        touch();
        return KeyEventResult.ignored;
      },
      child: Listener(
        onPointerDown: (_) => touch(),
        onPointerSignal: (_) => touch(),
        child: Stack(
          fit: StackFit.expand,
          children: [
            ExcludeFocus(
              excluding: locked,
              child: Offstage(offstage: locked, child: widget.child),
            ),
            if (locked && pos != null)
              HeroControllerScope.none(
                child: Navigator(
                  key: ObjectKey(pos),
                  onGenerateRoute: (_) => MaterialPageRoute<void>(
                    builder: (_) => PopScope(
                      canPop: false,
                      child: Scaffold(
                        body: SafeArea(
                          child: Center(
                            child: SingleChildScrollView(
                              padding: const EdgeInsets.all(24),
                              child: ConstrainedBox(
                                constraints: const BoxConstraints(
                                  maxWidth: 420,
                                ),
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    const Icon(Icons.lock_outline, size: 38),
                                    counterGap,
                                    Text(
                                      'Caja bloqueada',
                                      style: Theme.of(context)
                                          .textTheme
                                          .headlineSmall,
                                    ),
                                    counterGap,
                                    _Identity(
                                      pos.store,
                                      unlock: true,
                                      onVerified: () => unlock(pos),
                                      onCancel: switchUser == null
                                          ? null
                                          : () => unawaited(switchUser!()),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _Identity extends StatefulWidget {
  final Store db;
  final bool unlock;
  final VoidCallback onVerified;
  final VoidCallback? onCancel;
  const _Identity(
    this.db, {
    required this.onVerified,
    this.onCancel,
    this.unlock = false,
  });
  @override
  State<_Identity> createState() => _IdentityState();
}

class _IdentityState extends State<_Identity> {
  final password = TextEditingController();
  bool busy = false;
  String? error;
  @override
  void dispose() {
    password.dispose();
    super.dispose();
  }

  Future<void> check() async {
    if (busy || password.text.isEmpty) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final call = widget.db.pos!.revalidate(
        password.text,
        unlock: widget.unlock,
      );
      password.clear();
      await call;
      if (mounted) widget.onVerified();
    } catch (e) {
      if (mounted) {
        setState(
          () => error = e is PosFailure && e.status == 403
              ? 'Verifica tu contraseña.'
              : counterError(e),
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    mainAxisSize: MainAxisSize.min,
    children: [
      Text("${widget.db.actor} · ${widget.db.shop['name']}"),
      counterGap,
      TextField(
        controller: password,
        obscureText: true,
        autocorrect: false,
        enableSuggestions: false,
        autofillHints: const [],
        decoration: InputDecoration(
          labelText: 'Tu contraseña',
          errorText: error,
          errorMaxLines: 4,
        ),
        onSubmitted: (_) => check(),
      ),
      counterGap,
      FilledButton(
        onPressed: busy ? null : check,
        child: Text(widget.unlock ? 'Desbloquear' : 'Confirmar identidad'),
      ),
      if (widget.onCancel != null)
        TextButton(
          onPressed: busy ? null : widget.onCancel,
          child: Text(widget.unlock ? 'Cambiar de operador' : 'Volver'),
        ),
    ],
  );
}
