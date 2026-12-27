import 'dart:async';
import 'dart:io';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'theme.dart';

abstract interface class PushDevice {
  String get platform;
  Future<String?> register(RecordMap config);
  Future<void> unregister(RecordMap config);
}

class MobilePush implements PushDevice {
  const MobilePush();

  static final _alerts = StreamController<String>.broadcast();
  static Stream<String> get foreground => _alerts.stream;
  static StreamSubscription<RemoteMessage>? _messages;

  @override
  String get platform => Platform.isIOS
      ? 'ios'
      : Platform.isAndroid
      ? 'android'
      : '';

  Future<FirebaseMessaging> _client(RecordMap config) async {
    final app = await Firebase.initializeApp(
      options: FirebaseOptions(
        apiKey: config['apiKey'],
        appId: config['appId'],
        messagingSenderId: config['messagingSenderId'],
        projectId: config['projectId'],
      ),
    );
    if (app.options.projectId != config['projectId'] ||
        app.options.appId != config['appId']) {
      throw const PosFailure(503);
    }
    return FirebaseMessaging.instance;
  }

  @override
  Future<String?> register(RecordMap config) async {
    final messaging = await _client(config);
    final result = await messaging.requestPermission();
    if (result.authorizationStatus != AuthorizationStatus.authorized &&
        result.authorizationStatus != AuthorizationStatus.provisional) {
      return null;
    }
    final fid = Completer<String>();
    final listener = messaging.onRegistered.listen((value) {
      if (!fid.isCompleted) fid.complete(value);
    });
    try {
      await messaging.setAutoInitEnabled(true);
      if (Platform.isIOS) {
        // APNs can finish asynchronously after the system permission prompt.
        for (var attempt = 0; attempt < 12; attempt++) {
          if (await messaging.getAPNSToken() != null) break;
          await Future<void>.delayed(const Duration(milliseconds: 500));
        }
        if (await messaging.getAPNSToken() == null) throw const PosFailure(503);
      }
      await messaging.register();
      final id = await fid.future.timeout(const Duration(seconds: 15));
      _messages ??= FirebaseMessaging.onMessage.listen((message) {
        final label = switch (message.data['kind']) {
          'order' => 'Nuevo pedido en tu tienda.',
          'stock' => 'Un producto llegó al mínimo.',
          'cut' => 'Se registró un corte de caja.',
          'refund' => 'Se registró una devolución.',
          _ => null,
        };
        if (label != null) _alerts.add(label);
      });
      return id;
    } finally {
      await listener.cancel();
    }
  }

  @override
  Future<void> unregister(RecordMap config) async {
    await _messages?.cancel();
    _messages = null;
    final messaging = await _client(config);
    await messaging.setAutoInitEnabled(false);
    await messaging.unregister();
  }
}

class PushPreferences extends StatefulWidget {
  final PosApi api;
  final PushDevice device;
  const PushPreferences(
    this.api, {
    super.key,
    this.device = const MobilePush(),
  });

  @override
  State<PushPreferences> createState() => _PushPreferencesState();
}

class _PushPreferencesState extends State<PushPreferences> {
  RecordMap? settings;
  RecordMap? config;
  bool busy = false;
  String? note;

  @override
  void initState() {
    super.initState();
    if (widget.device.platform.isNotEmpty) unawaited(load());
  }

  Future<void> load() async {
    setState(() {
      busy = true;
      note = null;
    });
    try {
      settings = await widget.api.request('push');
      config = settings?['clients']?[widget.device.platform];
    } catch (_) {
      note = 'No se pudieron consultar los avisos. Revisa tu conexión.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> toggle() async {
    if (busy || settings == null) return;
    setState(() {
      busy = true;
      note = null;
    });
    final api = widget.api;
    final device = widget.device;
    try {
      if (settings!['enabled'] == true) {
        settings = await api.request('push/disable', {});
        if (config != null) {
          // Server revocation is authoritative, even while Firebase is offline.
          await device
              .unregister(config!)
              .timeout(const Duration(seconds: 8))
              .catchError((_) {});
        }
        note = 'Avisos desactivados en este dispositivo.';
      } else if (config != null) {
        final fid = await device.register(config!);
        if (fid == null) {
          note = 'Permite las notificaciones en los ajustes del dispositivo para recibir avisos.';
          return;
        }
        if (!mounted || widget.api != api) return;
        settings = await api.request('push/enable', {
          'fid': fid,
          'platform': device.platform,
        });
        note = 'Avisos activos durante esta sesión.';
      }
    } on PosFailure catch (error) {
      note = error.status == 409
          ? 'Este dispositivo tiene avisos de otra cuenta. Cierra esa sesión y vuelve a intentarlo.'
          : error.toString();
    } catch (_) {
      note = 'No se pudo guardar el cambio. Revisa la conexión y vuelve a intentarlo.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (widget.device.platform.isEmpty) return const SizedBox.shrink();
    final data = settings;
    final enabled = data?['enabled'] == true;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('Avisos del negocio', style: bold(18)),
        if (data != null) ...[
          const SizedBox(height: 8),
          Text("${data['used']} de ${data['limit']} este mes"),
          LinearProgressIndicator(
            value: (data['used'] / data['limit']).clamp(0.0, 1.0),
          ),
          const SizedBox(height: 8),
          if (config == null && !enabled)
            const Text(
              'El servicio de avisos aún no está disponible en este dispositivo.',
            )
          else ...[
            Text(
              'Cada envío a un dispositivo cuenta una vez. Los avisos terminan al cerrar o vencer la sesión.',
              style: context.note,
            ),
            OutlinedButton(
              onPressed: busy ? null : toggle,
              child: Text(
                enabled
                    ? 'Desactivar avisos en este dispositivo'
                    : 'Activar avisos en este dispositivo',
              ),
            ),
          ],
        ] else if (!busy)
          TextButton(onPressed: load, child: const Text('Consultar avisos')),
        if (busy) const LinearProgressIndicator(),
        if (note != null) Semantics(liveRegion: true, child: Text(note!)),
      ],
    );
  }
}
