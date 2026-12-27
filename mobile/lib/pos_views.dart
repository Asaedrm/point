part of 'main.dart';

class PosGate extends StatefulWidget {
  final SharedPreferences prefs;
  final Stream<String>? links;
  final PosApi? api;
  const PosGate(this.prefs, {super.key, this.links, this.api});
  @override
  State<PosGate> createState() => _PosGateState();
}

class _PosGateState extends State<PosGate> with WidgetsBindingObserver {
  late final vault = BiometricVault(widget.prefs);
  bool? available;
  bool protect = false, usePassword = false;
  late final PosApi base;
  bool invalidServer = false;
  _IdentityOptions? options;
  bool loadingOptions = false;
  String? notice;
  Route<void>? lock;

  @override
  void initState() {
    super.initState();
    try {
      base = widget.api ?? PosApi(posUrl);
    } on FormatException {
      invalidServer = true;
      return;
    }
    if (base.isStaging) tenant.text = 'point-staging';
    WidgetsBinding.instance.addObserver(this);
    unawaited(loadOptions());
    vault.available().then((value) {
      if (mounted) setState(() => available = value);
    });
  }

  void removeLock() {
    final route = lock;
    lock = null;
    if (route != null && route.isActive) {
      Navigator.of(context).removeRoute(route);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final api = session;
    if (state != AppLifecycleState.paused ||
        api == null ||
        !vault.enabled ||
        lock != null) {
      return;
    }
    FocusManager.instance.primaryFocus?.unfocus();
    lock = MaterialPageRoute<void>(
      builder: (_) => _LockedSession(
        unlock: () async {
          await api.unlock(vault);
          if (mounted && session == api) removeLock();
        },
        logout: () {
          if (!mounted || session != api) return;
          removeLock();
          Navigator.of(context).popUntil((route) => route.isFirst);
          unawaited(leave(true));
        },
      ),
    );
    unawaited(Navigator.of(context).push(lock!));
  }

  final tenant = TextEditingController(),
      login = TextEditingController(),
      password = TextEditingController();
  final form = GlobalKey<FormState>();
  bool busy = false;
  PosApi? session;
  RecordMap? profile;
  Store? db;
  String? error;
  Timer? expiration;

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    expiration?.cancel();
    for (final field in [tenant, login, password]) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
      notice = null;
    });
    try {
      await action();
    } on PosFailure catch (e) {
      error = e.toString();
      if (e.status == 401) {
        session = null;
        profile = null;
      }
    } on PlatformException catch (e) {
      error = e.code == 'cancelled'
          ? 'Cancelaste el acceso. Inténtalo de nuevo o usa tu contraseña.'
          : 'Biometría no disponible. Usa tu contraseña.';
    } on FormatException {
      error = 'Revisa la URL de Cobrario y los datos recibidos.';
    } catch (_) {
      error = 'No se pudieron cargar los datos de la sucursal.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> enter(String id) async {
    final next = await PosSync.open(
      widget.prefs,
      session!.select(id),
      profile!,
    );
    if (!mounted || session == null) return;
    db = next;
  }

  Future<void> loadOptions() async {
    if (loadingOptions) return;
    setState(() => loadingOptions = true);
    try {
      final reply = await base.request('identity', {'action': 'config'});
      options = _IdentityOptions.from(reply, base.origin);
    } catch (_) {
      // Password and biometric login remain available if discovery fails.
      options = null;
    } finally {
      if (mounted) setState(() => loadingOptions = false);
    }
  }

  Future<void> authenticate() async {
    if (!form.currentState!.validate()) return;
    final payload = <String, dynamic>{
      'tenant': tenant.text.trim(),
      'login': login.text.trim(),
      'password': password.text,
    };
    PosApi? authenticated;
    try {
      authenticated = await base.login(payload);
    } finally {
      if (mounted) {
        // Let the system password manager see the accepted values before clearing.
        TextInput.finishAutofillContext(shouldSave: authenticated != null);
        password.clear();
      }
    }
    await startSession(authenticated);
  }

  Future<void> openAccess(_AccessMode mode) async {
    if (busy) return;
    TextInput.finishAutofillContext(shouldSave: false);
    FocusScope.of(context).unfocus();
    password.clear();
    setState(() => error = notice = null);
    final result = await Navigator.of(context).push<_AccessResult>(
      MaterialPageRoute(
        settings: RouteSettings(name: mode.route),
        builder: (_) => _AccessPage(
          mode: mode,
          api: base,
          options: options!,
          initialTenant: tenant.text.trim(),
          initialLogin: login.text.trim(),
          canProtect: available == true,
          protect: protect,
        ),
      ),
    );
    if (!mounted || result == null) return;
    tenant.text = result.tenant;
    login.text = result.login;
    protect = result.protect;
    final api = result.session;
    if (api != null) {
      await run(() => startSession(api));
    } else {
      await run(() async {
        if (mode == _AccessMode.reset) await vault.clear();
        notice = mode == _AccessMode.reset
            ? 'Contraseña actualizada. Entra con tu nueva contraseña.'
            : 'Correo y celular verificados. Ya puedes entrar.';
      });
    }
  }

  Future<void> startSession(PosApi api) async {
    try {
      await vault.clear();
      if (protect) await api.protect(vault);
      await attach(api);
    } catch (_) {
      if (session == null) {
        await vault.clear();
        unawaited(
          api.request('logout', {}).then<void>((_) {}, onError: (_) {}),
        );
      }
      rethrow;
    }
  }

  Future<void> resume() async {
    try {
      await attach(await base.unlock(vault));
    } on PosFailure catch (e) {
      if (e.status == 401 || e.status == 403) await vault.clear();
      rethrow;
    }
  }

  Future<void> removeBiometrics() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: const Text('¿Quitar el acceso biométrico?'),
        content: const Text(
          'Para volver a abrir la caja en este dispositivo tendrás que iniciar sesión.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancelar'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Quitar acceso'),
          ),
        ],
      ),
    );
    if (mounted && confirmed == true) await run(vault.clear);
  }

  Future<void> attach(PosApi api) async {
    final account = await api.request('me');
    if (!mounted) return;
    if (api.expired) throw const PosFailure(401);
    session = api;
    profile = account;
    if (api.expires != null) {
      expiration?.cancel();
      expiration = Timer(
        DateTime.fromMillisecondsSinceEpoch(api.expires!)
            .difference(DateTime.now()),
        () {
          if (!mounted) return;
          removeLock();
          Navigator.of(context).popUntil((route) => route.isFirst);
          unawaited(leave(true));
        },
      );
    }
    final branches = rows(account['branches']);
    if (branches.length == 1) await enter(branches.single['id']);
  }

  Future<void> leave(bool signOut) async {
    removeLock();
    final current = session;
    final old = db;
    setState(() {
      db = null;
      error = null;
      busy = true;
      if (signOut) {
        expiration?.cancel();
        usePassword = false;
        session = null;
        profile = null;
        protect = false;
        password.clear();
      }
    });
    if (signOut) unawaited(loadOptions());
    try {
      if (signOut) {
        try {
          await vault.clear();
        } on PlatformException {
          error = 'No se pudo borrar la sesión protegida del dispositivo.';
        }
      }
      await old?.pos?.stop();
      if (signOut) await current?.request('logout', {});
    } catch (_) {
      error = 'Sesión local cerrada. No se confirmó el cierre en el servidor.';
    }
    if (mounted) setState(() => busy = false);
  }

  @override
  Widget build(BuildContext context) {
    if (invalidServer) {
      return const _AccessScaffold(
        title: 'Configuración incompleta',
        subtitle: 'Revisa la dirección del servidor de Cobrario.',
        children: [],
      );
    }
    if (db != null) {
      final pos = db!.pos!;
      return ListenableBuilder(
        listenable: pos,
        builder: (_, home) =>
            AbsorbPointer(absorbing: pos.refreshing, child: home),
        child: Home(db!, key: ObjectKey(db), links: widget.links, leave: leave),
      );
    }
    final account = profile;
    if (account != null) {
      return _AccessScaffold(
        title: 'Elige una sucursal',
        subtitle: account['name'],
        children: [
          for (final b in rows(account['branches']))
            ListTile(
              enabled: !busy,
              title: Text(b['name']),
              leading: const Icon(Icons.store_outlined),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => run(() => enter(b['id'])),
            ),
          if (busy) const LinearProgressIndicator(),
          if (error != null) _AccessMessage(error!, warning: true),
          TextButton(
            onPressed: busy ? null : () => leave(true),
            child: const Text('Cerrar sesión'),
          ),
        ],
      );
    }
    final saved = vault.enabledFor(
      base.origin.origin,
      allowLegacy: !base.isStaging,
    );
    final canResume = saved && available != false;
    if (canResume && !usePassword) {
      return _AccessScaffold(
        title: 'Volver a la caja',
        subtitle: 'Confirma tu identidad para continuar tu sesión.',
        children: [
          const SizedBox(height: 12),
          FilledButton.icon(
            onPressed: busy || available == null ? null : () => run(resume),
            icon: const Icon(Icons.fingerprint),
            label: const Text(
              'Entrar con huella o rostro',
              textAlign: TextAlign.center,
            ),
          ),
          if (busy || available == null) const LinearProgressIndicator(),
          if (error != null) _AccessMessage(error!, warning: true),
          const SizedBox(height: 8),
          OutlinedButton(
            style: OutlinedButton.styleFrom(
              minimumSize: const Size(60, 48),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
              ),
            ),
            onPressed: busy
                ? null
                : () => setState(() {
                    usePassword = true;
                    error = null;
                  }),
            child: const Text('Usar contraseña', textAlign: TextAlign.center),
          ),
          const SizedBox(height: 12),
          const Divider(),
          TextButton(
            onPressed: busy ? null : removeBiometrics,
            child: const Text(
              'Quitar acceso biométrico',
              textAlign: TextAlign.center,
            ),
          ),
        ],
      );
    }
    final config = options;
    return _AccessScaffold(
      title: 'Iniciar sesión',
      subtitle: base.isStaging
          ? 'Staging · Usa solo datos de prueba'
          : 'Caja e inventario de tu negocio',
      children: [
        if (canResume && available == true)
          OutlinedButton.icon(
            onPressed: busy
                ? null
                : () {
                    FocusScope.of(context).unfocus();
                    password.clear();
                    setState(() => usePassword = false);
                    run(resume);
                  },
            icon: const Icon(Icons.fingerprint),
            label: const Text(
              'Entrar con huella o rostro',
              textAlign: TextAlign.center,
            ),
          ),
        if (saved && available == false) ...[
          const _AccessMessage('Biometría no disponible. Usa tu contraseña.'),
          TextButton(
            onPressed: busy ? null : removeBiometrics,
            child: const Text('Quitar acceso biométrico'),
          ),
        ],
        if (notice != null) _AccessMessage(notice!),
        AutofillGroup(
          onDisposeAction: AutofillContextAction.cancel,
          child: Form(
            key: form,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _AccessInput(_Input.tenant, tenant, busy),
                _AccessInput(_Input.login, login, busy),
                _AccessInput(
                  _Input.password,
                  password,
                  busy,
                  onDone: () => run(authenticate),
                ),
                if (config?.verification == true)
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton(
                      onPressed: busy
                          ? null
                          : () => openAccess(_AccessMode.reset),
                      child: const Text('Olvidé mi contraseña'),
                    ),
                  ),
                if (available == true)
                  _BiometricOption(
                    protect,
                    busy,
                    (next) => setState(() => protect = next),
                  ),
                if (error != null) _AccessMessage(error!, warning: true),
                const SizedBox(height: 10),
                FilledButton(
                  onPressed: busy ? null : () => run(authenticate),
                  child: const Text('Entrar'),
                ),
                if (busy) const LinearProgressIndicator(),
              ],
            ),
          ),
        ),
        if (config != null) ...[
          for (final provider in config.providers)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: OutlinedButton.icon(
                onPressed: busy ? null : () => openAccess(provider),
                icon: const Icon(Icons.open_in_new, size: 18),
                label: Text('Continuar con ${provider.label}'),
              ),
            ),
          if (config.canRegister || !base.isStaging) ...[
            const SizedBox(height: 8),
            const Divider(),
          ],
          if (config.canRegister)
            TextButton(
              onPressed: busy ? null : () => openAccess(_AccessMode.signup),
              child: const Text('Registrar un negocio'),
            ),
          if (config.verification)
            TextButton(
              onPressed: busy ? null : () => openAccess(_AccessMode.link),
              child: const Text('Verificar correo y celular'),
            ),
          if (!config.canRegister && !base.isStaging)
            const _AccessMessage(
              'El registro y la recuperación no están disponibles en este servidor.',
              warning: true,
            ),
        ] else if (!loadingOptions)
          TextButton.icon(
            icon: const Icon(Icons.refresh),
            onPressed: busy ? null : loadOptions,
            label: const Text('Reintentar cargar opciones de acceso'),
          ),
      ],
    );
  }
}

class _SyncBar extends StatelessWidget {
  final PosSync pos;
  final Future<void> Function() onRefresh;
  final Future<void> Function(bool)? leave;
  const _SyncBar(this.pos, {required this.onRefresh, required this.leave});
  Future<void> details(
    BuildContext context,
    String status,
    String detail,
  ) async {
    final canDiscard =
        pos.rejected &&
        pos.store.cart.isEmpty &&
        pos.store.pendingRedemption == null;
    final count = pos.queue.length;
    final review = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(status),
        scrollable: true,
        content: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(detail),
            if (count > 0) ...[
              const SizedBox(height: 12),
              const Text(
                'Los cambios quedan en este dispositivo hasta confirmarse con la misma cuenta y sucursal.',
              ),
              for (final e in pos.queue.take(12))
                Text(
                  "${e['path']} · ${e['body']['action'] ?? e['body']['name'] ?? e['body']['ref'] ?? ''}",
                ),
              if (count > 12) Text('Y ${count - 12} operaciones más'),
            ],
          ],
        ),
        actions: [
          if (canDiscard)
            TextButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Resolver conflicto'),
            ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Entendido'),
          ),
        ],
      ),
    );
    if (review != true || !context.mounted || !pos.rejected) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('¿Descartar los cambios pendientes?'),
        content: Text(
          'Se eliminarán las $count operaciones pendientes y se recuperarán los datos del servidor. Antes de continuar, comprueba si hubo cobros o movimientos físicos que debas registrar de nuevo.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Descartar pendientes'),
          ),
        ],
      ),
    );
    if (confirmed == true && context.mounted && pos.queue.length == count) {
      await pos.discardRejected();
      if (pos.error == null) await onRefresh();
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: pos,
    builder: (_, _) {
      final active = pos.syncing || pos.refreshing;
      final count = pos.pending;
      final status = count > 0
          ? '$count pendiente${count == 1 ? '' : 's'}'
          : active
          ? 'Actualizando…'
          : pos.error != null
          ? 'Sin sincronizar'
          : 'Sincronizado';
      final detail =
          pos.error ??
          ((pos.store.state['truncated'] as List).isNotEmpty
              ? 'Historial reciente · totales parciales'
              : pos.store.actor);
      return Row(
        children: [
          const SizedBox(width: 14),
          Icon(
            active
                ? Icons.sync
                : pos.error == null
                ? Icons.cloud_done_outlined
                : Icons.cloud_off_outlined,
            color: pos.error == null ? context.accent : context.warning,
            size: 20,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: InkWell(
              onTap: () => details(context, status, detail),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    status,
                    style: bold(
                      13,
                      pos.error == null ? context.ink : context.warning,
                    ),
                  ),
                  Text(
                    detail,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12, color: context.muted),
                  ),
                ],
              ),
            ),
          ),
          IconButton(
            tooltip: 'Actualizar y reintentar',
            onPressed: active ? null : onRefresh,
            icon: const Icon(Icons.refresh),
          ),
          if (leave != null)
            IconButton(
              tooltip: 'Cerrar sesión',
              onPressed: () => leave!(true),
              icon: const Icon(Icons.logout),
            ),
        ],
      );
    },
  );
}

class _PosLocation extends StatefulWidget {
  final Store db;
  final VoidCallback update;
  final Future<void> Function(bool)? leave;
  const _PosLocation(this.db, this.update, this.leave);
  @override
  State<_PosLocation> createState() => _PosLocationState();
}

class _PosLocationState extends State<_PosLocation> {
  final amount = TextEditingController(text: '0.00');
  Future<void> password() async {
    String current = '', replacement = '';
    final key = GlobalKey<FormState>();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Cambiar contraseña'),
        scrollable: true,
        content: Form(
          key: key,
          child: Column(
            children: [
              TextFormField(
                obscureText: true,
                autocorrect: false,
                enableSuggestions: false,
                decoration: const InputDecoration(
                  labelText: 'Contraseña actual',
                ),
                onChanged: (v) => current = v,
                validator: (_) => current.isEmpty ? 'Campo obligatorio' : null,
              ),
              TextFormField(
                obscureText: true,
                autocorrect: false,
                enableSuggestions: false,
                decoration: const InputDecoration(
                  labelText: 'Contraseña nueva',
                ),
                onChanged: (v) => replacement = v,
                validator: (_) => replacement.trim().runes.length < 15
                    ? 'Mínimo 15 caracteres'
                    : replacement == current
                    ? 'Elige una contraseña distinta'
                    : null,
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () {
              if (key.currentState!.validate()) Navigator.pop(ctx, true);
            },
            child: const Text('Cambiar y cerrar sesiones'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await widget.db.pos!.api.request('password', {
        'oldPassword': current,
        'password': replacement,
      });
      if (!mounted) return;
      Navigator.pop(context);
      await widget.leave?.call(true);
    } on PosFailure catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> createTill() async {
    String name = '';
    final accepted = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Nueva caja'),
        content: TextField(
          autofocus: true,
          maxLength: 100,
          onChanged: (v) => name = v,
          decoration: const InputDecoration(labelText: 'Nombre de la caja'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Crear'),
          ),
        ],
      ),
    );
    if (!mounted || accepted != true) return;
    try {
      widget.db.createTill(name);
      widget.update();
      Navigator.pop(context);
    } on StateError catch (e) {
      setState(() => warning = e.message);
    }
  }

  String? warning;
  @override
  void dispose() {
    amount.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final db = widget.db;
    final enabled = db.cart.isEmpty && db.wallet == null;
    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
        20,
        16,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 32,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(db.shop['name'], style: bold(22)),
          Text('${db.actor} · ${db.role}', style: bold(14, context.muted)),
          if (!enabled)
            const Text(
              'Pausa o termina la venta y desvincula la Wallet para cambiar de caja.',
            ),
          for (final (i, open) in (db.shop['open'] as List).indexed)
            ListTile(
              selected: i == db.box,
              enabled: enabled,
              title: Text('${db.tillAt(i)} · ${open ? 'Abierta' : 'Cerrada'}'),
              leading: const Icon(Icons.point_of_sale),
              onTap: () {
                db.state['box'] = i;
                widget.update();
                Navigator.pop(context);
              },
            ),
          if (db.canManage && enabled) ...[
            TextButton.icon(
              onPressed: createTill,
              icon: const Icon(Icons.add),
              label: const Text('Nueva caja'),
            ),
            TextField(
              controller: amount,
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              decoration: InputDecoration(
                labelText: db.open ? 'Efectivo contado' : 'Fondo de apertura',
                prefixText: r'$ ',
              ),
            ),
            if (warning != null)
              Text(warning!, style: bold(13, context.warning)),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: () {
                if (!RegExp(r'^\d{1,9}([.,]\d{1,2})?$')
                    .hasMatch(amount.text.trim())) {
                  setState(() => warning = 'Revisa el importe');
                  return;
                }
                db.toggleTill(asCents(amount.text.trim()));
                widget.update();
                Navigator.pop(context);
              },
              child: Text('${db.open ? 'Cerrar' : 'Abrir'} ${db.till}'),
            ),
          ],
          TextButton(
            onPressed: enabled ? password : null,
            child: const Text('Cambiar contraseña'),
          ),
          if (rows(db.pos!.profile['branches']).length > 1 &&
              widget.leave != null)
            TextButton(
              onPressed: enabled
                  ? () {
                      Navigator.pop(context);
                      widget.leave!(false);
                    }
                  : null,
              child: const Text('Cambiar de sucursal'),
            ),
        ],
      ),
    );
  }
}

class _LockedSession extends StatefulWidget {
  final Future<void> Function() unlock;
  final VoidCallback logout;
  const _LockedSession({required this.unlock, required this.logout});
  @override
  State<_LockedSession> createState() => _LockedSessionState();
}

class _LockedSessionState extends State<_LockedSession> {
  bool busy = false;
  String? error;
  Future<void> authenticate() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.unlock();
    } catch (_) {
      error = 'No se pudo desbloquear. Inténtalo de nuevo o cierra la sesión para usar tu contraseña.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: false,
    child: _AccessScaffold(
      title: 'Cobrario bloqueado',
      subtitle: 'Confirma tu identidad para volver a la caja.',
      children: [
        const SizedBox(height: 12),
        FilledButton.icon(
          onPressed: busy ? null : authenticate,
          icon: const Icon(Icons.fingerprint),
          label: const Text(
            'Desbloquear con huella o rostro',
            textAlign: TextAlign.center,
          ),
        ),
        if (busy) const LinearProgressIndicator(),
        if (error != null) _AccessMessage(error!, warning: true),
        const SizedBox(height: 8),
        TextButton(
          onPressed: busy ? null : widget.logout,
          child: const Text('Cerrar sesión'),
        ),
      ],
    ),
  );
}
