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
      if (mounted) {
        setState(() {
          available = value;
          if (!busy) protect = value;
        });
      }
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
    if (state == AppLifecycleState.resumed && api?.expired == true) {
      expire();
      return;
    }
    if (state != AppLifecycleState.paused ||
        db?.sharedRegister == true ||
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
      otp = TextEditingController(),
      password = TextEditingController();
  final form = GlobalKey<FormState>();
  bool busy = false, twoFactor = false;
  PosApi? session;
  RecordMap? profile;
  Store? db;
  String? error;
  Timer? expiration;

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    expiration?.cancel();
    for (final field in [tenant, login, password, otp]) {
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
      final current = session;
      if (mounted && e.status == 401 && current != null) {
        await leave(true, timeout: current.expired);
      }
      error = e.toString();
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
    final current = session!;
    final next = await PosSync.open(widget.prefs, current.select(id), profile!);
    if (!mounted || session != current) return;
    db = next;
    await vault.rememberBranch(id);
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
      if (twoFactor) 'otp': otp.text,
    };
    PosApi? authenticated;
    try {
      authenticated = await base.login(payload, remember: protect);
    } on PosFailure catch (e) {
      if (e.status != 428) rethrow;
      twoFactor = true;
      return;
    } finally {
      if (mounted) otp.clear();
      if (mounted && (!twoFactor || authenticated != null)) {
        twoFactor = false;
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
    otp.clear();
    twoFactor = false;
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
        if (mode == _AccessMode.reset) {
          notice = options?.recoveryKey == true
              ? 'Contraseña actualizada. Entra y genera una nueva clave de recuperación en Más → Mi cuenta.'
              : 'Contraseña actualizada. Entra con tu nueva contraseña.';
          try {
            await vault.clear();
          } catch (_) {
            // The password change and remote session revocation already succeeded.
            error =
                'No se pudo borrar la sesión protegida de este dispositivo.';
          }
        } else {
          notice = options?.emailOnly == true
              ? 'Correo verificado. Ya puedes entrar.'
              : 'Correo y celular verificados. Ya puedes entrar.';
        }
      });
    }
  }

  Future<void> startSession(PosApi api) async {
    try {
      await vault.clear();
      if (protect) {
        try {
          await api.protect(vault);
        } on PlatformException {
          // The next password attempt must work even if the sensor failed.
          protect = false;
          rethrow;
        }
      }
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
    PosApi? current;
    try {
      current = await base.unlock(vault);
      await attach(current, branch: vault.lastBranch);
    } on PosFailure catch (e) {
      if (current != null && current.expired && current.canRenew) {
        expire();
        return;
      }
      if (e.status == 401 || e.status == 403) {
        expiration?.cancel();
        session = null;
        profile = null;
        await vault.clear();
      }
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
    if (mounted && confirmed == true) {
      protect = false;
      await run(vault.clear);
    }
  }

  void expire() {
    if (!mounted || session == null) return;
    removeLock();
    Navigator.of(context).popUntil((route) => route.isFirst);
    unawaited(leave(true, timeout: true));
  }

  Future<void> attach(PosApi api, {String? branch}) async {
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
        expire,
      );
    }
    final branches = rows(account['branches']);
    if (branches.length == 1) {
      await enter(branches.single['id']);
    } else if (branch != null && branches.any((b) => b['id'] == branch)) {
      await enter(branch);
    }
  }

  Future<void> refreshBranches() async {
    final current = session!;
    final scope = profile!['scope'];
    final fresh = await current.request('me');
    if (!mounted || current != session) return;
    if (current.expired ||
        scope == null ||
        fresh['scope']?['tenant'] != scope['tenant'] ||
        fresh['scope']?['user'] != scope['user'] ||
        fresh['scope']?['role'] != scope['role']) {
      throw const PosFailure(401);
    }
    profile = fresh;
  }

  Future<void> leave(
    bool signOut, {
    bool timeout = false,
    bool revoked = false,
  }) async {
    if (!signOut) {
      final old = db;
      if (busy || old == null || !old.isOwner) return;
      final pos = old.pos!;
      setState(() => busy = true);
      try {
        // Fetch before leaving so an offline device can keep its current till.
        await refreshBranches();
        if (!mounted || old != db || pos.locked) return;
        if (pos.pending != 0 ||
            old.cart.isNotEmpty ||
            old.wallet != null ||
            LanRegister.unresolved(pos)) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'Termina o pausa la venta y sincroniza los cobros antes de cambiar de sucursal.',
              ),
            ),
          );
          return;
        }
        setState(() {
          db = null;
          error = null;
        });
        await pos.stop();
      } on PosFailure catch (e) {
        if (!mounted || old != db) return;
        if (e.status == 401 || e.status == 403) {
          await leave(true, timeout: pos.api.expired);
          return;
        }
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Conéctate a internet para actualizar las sucursales.',
            ),
          ),
        );
      } finally {
        if (mounted) setState(() => busy = false);
      }
      return;
    }
    removeLock();
    final current = session;
    final retainAccess =
        !revoked && timeout && current?.canRenew == true && vault.enabled;
    final old = db;
    setState(() {
      db = null;
      error = null;
      busy = true;
      expiration?.cancel();
      usePassword = false;
      session = null;
      profile = null;
      protect = available == true;
      password.clear();
      if (old?.sharedRegister == true) {
        login.clear();
        otp.clear();
        twoFactor = false;
      }
    });
    unawaited(loadOptions());
    try {
      try {
        if (!retainAccess) await vault.clear();
      } on PlatformException {
        error = 'No se pudo borrar la sesión protegida del dispositivo.';
      }
      await old?.pos?.stop();
      if (!timeout && !revoked) await current?.request('logout', {});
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
            AbsorbPointer(absorbing: busy || pos.refreshing, child: home),
        child: Home(
          db!,
          key: ObjectKey(db),
          links: widget.links,
          leave: leave,
          onRevoked: () => leave(true, revoked: true),
          onExpired: expire,
        ),
      );
    }
    final account = profile;
    if (account != null) {
      return _AccessScaffold(
        title: 'Elige una sucursal',
        subtitle: [
          account['name'],
          if (account['scope']?['tenant'] != null) account['scope']['tenant'],
        ].join(' · '),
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
          TextButton.icon(
            onPressed: busy ? null : () => run(refreshBranches),
            icon: const Icon(Icons.refresh),
            label: const Text('Actualizar sucursales'),
          ),
          TextButton(
            onPressed: busy ? null : () => leave(true),
            child: const Text('Cerrar sesión'),
          ),
        ],
      );
    }
    final saved = vault.enabledFor(
      base.storageOrigin,
      allowLegacy: !base.isStaging && !base.isProduction,
    );
    final canResume = saved && available != false;
    if (canResume && !usePassword) {
      return _QuickAccess(
        busy: busy || available == null,
        error: error,
        enter: () => run(resume),
        alternative: () => setState(() {
          usePassword = true;
          error = null;
        }),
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
        if (saved && available == false)
          const _AccessMessage('Biometría no disponible. Usa tu contraseña.'),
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
                  onDone: twoFactor ? null : () => run(authenticate),
                ),
                if (twoFactor) ...[
                  _AccessInput(
                    _Input.otp,
                    otp,
                    busy,
                    onDone: () => run(authenticate),
                  ),
                  TextButton(
                    onPressed: busy
                        ? null
                        : () => setState(() {
                            password.clear();
                            otp.clear();
                            twoFactor = false;
                            error = null;
                          }),
                    child: const Text('Volver al acceso'),
                  ),
                ],
                if (config?.canReset == true)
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
        if (saved)
          TextButton(
            onPressed: busy ? null : removeBiometrics,
            child: const Text('Quitar acceso biométrico'),
          )
        else
          TextButton.icon(
            onPressed: busy
                ? null
                : () {
                    FocusScope.of(context).unfocus();
                    Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => const DesktopReader(),
                      ),
                    );
                  },
            icon: const Icon(Icons.computer_outlined),
            label: const Text('Vincular con PC'),
          ),
        if (!twoFactor)
          OutlinedButton.icon(
            onPressed: busy
                ? null
                : () {
                    FocusScope.of(context).unfocus();
                    Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => const EssentialPage(),
                      ),
                    );
                  },
            icon: const Icon(Icons.phone_android),
            label: const Text('Abrir Esencial local sin cuenta'),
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
              child: Text(
                config.emailOnly
                    ? 'Verificar correo'
                    : 'Verificar correo y celular',
              ),
            ),
          if (!config.canRegister && !base.isStaging)
            _AccessMessage(
              config.canReset
                  ? 'El registro no está disponible en este servidor.'
                  : 'El registro y la recuperación no están disponibles en este servidor.',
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
  final Till till;
  final bool sending;
  const _SyncBar(
    this.pos, {
    required this.till,
    required this.sending,
    required this.onRefresh,
    required this.leave,
  });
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
            if (pos.store.hasCounter && !till.local) ...[
              const SizedBox(height: 12),
              Text(
                pos.store.continuity
                    ? 'Sin internet puedes cobrar en efectivo y usar el cupo de fiado reservado en este equipo. Los pagos externos, el fiado normal, las importaciones, los movimientos y el corte requieren conexión.'
                    : 'Sin red puedes seguir cobrando en efectivo con la sesión abierta y el catálogo guardado. Fiado, importaciones, movimientos y corte requieren conexión.',
              ),
              for (final p in pos.provisionalSales)
                Text(
                  "Folio provisional ${provisionalFolio(p['body']['credit'])} · ${money(provisionalAmount(p['body']))}",
                ),
              if (pos.store.sharedRegister)
                const Text(
                  'Los descuentos y el desbloqueo también requieren internet en un equipo compartido.',
                ),
            ],
            if (till.local)
              const Text(
                'Si ya cerraste el turno en la PC, actualiza con internet para volver a vender desde el celular.',
              ),
            if (pos.terminalDraft case final draft?) ...[
              const SizedBox(height: 12),
              Text("Terminal · ${money(draft['amount'])}"),
              if (draft['order'] != null) Text("Orden ${draft['order']}"),
              const Text(
                'En Vender abre Cobrar para revisar el intento original. Evita cobrar de nuevo o entregar la mercancía sin confirmación.',
              ),
            ],
            if (pos.staleReview case final review?) ...[
              const SizedBox(height: 12),
              Text(
                "Conciliación sin registrar · ${review['date']} · ${review['box'] ?? 'Todas las cajas'}",
              ),
              Text(paymentSummary(Map<String, int>.from(review['actual']))),
            ],
            if (count > 0) ...[
              const SizedBox(height: 12),
              const Text(
                'Los cambios quedan en este dispositivo hasta confirmarse con la misma cuenta y sucursal.',
              ),
              for (final e in pos.queue.take(12)) ...[
                const SizedBox(height: 8),
                Text(
                  "${e['review'] == null ? '' : 'En revisión · '}${e['path']} · ${e['body']['action'] ?? e['body']['name'] ?? e['body']['box'] ?? ''}",
                ),
                if (e['body']['ref'] case final String ref) SelectableText(ref),
                if (e['body']['payments'] case final Map amounts)
                  Text(paymentSummary(Map<String, int>.from(amounts))),
                if (e['body']['amount'] case final int amount)
                  Text(money(amount)),
                if (e['body']['shiftId'] case final String shift)
                  SelectableText('Turno $shift'),
              ],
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
      final offline = pos.failure == 503 && !active;
      final connected = till.pc != null;
      final terminal = pos.terminalDraft != null;
      final warning =
          pos.storageFailed ||
          terminal ||
          pos.error != null ||
          pos.reviewMessage != null;
      final status = sending
          ? 'Confirmando cobro…'
          : pos.storageFailed
          ? 'Cambios sin guardar'
          : terminal
          ? 'Cobro sin confirmar'
          : connected
          ? 'PC vinculada'
          : till.waiting && !active && count == 0
          ? 'Turno en la computadora'
          : offline
          ? count == 0
                ? 'Sin conexión'
                : 'Sin conexión · $count pendiente${count == 1 ? '' : 's'}'
          : pos.staleReview != null
          ? 'Revisar conciliación'
          : pos.held.isNotEmpty
          ? '${pos.held.length} en revisión'
          : count > 0
          ? '$count pendiente${count == 1 ? '' : 's'}'
          : active
          ? 'Actualizando…'
          : pos.recoveredCart
          ? 'Ticket recuperado'
          : pos.error != null
          ? 'Sin sincronizar'
          : 'Sincronizado';
      final detail = pos.storageFailed
          ? 'No cierres la app. Libera espacio y pulsa Actualizar y reintentar.'
          : terminal
          ? pos.store.can('sell')
                ? 'Abre Cobrar y consulta la orden antes de continuar.'
                : 'Pide al propietario que revise el cobro pendiente.'
          : connected
          ? 'Cobros en efectivo'
          : till.waiting && !active && count == 0
          ? 'Vincula la PC para vender.'
          : offline
          ? pos.store.can('sell')
                ? 'Puedes vender en esta sesión. Reintentaremos al recuperar la red.'
                : 'Actualizaremos los datos cuando vuelva la conexión.'
          : pos.recoveredCart && pos.error == null
          ? 'Revisa precios y stock de la copia local. Vuelve a vincular la Wallet si corresponde.'
          : pos.error ??
                pos.reviewMessage ??
                ((pos.store.state['truncated'] as List).isNotEmpty
                    ? 'Historial reciente · totales parciales'
                    : pos.store.actor);
      return Row(
        children: [
          const SizedBox(width: 14),
          Icon(
            connected
                ? Icons.devices_outlined
                : active
                ? Icons.sync
                : !warning
                ? Icons.cloud_done_outlined
                : Icons.cloud_off_outlined,
            color: warning ? context.warning : context.accent,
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
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: bold(13, warning ? context.warning : context.ink),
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

class _TillOption extends StatelessWidget {
  final String name;
  final bool open, selected, enabled;
  final VoidCallback onTap;

  const _TillOption({
    required this.name,
    required this.open,
    required this.selected,
    required this.enabled,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) => ListTile(
    onTap: onTap,
    enabled: enabled,
    selected: selected,
    selectedTileColor: context.pale,
    selectedColor: context.accent,
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    contentPadding: const EdgeInsets.symmetric(horizontal: 12),
    leading: Icon(
      selected ? Icons.check_circle : Icons.radio_button_unchecked,
      size: 22,
    ),
    title: Wrap(
      spacing: 10,
      alignment: WrapAlignment.spaceBetween,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Text(name, style: selected ? bold(16) : const TextStyle(fontSize: 16)),
        Text(
          open ? 'Abierta' : 'Cerrada',
          style: bold(14, open && enabled ? context.success : context.muted),
        ),
      ],
    ),
  );
}

class _PosLocation extends StatefulWidget {
  final Till till;
  Store get db => till.db;
  final VoidCallback update;
  final Future<void> Function(bool)? leave;
  const _PosLocation(this.till, this.update, this.leave);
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
              if (widget.db.pos!.profile['recoveryKey'] is bool) ...[
                const SizedBox(height: 12),
                const Text(
                  'Este cambio invalida tu clave de recuperación. Genera una nueva en Más → Mi cuenta.',
                ),
              ],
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
    final till = widget.till;
    final enabled =
        till.cart.isEmpty &&
        db.wallet == null &&
        (db.pos == null || !LanRegister.unresolved(db.pos!));
    return PointSheet(
      title: 'Sucursal y caja',
      children: [
        Text(db.shop['name'], style: bold(18)),
        Text('${db.actor} · ${db.role}', style: context.note),
        if (db.isOwner && widget.leave != null) ...[
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: enabled
                ? () {
                    Navigator.pop(context);
                    widget.leave!(false);
                  }
                : null,
            icon: const Icon(Icons.store_outlined),
            label: const Text('Cambiar de sucursal'),
          ),
        ],
        const Divider(height: 28),
        if (till.local)
          Text(
            !enabled
                ? 'Termina la venta o confirma el cobro antes de cambiar de sucursal.'
                : 'Para usar la caja de forma independiente, cierra el turno en la PC y actualiza con internet.',
            style: enabled ? context.note : context.alertText,
          )
        else if (!enabled) ...[
          Text(
            'Pausa o termina la venta y desvincula la Wallet para cambiar de caja.',
            style: context.alertText,
          ),
          const SizedBox(height: 12),
        ],
        if (!till.local)
          for (final (i, open) in (db.shop['open'] as List).indexed)
            _TillOption(
              name: db.tillAt(i),
              open: open,
              selected: i == db.box,
              enabled: enabled,
              onTap: () {
                db.state['box'] = i;
                widget.update();
                Navigator.pop(context);
              },
            ),
        if (!till.local && db.can('tills') && enabled) ...[
          TextButton.icon(
            onPressed: createTill,
            icon: const Icon(Icons.add),
            label: const Text('Nueva caja'),
          ),
          const SizedBox(height: 12),
          if (db.hasCounter && db.open)
            FilledButton(
              onPressed: () async {
                await Navigator.push<void>(
                  context,
                  MaterialPageRoute(builder: (_) => CashDesk(db)),
                );
                if (context.mounted) {
                  widget.update();
                  Navigator.pop(context);
                }
              },
              child: Text('Contar y cerrar ${db.till}'),
            )
          else ...[
            TextField(
              controller: amount,
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              decoration: InputDecoration(
                labelText: db.open ? 'Efectivo contado' : 'Fondo de apertura',
                prefixText: r'$ ',
                errorText: warning,
                errorMaxLines: 3,
              ),
            ),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: () {
                if (!RegExp(r'^\d{1,9}([.,]\d{1,2})?$')
                    .hasMatch(amount.text.trim())) {
                  setState(() => warning = 'Revisa el importe');
                  return;
                }
                try {
                  db.toggleTill(asCents(amount.text.trim()));
                } on StateError catch (e) {
                  setState(() => warning = e.message);
                  return;
                }
                widget.update();
                Navigator.pop(context);
              },
              child: Text('${db.open ? 'Cerrar' : 'Abrir'} ${db.till}'),
            ),
          ],
        ],
        const SizedBox(height: 8),
        TextButton.icon(
          onPressed: enabled ? password : null,
          icon: const Icon(Icons.key_outlined),
          label: const Text('Cambiar contraseña'),
        ),
      ],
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
    child: _QuickAccess(
      busy: busy,
      error: error,
      enter: authenticate,
      alternative: widget.logout,
      locked: true,
    ),
  );
}
