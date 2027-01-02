import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';
import 'inbox.dart';
import 'style.dart';

void main() => runApp(const AdminApp());

class AdminApp extends StatefulWidget {
  const AdminApp({super.key, this.apiFactory, this.pushFactory});
  final AdminApi Function()? apiFactory;
  final Push Function()? pushFactory;
  @override
  State<AdminApp> createState() => _AdminAppState();
}

class _AdminAppState extends State<AdminApp> {
  AdminApi? api;
  Timer? expiry;
  String? notice;
  int generation = 0;

  void enter(AdminApi session, int expires) {
    setState(() {
      api = session;
      notice = null;
      generation++;
    });
    expiry = Timer(
      DateTime.fromMillisecondsSinceEpoch(expires).difference(DateTime.now()),
      () => leave(true),
    );
  }

  void leave(bool expired) {
    final session = api;
    if (session == null) return;
    expiry?.cancel();
    setState(() {
      api = null;
      generation++;
      notice = expired ? 'La sesión venció. Vuelve a entrar.' : null;
    });
    if (expired) {
      session.close();
      return;
    }
    unawaited(
      session
          .call('logout', {})
          .catchError((_) => <String, dynamic>{})
          .whenComplete(session.close),
    );
  }

  @override
  void dispose() {
    expiry?.cancel();
    api?.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final session = api;
    return MaterialApp(
      key: ValueKey(generation),
      debugShowCheckedModeBanner: false,
      title: 'Cobrario Admin',
      locale: const Locale('es', 'MX'),
      supportedLocales: const [Locale('es', 'MX')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      theme: theme(),
      home: session == null
          ? Login(
              create: widget.apiFactory ?? AdminApi.new,
              enter: enter,
              notice: notice,
            )
          : Inbox(
              api: session,
              pushFactory: widget.pushFactory ?? Push.new,
              leave: leave,
            ),
    );
  }
}

class Login extends StatefulWidget {
  final AdminApi Function() create;
  final void Function(AdminApi, int) enter;
  final String? notice;
  const Login({
    super.key,
    required this.create,
    required this.enter,
    this.notice,
  });
  @override
  State<Login> createState() => _LoginState();
}

class _LoginState extends State<Login> {
  final tenant = TextEditingController(),
      user = TextEditingController(),
      password = TextEditingController(),
      otp = TextEditingController();
  bool busy = false, visible = false;
  late String? error = widget.notice;
  @override
  void dispose() {
    for (final field in [tenant, user, password, otp]) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> submit() async {
    if (busy) return;
    if (tenant.text.trim().isEmpty ||
        user.text.trim().isEmpty ||
        password.text.isEmpty ||
        otp.text.length != 6) {
      setState(
        () => error = 'Completa tus datos y los seis dígitos del autenticador.',
      );
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    final api = widget.create();
    try {
      final result = await api.call('login', {
        'tenant': tenant.text.trim(),
        'login': user.text.trim(),
        'password': password.text,
        'otp': otp.text,
      });
      if (result['enrollmentRequired'] != false ||
          result['scope']?['role'] != 'owner') {
        await api.call('logout', {});
        throw const Failure(403);
      }
      final profile = await api.call('me');
      if (profile['twoFactor'] != true || profile['superAdmin'] != true) {
        throw const Failure(403);
      }
      if (mounted) {
        widget.enter(api, result['expires']);
      } else {
        api.close();
      }
    } catch (e) {
      api.close();
      if (mounted) {
        setState(() {
          error = problem(e);
          busy = false;
          otp.clear();
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(26),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Brand(),
                const SizedBox(height: 44),
                const Text('Iniciar sesión', style: heading),
                const SizedBox(height: 8),
                const Text(
                  'Acceso exclusivo del superadministrador.',
                  style: subtle,
                ),
                const SizedBox(height: 28),
                for (final pair in [
                  (tenant, 'Identificador de plataforma', Icons.domain_rounded),
                  (user, 'Usuario', Icons.person_outline_rounded),
                ])
                  Padding(
                    padding: const EdgeInsets.only(bottom: 14),
                    child: TextField(
                      controller: pair.$1,
                      enabled: !busy,
                      autocorrect: false,
                      enableSuggestions: false,
                      textInputAction: TextInputAction.next,
                      decoration: InputDecoration(
                        labelText: pair.$2,
                        prefixIcon: Icon(pair.$3),
                      ),
                    ),
                  ),
                TextField(
                  controller: password,
                  enabled: !busy,
                  obscureText: !visible,
                  enableSuggestions: false,
                  autocorrect: false,
                  textInputAction: TextInputAction.next,
                  decoration: InputDecoration(
                    labelText: 'Contraseña',
                    prefixIcon: const Icon(Icons.lock_outline_rounded),
                    suffixIcon: IconButton(
                      tooltip: visible ? 'Ocultar' : 'Mostrar',
                      onPressed: () => setState(() => visible = !visible),
                      icon: Icon(
                        visible
                            ? Icons.visibility_off_outlined
                            : Icons.visibility_outlined,
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: otp,
                  enabled: !busy,
                  keyboardType: TextInputType.number,
                  inputFormatters: [
                    FilteringTextInputFormatter.digitsOnly,
                    LengthLimitingTextInputFormatter(6),
                  ],
                  onSubmitted: (_) => submit(),
                  decoration: const InputDecoration(
                    labelText: 'Código del autenticador',
                    prefixIcon: Icon(Icons.shield_outlined),
                    hintText: '6 dígitos',
                  ),
                ),
                if (error != null) Warning(error!),
                const SizedBox(height: 22),
                FilledButton(
                  onPressed: busy ? null : submit,
                  child: Text(busy ? 'Verificando…' : 'Entrar a Admin'),
                ),
                const SizedBox(height: 12),
                TextButton(
                  onPressed: () async {
                    try {
                      if (await launchUrl(
                        Uri.parse(adminOrigin),
                        mode: LaunchMode.externalApplication,
                      )) {
                        return;
                      }
                    } catch (_) {}
                    if (mounted) {
                      setState(
                        () => error =
                            'Abre $adminOrigin para configurar tu acceso.',
                      );
                    }
                  },
                  child: const Text('Configurar o recuperar acceso en la web'),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}
