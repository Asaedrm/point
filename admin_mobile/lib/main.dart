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

  // Admin verifies the password again with the OTP. Keep it in memory only
  // for the short challenge and clear the password field before switching.
  String? challengePassword;
  Timer? deadline;
  AdminApi? pending;

  @override
  void dispose() {
    deadline?.cancel();
    pending?.close();
    challengePassword = null;
    for (final field in [tenant, user, password, otp]) {
      field.dispose();
    }
    super.dispose();
  }

  void backToLogin([String? message]) {
    deadline?.cancel();
    pending?.close();
    pending = null;
    setState(() {
      busy = visible = false;
      challengePassword = null;
      password.clear();
      otp.clear();
      error = message;
    });
  }

  Future<void> submit() async {
    if (busy) return;
    final verifying = challengePassword != null;
    if (verifying && otp.text.length != 6) {
      setState(() => error = 'Escribe los seis dígitos del autenticador.');
      return;
    }
    if (tenant.text.trim().isEmpty ||
        user.text.trim().isEmpty ||
        (!verifying && password.text.isEmpty)) {
      setState(
        () => error = 'Completa la plataforma, el usuario y la contraseña.',
      );
      return;
    }
    setState(() {
      visible = false;
      busy = true;
      error = null;
    });
    final api = widget.create();
    pending = api;
    var hasSession = false;
    try {
      final result = await api.call('login', {
        'tenant': tenant.text.trim(),
        'login': user.text.trim(),
        'password': challengePassword ?? password.text,
        if (verifying) 'otp': otp.text,
      });
      hasSession = result['twoFactorRequired'] != true;
      if (!mounted || pending != api) return;
      if (result['twoFactorRequired'] == true) {
        if (verifying) throw const Failure(401);
        challengePassword = password.text;
        password.clear();
        deadline = Timer(const Duration(minutes: 2), () {
          backToLogin('El tiempo de verificación terminó. Vuelve a entrar.');
        });
        return;
      }
      deadline?.cancel();
      challengePassword = null;
      otp.clear();
      password.clear();
      if (result['enrollmentRequired'] == true) {
        try {
          await api.call('logout', {});
        } catch (_) {
          // Closing this client also drops the enrollment-only cookie.
        }
        if (mounted && pending == api) {
          backToLogin(
            'Primero configura el autenticador en Admin web. Después vuelve a iniciar sesión aquí.',
          );
        }
        return;
      }
      if (!verifying ||
          result['enrollmentRequired'] != false ||
          result['scope']?['role'] != 'owner') {
        throw const Failure(403);
      }
      final profile = await api.call('me');
      if (profile['twoFactor'] != true ||
          profile['superAdmin'] != true ||
          profile['enrollmentRequired'] == true) {
        throw const Failure(403);
      }
      if (!mounted || pending != api) return;
      pending = null;
      widget.enter(api, result['expires']);
    } catch (e) {
      if (hasSession) {
        try {
          await api.call('logout', {});
        } catch (_) {
          // Drop the local cookie even if the server is unreachable.
        }
      }
      if (!mounted || pending != api) return;
      otp.clear();
      if (e is Failure && e.code == 403) {
        backToLogin(
          'Revisa tu cuenta de plataforma. Solo el superadministrador puede entrar.',
        );
      } else if (e is Failure && e.code == 401) {
        error = challengePassword == null
            ? 'Revisa tu identificador de plataforma, usuario y contraseña.'
            : 'Código incorrecto, vencido o ya utilizado. Intenta con uno nuevo.';
      } else {
        error = problem(e);
      }
    } finally {
      if (mounted && pending == api) {
        pending = null;
        api.close();
        setState(() => busy = false);
      }
    }
  }

  Future<void> openWeb() async {
    try {
      if (await launchUrl(
        Uri.parse(adminOrigin),
        mode: LaunchMode.externalApplication,
      )) {
        return;
      }
    } catch (_) {}
    if (mounted) {
      setState(() => error = 'Abre $adminOrigin para configurar tu acceso.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final verifying = challengePassword != null;
    return PopScope(
      canPop: !verifying,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && verifying) backToLogin();
      },
      child: Scaffold(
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
                    Semantics(
                      header: true,
                      child: Text(
                        verifying ? 'Verifica tu identidad' : 'Iniciar sesión',
                        style: heading,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      verifying
                          ? 'Escribe los seis dígitos que aparecen en tu aplicación de autenticación.'
                          : 'Acceso exclusivo del superadministrador.',
                      style: subtle,
                    ),
                    const SizedBox(height: 28),
                    if (verifying)
                      TextField(
                        key: const ValueKey('otp'),
                        controller: otp,
                        enabled: !busy,
                        autofocus: true,
                        autocorrect: false,
                        enableSuggestions: false,
                        keyboardType: TextInputType.number,
                        inputFormatters: [
                          FilteringTextInputFormatter.digitsOnly,
                          LengthLimitingTextInputFormatter(6),
                        ],
                        style: const TextStyle(
                          fontSize: 22,
                          letterSpacing: 5,
                          fontWeight: FontWeight.w600,
                        ),
                        onSubmitted: (_) => submit(),
                        decoration: const InputDecoration(
                          labelText: 'Código del autenticador',
                          labelStyle: subtle,
                          prefixIcon: Icon(Icons.shield_outlined),
                        ),
                      )
                    else ...[
                      for (final pair in [
                        (
                          tenant,
                          'Identificador de plataforma',
                          Icons.domain_rounded,
                        ),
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
                        onSubmitted: (_) => submit(),
                        decoration: InputDecoration(
                          labelText: 'Contraseña',
                          prefixIcon: const Icon(Icons.lock_outline_rounded),
                          suffixIcon: IconButton(
                            tooltip: visible ? 'Ocultar' : 'Mostrar',
                            onPressed: busy
                                ? null
                                : () => setState(() => visible = !visible),
                            icon: Icon(
                              visible
                                  ? Icons.visibility_off_outlined
                                  : Icons.visibility_outlined,
                            ),
                          ),
                        ),
                      ),
                    ],
                    if (error != null) Warning(error!),
                    const SizedBox(height: 22),
                    FilledButton(
                      onPressed: busy ? null : submit,
                      child: Text(
                        busy
                            ? 'Verificando…'
                            : verifying
                            ? 'Entrar a Admin'
                            : 'Continuar',
                      ),
                    ),
                    const SizedBox(height: 12),
                    if (verifying)
                      TextButton.icon(
                        onPressed: () => backToLogin(),
                        icon: const Icon(Icons.arrow_back_rounded),
                        label: const Text('Volver al inicio de sesión'),
                      )
                    else
                      TextButton(
                        onPressed: busy ? null : openWeb,
                        child: const Text(
                          'Configurar o recuperar acceso en la web',
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
