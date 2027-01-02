import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';
import 'style.dart';
import 'support.dart';

enum Group {
  support('Soporte', Icons.headset_mic_outlined, Color(0xff7a48bc)),
  inventory('Inventario', Icons.inventory_2_outlined, Color(0xff097768)),
  plans('Suscripciones', Icons.credit_card_rounded, blue),
  signups('Cuentas', Icons.person_add_alt_rounded, Color(0xffa15a09)),
  installs('Instalación', Icons.install_mobile_rounded, Color(0xff366988));

  const Group(this.title, this.icon, this.color);
  final String title;
  final IconData icon;
  final Color color;
}

(Group, String) describe(String kind) => switch (kind) {
  'blocked' => (Group.support, 'Bloqueos reportados'),
  'support' => (Group.support, 'Casos nuevos'),
  'inventory' => (Group.inventory, 'Aportes al catálogo global'),
  'Plus' || 'Pro' => (Group.plans, 'Periodos confirmados · $kind'),
  'trialPlus' ||
  'trialPro' => (Group.plans, 'Activaciones de prueba · ${kind.substring(5)}'),
  'refund' => (Group.plans, 'Reembolsos registrados'),
  'wallet' => (Group.signups, 'Altas en Wallet'),
  'business' => (Group.signups, 'Negocios nuevos'),
  'install' => (Group.installs, 'Clics en «Instalar»'),
  _ => (Group.support, 'Actividad'),
};

String date(int ms) => DateFormat(
  'd MMM',
  'es_MX',
).format(DateTime.fromMillisecondsSinceEpoch(ms, isUtc: true));
String time(int ms) =>
    DateFormat('HH:mm')
        .format(DateTime.fromMillisecondsSinceEpoch(ms, isUtc: true));

class Inbox extends StatefulWidget {
  const Inbox({
    super.key,
    required this.api,
    required this.pushFactory,
    required this.leave,
  });
  final AdminApi api;
  final Push Function() pushFactory;
  final void Function(bool) leave;
  @override
  State<Inbox> createState() => _InboxState();
}

class _InboxState extends State<Inbox> with WidgetsBindingObserver {
  late final Push push = widget.pushFactory();
  Timer? timer;
  int tab = 0, revision = 0, supportRevision = 0;
  Data? feed;
  String? error, deviceNote;
  Group? filter;
  bool unreadOnly = false,
      changing = false,
      connected = false,
      connecting = false;
  Data? get config => feed?['clients']?[push.platform];
  bool active = true;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    refresh();
    timer = Timer.periodic(const Duration(seconds: 60), (_) {
      if (active) refresh();
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    active = state == AppLifecycleState.resumed;
    if (active) refresh();
  }

  @override
  void dispose() {
    timer?.cancel();
    push.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  Future<Data> call(String path, [Object? body]) async {
    try {
      return await widget.api.call(path, body);
    } on Failure catch (e) {
      if (mounted && (e.code == 401 || e.code == 403)) widget.leave(true);
      rethrow;
    }
  }

  void receive(bool opened) {
    if (!mounted) return;
    refresh();
    if (opened) {
      showSupport();
      return;
    }
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: const Text('Nuevo bloqueo de soporte'),
        action: SnackBarAction(label: 'Ver', onPressed: showSupport),
      ),
    );
  }

  void showSupport() {
    if (!mounted) return;
    Navigator.of(context).popUntil((route) => route.isFirst);
    setState(() {
      tab = 1;
      supportRevision++;
    });
  }

  Future<void> connect() async {
    if (config == null || connected || connecting) return;
    connecting = true;
    try {
      await push.connect(config!, receive);
      connected = true;
    } catch (_) {
      if (mounted) {
        setState(
          () => deviceNote = 'No se pudo iniciar Firebase. Revisa la configuración de esta app.',
        );
      }
    } finally {
      connecting = false;
      if (mounted) {
        setState(() {});
      } else {
        push.dispose();
      }
    }
  }

  Future<void> refresh() async {
    final request = ++revision;
    try {
      final data = await call('platform/alerts');
      if (!mounted || request != revision) return;
      setState(() {
        feed = data;
        error = null;
      });
      if (data['destination'] != null) unawaited(connect());
    } catch (e) {
      if (mounted && request == revision) setState(() => error = problem(e));
    }
  }

  Future<void> mark(List<Data> rows) async {
    try {
      await call('platform/alerts-read', [
        for (final row in rows)
          {'kind': row['kind'], 'total': row['total'], 'day': row['day']},
      ]);
      if (mounted) await refresh();
    } catch (e) {
      if (mounted) setState(() => error = problem(e));
    }
  }

  Future<void> change(bool enable) async {
    setState(() {
      changing = true;
      deviceNote = null;
    });
    try {
      if (enable) {
        await connect();
        if (!mounted || !connected) return;
        final fid = await push.register();
        if (!mounted) return;
        if (fid == null) {
          deviceNote = 'Permite los avisos en los ajustes del teléfono y vuelve a intentar.';
          return;
        }
        await call('platform/alerts-device', {
          'action': 'enable',
          'platform': push.platform,
          'fid': fid,
        });
        deviceNote = 'Avisos activados en este teléfono.';
      } else {
        await call('platform/alerts-device', {'action': 'disable'});
        deviceNote = 'Se cancelaron los avisos de la cuenta.';
        await push
            .disable()
            .timeout(const Duration(seconds: 8))
            .catchError((_) {});
      }
      if (mounted) await refresh();
    } catch (_) {
      deviceNote =
          'No se confirmó el cambio. Revisa tu conexión y actualiza el estado.';
    } finally {
      if (mounted) setState(() => changing = false);
    }
  }

  Future<void> open(Data row) async {
    if (row['total'] > row['seen']) unawaited(mark([row]));
    final (group, title) = describe(row['kind']);
    if (group == Group.support) {
      showSupport();
      return;
    }
    final detail = switch (group) {
      Group.inventory =>
        'Aportes voluntarios al catálogo global. Hay ${feed!['conflicts']} códigos en conflicto pendientes de revisión en toda la plataforma.',
      Group.signups => 'Se cuentan las altas completadas. Cada negocio se cuenta una vez, aunque tenga varias sucursales.',
      Group.installs => 'El sitio registra visitas a la sección de instalación con consentimiento. Estos clics no confirman una descarga ni una instalación.',
      Group.plans => 'Las pruebas se cuentan por separado. Los periodos comerciales requieren confirmación y pueden incluir renovaciones.',
      _ => '',
    };
    final launch = await showModalBottomSheet<bool>(
      context: context,
      showDragHandle: true,
      useSafeArea: true,
      builder: (_) => SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(group.title, style: subtle),
              const SizedBox(height: 6),
              Text('${row['total']} · $title', style: label),
              const SizedBox(height: 12),
              Text(detail, style: subtle),
              const SizedBox(height: 18),
              if (group == Group.inventory)
                FilledButton(
                  onPressed: () => Navigator.pop(context, true),
                  child: const Text('Revisar catálogo en Admin web'),
                ),
            ],
          ),
        ),
      ),
    );
    if (launch == true && mounted) {
      try {
        if (await launchUrl(
          Uri.parse('$adminOrigin/#catalogo'),
          mode: LaunchMode.externalApplication,
        )) {
          return;
        }
      } catch (_) {}
      if (mounted) {
        setState(() => error = 'Abre $adminOrigin para revisar el catálogo.');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final rows = (feed?['rows'] as List? ?? []).cast<Data>();
    final unread = rows.where((r) => r['total'] > r['seen']).toList();
    return Scaffold(
      appBar: AppBar(
        title: const Brand(),
        actions: [
          IconButton(
            onPressed: () => widget.leave(false),
            tooltip: 'Cerrar sesión',
            icon: const Icon(Icons.logout_rounded),
          ),
          const SizedBox(width: 6),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: tab,
        onDestinationSelected: (i) {
          setState(() => tab = i);
          if (i != 1) refresh();
        },
        destinations: [
          NavigationDestination(
            icon: Badge(
              isLabelVisible: unread.isNotEmpty,
              child: const Icon(Icons.inbox_outlined),
            ),
            label: 'Bandeja',
          ),
          NavigationDestination(
            icon: Badge(
              isLabelVisible: (feed?['blocked'] ?? 0) > 0,
              child: const Icon(Icons.headset_mic_outlined),
            ),
            label: 'Soporte',
          ),
          const NavigationDestination(
            icon: Icon(Icons.tune_rounded),
            label: 'Avisos',
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680),
            child: tab == 1
                ? Support(
                    key: ValueKey(supportRevision),
                    call: call,
                    refresh: refresh,
                  )
                : RefreshIndicator(
                    onRefresh: refresh,
                    child: ListView(
                      key: ValueKey(tab),
                      physics: const AlwaysScrollableScrollPhysics(),
                      padding: const EdgeInsets.fromLTRB(19, 10, 19, 32),
                      children: [
                        if (error != null) ...[
                          Warning(error!),
                          TextButton(
                            onPressed: refresh,
                            child: const Text('Reintentar'),
                          ),
                        ],
                        if (feed == null && error == null)
                          const LinearProgressIndicator(),
                        if (feed != null)
                          ...(tab == 0 ? activity(rows, unread) : settings()),
                      ],
                    ),
                  ),
          ),
        ),
      ),
    );
  }

  List<Widget> activity(List<Data> rows, List<Data> unread) {
    final visible = (unreadOnly ? unread : rows)
        .where((r) => filter == null || describe(r['kind']).$1 == filter)
        .toList();
    final pending = visible.where((r) => r['total'] > r['seen']).toList();
    final blocked = feed!['blocked'] as int;
    final today = feed!['now'] ~/ 86400000;
    return [
      const Text('Actividad', style: heading),
      const SizedBox(height: 5),
      Text(
        'Últimos 30 días · Actualizado ${time(feed!['now'])} UTC',
        style: subtle,
      ),
      const SizedBox(height: 20),
      Material(
        color: blocked > 0 ? const Color(0xffffe9e3) : const Color(0xffe5edff),
        borderRadius: BorderRadius.circular(18),
        child: ListTile(
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 7,
          ),
          leading: Icon(
            blocked > 0
                ? Icons.report_problem_outlined
                : Icons.verified_outlined,
            color: blocked > 0 ? red : blue,
            size: 28,
          ),
          title: Text(
            blocked == 0
                ? 'Sin bloqueos abiertos'
                : blocked == 1
                ? '1 bloqueo abierto'
                : '$blocked bloqueos abiertos',
            style: label,
          ),
          subtitle: const Text('Ver casos de soporte', style: subtle),
          trailing: const Icon(Icons.arrow_forward_rounded),
          onTap: showSupport,
        ),
      ),
      const SizedBox(height: 14),
      SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            for (final group in <Group?>[null, ...Group.values])
              Padding(
                padding: const EdgeInsets.only(right: 7),
                child: ChoiceChip(
                  label: Text(group?.title ?? 'Todo'),
                  showCheckmark: false,
                  selected: group == filter,
                  labelStyle: TextStyle(
                    fontWeight: FontWeight.w600,
                    color: group == filter ? Colors.white : muted,
                  ),
                  backgroundColor: Colors.white,
                  selectedColor: ink,
                  shape: const StadiumBorder(),
                  side: BorderSide.none,
                  onSelected: (_) => setState(() => filter = group),
                ),
              ),
          ],
        ),
      ),
      Wrap(
        alignment: WrapAlignment.spaceBetween,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          FilterChip(
            label: const Text('Sin leer'),
            selected: unreadOnly,
            onSelected: (v) => setState(() => unreadOnly = v),
          ),
          if (pending.isNotEmpty)
            TextButton.icon(
              onPressed: () => mark(pending),
              icon: const Icon(Icons.done_all, size: 18),
              label: const Text('Marcar como leído'),
            ),
        ],
      ),
      if (visible.isEmpty)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 44),
          child: Column(
            children: [
              const Icon(Icons.inbox_outlined, size: 44, color: muted),
              const SizedBox(height: 12),
              Text(
                unreadOnly ? 'Estás al día' : 'Sin actividad en este periodo',
                style: label,
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      for (var i = 0; i < visible.length; i++) ...[
        if (i == 0 || visible[i]['day'] != visible[i - 1]['day'])
          Padding(
            padding: const EdgeInsets.only(top: 16, bottom: 10),
            child: Text(
              visible[i]['day'] == today
                  ? 'Hoy'
                  : visible[i]['day'] == today - 1
                  ? 'Ayer'
                  : date(visible[i]['at']),
              style: label,
            ),
          ),
        rowTile(visible[i]),
      ],
    ];
  }

  Widget rowTile(Data row) {
    final (group, title) = describe(row['kind']);
    final color = row['kind'] == 'blocked' ? red : group.color;
    final fresh = row['total'] - row['seen'];
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Panel(
        child: ListTile(
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 14,
            vertical: 5,
          ),
          leading: CircleAvatar(
            backgroundColor: color.withValues(alpha: .09),
            child: Icon(group.icon, color: color, size: 21),
          ),
          title: Text(
            title,
            style: label.copyWith(
              fontSize: 15,
              fontWeight: fresh > 0 ? FontWeight.w700 : FontWeight.w500,
            ),
          ),
          subtitle: Text(
            '${time(row['at'])}${fresh > 0 ? '  ·  $fresh sin leer' : ''}',
            style: subtle.copyWith(
              fontSize: 13,
              color: fresh > 0 ? blue : muted,
            ),
          ),
          trailing: Text(
            NumberFormat.compact(locale: 'es_MX').format(row['total']),
            style: label.copyWith(fontSize: 20),
          ),
          onTap: () => open(row),
        ),
      ),
    );
  }

  List<Widget> settings() {
    final dest = feed!['destination'];
    return [
      const Text('Avisos push', style: heading),
      const SizedBox(height: 16),
      Panel(
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Icon(
                Icons.notifications_active_outlined,
                size: 36,
                color: blue,
              ),
              const SizedBox(height: 12),
              Text(
                dest == null
                    ? 'Push desactivado'
                    : "Destino activo · ${dest['platform'] == 'ios' ? 'iOS' : 'Android'}",
                style: label,
                textAlign: TextAlign.center,
              ),
              if (dest != null)
                Text(
                  "Hasta el ${date(dest['expires'])} a las ${time(dest['expires'])} UTC",
                  style: subtle,
                  textAlign: TextAlign.center,
                ),
              const SizedBox(height: 18),
              const Text(
                'Solo bloqueos nuevos de soporte en App y Wallet. Máximo un aviso cada 30 minutos, sin datos del caso.',
                style: subtle,
              ),
              const SizedBox(height: 14),
              const Text(
                'Un teléfono por cuenta. Al activar, reemplazas el destino anterior por 30 días. Los avisos siguen al cerrar sesión.',
                style: subtle,
              ),
              const SizedBox(height: 18),
              if (config != null)
                FilledButton(
                  onPressed: changing || connecting ? null : () => change(true),
                  child: Text(
                    dest == null
                        ? 'Activar en este teléfono'
                        : 'Usar este teléfono por 30 días',
                  ),
                )
              else
                const Text(
                  'Falta configurar Firebase para esta plataforma. La bandeja sigue disponible.',
                  style: subtle,
                ),
              if (dest != null)
                TextButton(
                  onPressed: changing ? null : () => change(false),
                  child: const Text('Desactivar avisos de la cuenta'),
                ),
              if (changing || connecting) const LinearProgressIndicator(),
              if (deviceNote != null)
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Text(deviceNote!, style: subtle),
                ),
            ],
          ),
        ),
      ),
      const SizedBox(height: 24),
      const Text('Solo en la bandeja', style: label),
      const SizedBox(height: 8),
      const Text(
        'Inventario compartido, suscripciones, cuentas nuevas, clics en «Instalar» y casos normales se agrupan por día UTC.',
        style: subtle,
      ),
    ];
  }
}
