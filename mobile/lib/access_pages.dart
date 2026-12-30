part of 'main.dart';

enum _AccessMode {
  signup('/registro', 'Registrar un negocio'),
  reset('/recuperar', 'Recuperar contraseña'),
  link('/verificar', 'Verificar correo y celular'),
  google('/google', 'Google'),
  apple('/apple', 'Apple');

  const _AccessMode(this.route, this.label);
  final String route, label;
  bool get social => this == google || this == apple;
}

class _IdentityOptions {
  final bool verification, legacy, emailOnly, recoveryKey;
  final List<_AccessMode> providers;

  _IdentityOptions.from(RecordMap data, Uri origin)
    : emailOnly = data['emailOnly'] == true,
      verification = data['verification'] == true,
      recoveryKey = data['recoveryKey'] == true,
      legacy =
          !kReleaseMode && origin.scheme == 'http' && data['legacy'] == true,
      providers = [
        if (data['google'] == true) _AccessMode.google,
        if (data['apple'] == true) _AccessMode.apple,
      ];

  bool get canRegister => verification || legacy;
  bool get canReset => verification || recoveryKey;
}

class _AccessScaffold extends StatelessWidget {
  final String title, subtitle;
  final List<Widget> children;
  final int? step;
  final int steps;
  final VoidCallback? back;
  const _AccessScaffold({
    required this.title,
    required this.subtitle,
    required this.children,
    this.step,
    this.steps = 0,
    this.back,
  });

  @override
  Widget build(BuildContext context) {
    final current = step;
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 456),
              child: Material(
                color: context.surface,
                shape: RoundedRectangleBorder(
                  side: BorderSide(color: context.scheme.outlineVariant),
                  borderRadius: BorderRadius.circular(24),
                ),
                child: Padding(
                  padding: EdgeInsets.all(
                    MediaQuery.sizeOf(context).width < 390 ? 16 : 24,
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          if (current != null)
                            IconButton(
                              onPressed: back,
                              tooltip: 'Volver',
                              icon: const Icon(Icons.arrow_back),
                            ),
                          Icon(Icons.layers, color: context.accent, size: 30),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              'Cobrario',
                              style: bold(24, context.accent),
                            ),
                          ),
                          const ThemeButton(),
                        ],
                      ),
                      const SizedBox(height: 16),
                      if (current != null) ...[
                        Row(
                          children: [
                            Flexible(
                              child: Text(
                                'Paso $current de $steps',
                                style: context.small,
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: LinearProgressIndicator(
                                value: current / steps,
                                borderRadius: BorderRadius.circular(4),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 12),
                      ],
                      Semantics(
                        header: true,
                        child: Text(title, style: bold(25)),
                      ),
                      const SizedBox(height: 4),
                      Text(subtitle, style: context.note),
                      const SizedBox(height: 12),
                      ...children,
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _AccessMessage extends StatelessWidget {
  final String text;
  final bool warning;
  const _AccessMessage(this.text, {this.warning = false});
  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    child: Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Text(
        text,
        style: warning ? context.errorText : bold(14, context.success),
      ),
    ),
  );
}

class _BiometricOption extends StatelessWidget {
  final bool selected, busy;
  final ValueChanged<bool> onChanged;
  const _BiometricOption(this.selected, this.busy, this.onChanged);
  @override
  Widget build(BuildContext context) => SwitchListTile(
    contentPadding: EdgeInsets.zero,
    title: const Text('Usar huella o rostro'),
    subtitle: const Text(
      'Solo en tu celular personal. Al volver, toca Entrar para desbloquear la caja.',
    ),
    value: selected,
    onChanged: busy ? null : onChanged,
  );
}

class _QuickAccess extends StatelessWidget {
  final bool busy;
  final String? error;
  final VoidCallback enter;
  final VoidCallback alternative;
  final bool locked;
  const _QuickAccess({
    required this.busy,
    required this.error,
    required this.enter,
    required this.alternative,
    this.locked = false,
  });

  @override
  Widget build(BuildContext context) => _AccessScaffold(
    title: locked ? 'Cobrario bloqueado' : 'Volver a la caja',
    subtitle: 'Confirma tu identidad con tu huella o rostro.',
    children: [
      const SizedBox(height: 12),
      FilledButton.icon(
        onPressed: busy ? null : enter,
        icon: const Icon(Icons.fingerprint),
        label: const Text('Entrar'),
      ),
      if (busy) const LinearProgressIndicator(),
      if (error != null) _AccessMessage(error!, warning: true),
      const SizedBox(height: 8),
      TextButton(
        onPressed: busy ? null : alternative,
        child: Text(locked ? 'Cerrar sesión' : 'Usar contraseña'),
      ),
    ],
  );
}

enum _Input {
  tenant('Identificador del negocio', Icons.storefront_outlined),
  branch('Sucursal', Icons.place_outlined),
  business('Nombre del negocio', Icons.business_outlined),
  address('Dirección de la sucursal', Icons.location_on_outlined),
  otp('Código del autenticador', Icons.security),
  name('Tu nombre', Icons.badge_outlined),
  login('Usuario', Icons.person_outline),
  password('Contraseña', Icons.lock_outline),
  email('Correo electrónico', Icons.mail_outline),
  phone('Celular en México', Icons.phone_android),
  emailCode('Código del correo', Icons.mail_outline),
  smsCode('Código del SMS', Icons.sms_outlined),
  recoveryKey('Clave de recuperación', Icons.key_outlined),
  newPassword('Nueva contraseña', Icons.lock_outline),
  confirm('Confirmar contraseña', Icons.lock_outline),
  socialCode('Código de acceso', Icons.key_outlined);

  const _Input(this.label, this.icon);
  final String label;
  final IconData icon;

  bool get secret =>
      this == password ||
      this == newPassword ||
      this == confirm ||
      this == recoveryKey;
  int get digits => this == socialCode
      ? 8
      : this == emailCode || this == smsCode || this == otp
      ? 6
      : 0;
  String? get hint => switch (this) {
    _Input.login => AutofillHints.username,
    _Input.password => AutofillHints.password,
    _Input.newPassword || _Input.confirm => AutofillHints.newPassword,
    _Input.email => AutofillHints.email,
    _Input.phone => AutofillHints.telephoneNumber,
    _Input.name => AutofillHints.name,
    _Input.smsCode ||
    _Input.otp ||
    _Input.emailCode => AutofillHints.oneTimeCode,
    _ => null,
  };
  TextInputType get keyboard => switch (this) {
    _Input.email => TextInputType.emailAddress,
    _Input.phone => TextInputType.phone,
    _Input.name => TextInputType.name,
    _ when secret => TextInputType.visiblePassword,
    _ when digits > 0 => TextInputType.number,
    _ => TextInputType.text,
  };

  String? validate(String raw) {
    final value = raw.trim();
    if (value.isEmpty) return 'Campo obligatorio';
    if (digits > 0 && value.length != digits) {
      return 'Escribe los $digits dígitos';
    }
    if (this == tenant || this == login) {
      if (!RegExp(r'^[a-zA-Z0-9@_.-]{3,64}$').hasMatch(value)) {
        return 'Usa entre 3 y 64 letras, números o @ _ . -';
      }
    } else if (this == email) {
      if (value.length > 254 ||
          !RegExp(
            r"^[A-Za-z0-9_+.%'-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$",
          ).hasMatch(value)) {
        return 'Escribe un correo válido';
      }
    } else if (this == phone) {
      if (!RegExp(r'^52\d{10}$').hasMatch(phoneKey(value))) {
        return 'Escribe los 10 dígitos del celular';
      }
    } else if (this == recoveryKey) {
      if (!RegExp(r'^[0-9a-fA-F]{8}(-?[0-9a-fA-F]{8}){3}$').hasMatch(value)) {
        return 'Usa los 32 caracteres de tu clave, con o sin guiones';
      }
    } else if (secret) {
      if (this == newPassword && value.runes.length < 15) {
        return 'Mínimo 15 caracteres';
      }
      if (utf8.encode(raw).length > 256) return 'Contraseña demasiado larga';
    } else if (this == address || this == business) {
      final limit = this == address ? 240 : 100;
      if (value.length > limit) return 'Máximo $limit caracteres';
    } else if (value.length > 80) {
      return 'Máximo 80 caracteres';
    }
    return null;
  }
}

class _AccessInput extends StatefulWidget {
  final _Input kind;
  final TextEditingController controller;
  final bool busy;
  final VoidCallback? onDone;
  final String? help;
  final TextEditingController? match;
  _AccessInput(
    this.kind,
    this.controller,
    this.busy, {
    this.onDone,
    this.help,
    this.match,
  }) : super(key: ValueKey(kind));

  @override
  State<_AccessInput> createState() => _AccessInputState();
}

class _AccessInputState extends State<_AccessInput> {
  bool visible = false;

  @override
  Widget build(BuildContext context) {
    final kind = widget.kind;
    final hint = kind.hint;
    final largeText = MediaQuery.textScalerOf(context).scale(16) > 21;
    final field = TextFormField(
      controller: widget.controller,
      obscureText: kind.secret && !visible,
      enabled: !widget.busy,
      autocorrect: false,
      enableSuggestions: false,
      keyboardType: kind.keyboard,
      autofillHints: hint == null ? null : [hint],
      textInputAction: widget.onDone == null
          ? TextInputAction.next
          : TextInputAction.done,
      onFieldSubmitted: widget.onDone == null ? null : (_) => widget.onDone!(),
      inputFormatters: kind.digits == 0
          ? null
          : [
              FilteringTextInputFormatter.digitsOnly,
              LengthLimitingTextInputFormatter(kind.digits),
            ],
      decoration: InputDecoration(
        labelText: largeText ? null : kind.label,
        helperMaxLines: 3,
        errorMaxLines: 3,
        helperText: widget.help,
        prefixIcon: largeText || kind == _Input.recoveryKey
            ? null
            : Icon(kind.icon),
        suffixIcon: kind.secret
            ? IconButton(
                onPressed: widget.busy
                    ? null
                    : () => setState(() => visible = !visible),
                tooltip: kind == _Input.recoveryKey
                    ? (visible ? 'Ocultar clave' : 'Mostrar clave')
                    : (visible ? 'Ocultar contraseña' : 'Mostrar contraseña'),
                icon: Icon(
                  visible
                      ? Icons.visibility_off_outlined
                      : Icons.visibility_outlined,
                ),
              )
            : null,
      ),
      validator: (raw) {
        final issue = kind.validate(raw ?? '');
        if (issue != null) return issue;
        if (widget.match != null && raw != widget.match!.text) {
          return 'Las contraseñas no coinciden';
        }
        return null;
      },
    );
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: largeText
          ? Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                ExcludeSemantics(child: Text(kind.label, style: context.note)),
                const SizedBox(height: 8),
                Semantics(label: kind.label, child: field),
              ],
            )
          : field,
    );
  }
}

class _AccessResult {
  final String tenant, login;
  final bool protect;
  final PosApi? session;
  const _AccessResult(this.tenant, this.login, this.protect, this.session);
}

class _AccessPage extends StatefulWidget {
  final _AccessMode mode;
  final PosApi api;
  final _IdentityOptions options;
  final String initialTenant, initialLogin;
  final bool canProtect, protect;
  const _AccessPage({
    required this.mode,
    required this.api,
    required this.options,
    required this.initialTenant,
    required this.initialLogin,
    required this.canProtect,
    required this.protect,
  });

  @override
  State<_AccessPage> createState() => _AccessPageState();
}

class _AccessPageState extends State<_AccessPage> {
  static const browser = MethodChannel('point/sign-in');
  final form = GlobalKey<FormState>();
  final fields = {
    for (final kind in _Input.values) kind: TextEditingController(),
  };
  late bool protect = widget.protect;
  _AccessMode get mode => widget.mode;
  bool get signup => mode == _AccessMode.signup;
  bool get linking => mode == _AccessMode.link;
  bool get mailOnly => widget.options.emailOnly;
  bool get supportsKey =>
      mode == _AccessMode.reset && widget.options.recoveryKey;
  late bool usingKey = supportsKey && !widget.options.verification;
  bool get verifiedFlow =>
      !mode.social && !usingKey && widget.options.verification;
  bool busy = false, local = false;
  String? error, challenge, request;
  int step = 1, secondsLeft = 0;
  Timer? cooldown;
  int get steps => signup ? 3 : 2;
  bool get finalStep => step == steps;

  @override
  void initState() {
    super.initState();
    if (!signup) {
      fields[_Input.tenant]!.text = widget.initialTenant;
      fields[_Input.login]!.text = widget.initialLogin;
    }
  }

  @override
  void dispose() {
    cooldown?.cancel();
    for (final field in fields.values) {
      field.dispose();
    }
    super.dispose();
  }

  String value(_Input kind) => fields[kind]!.text.trim();
  RecordMap get identifiers => {
    'tenant': value(_Input.tenant),
    'login': value(_Input.login),
  };
  RecordMap get contact => {
    'email': value(_Input.email).toLowerCase(),
    if (!mailOnly) 'phone': '+${phoneKey(value(_Input.phone))}',
  };
  RecordMap get proof => {
    ...contact,
    'challenge': challenge,
    'emailCode': value(_Input.emailCode),
    if (!mailOnly) 'smsCode': value(_Input.smsCode),
  };

  void clearProof() {
    FocusScope.of(context).unfocus();
    for (final field in _Input.values.where((i) => i.secret || i.digits > 0)) {
      fields[field]!.clear();
    }
    cooldown?.cancel();
    challenge = request = error = null;
    local = false;
  }

  void switchMethod() {
    if (busy) return;
    clearProof();
    setState(() {
      usingKey = !usingKey;
      if (!usingKey) step = 1;
    });
  }

  void back() {
    if (busy) return;
    if (step == 1) {
      Navigator.pop(context);
      return;
    }
    clearProof();
    setState(() {
      step--;
    });
  }

  Future<void> send() async {
    final response = await widget.api.request('identity', {
      'action': 'send',
      'purpose': mode.name,
      ...identifiers,
      ...contact,
    });
    if (!mounted) return;
    final id = response['challenge'];
    if (id is! String || id.isEmpty) throw const PosFailure(503);
    fields[_Input.emailCode]!.clear();
    fields[_Input.smsCode]!.clear();
    challenge = id;
    local =
        !kReleaseMode &&
        widget.api.origin.scheme == 'http' &&
        response['local'] == true;
    secondsLeft = 60;
    cooldown?.cancel();
    cooldown = Timer.periodic(const Duration(seconds: 1), (timer) {
      setState(() => secondsLeft--);
      if (secondsLeft == 0) timer.cancel();
    });
  }

  Future<void> openProvider() async {
    final result = await widget.api.request('identity', {
      'action': 'social',
      'provider': mode.name,
      ...identifiers,
    });
    if (!mounted) return;
    final pending = result['request'];
    final uri = Uri.tryParse(result['url'] is String ? result['url'] : '');
    final host = mode == _AccessMode.google
        ? 'accounts.google.com'
        : 'appleid.apple.com';
    if (pending is! String ||
        pending.isEmpty ||
        uri == null ||
        uri.scheme != 'https' ||
        uri.host != host ||
        uri.userInfo.isNotEmpty ||
        uri.hasPort ||
        uri.hasFragment) {
      throw const PosFailure(503);
    }
    if (await browser.invokeMethod<bool>('open', uri.toString()) != true) {
      throw const PosFailure(503);
    }
    request = pending;
  }

  Future<PosApi?> finish() async {
    if (mode.social) {
      return widget.api.login({
        'request': request,
        'code': value(_Input.socialCode),
      });
    }
    final data = {
      ...identifiers,
      if (verifiedFlow) ...proof,
      'password': fields[linking ? _Input.password : _Input.newPassword]!.text,
    };
    if (signup) {
      return widget.api.login({
        ...data,
        'name': value(_Input.name),
        'branchName': value(_Input.branch),
        if (mailOnly)
          'business': {
            'businessName': value(_Input.business),
            'address': value(_Input.address),
          },
      }, register: true);
    }
    final reply = await widget.api.request('identity', {
      'action': usingKey ? 'reset-key' : mode.name,
      if (usingKey) 'recoveryKey': value(_Input.recoveryKey),
      ...data,
    });
    if (reply['ok'] != true) throw const PosFailure(401);
    return null;
  }

  Future<void> submit({bool resend = false}) async {
    if (busy || !resend && !form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (resend) {
        await send();
      } else if (finalStep) {
        final session = await finish();
        if (!mounted) return;
        Navigator.pop(
          context,
          _AccessResult(
            value(_Input.tenant),
            value(_Input.login),
            protect,
            session,
          ),
        );
      } else {
        if (mode.social) {
          await openProvider();
        } else if (verifiedFlow && step == steps - 1) {
          await send();
        }
        if (mounted) step++;
      }
    } on PosFailure catch (e) {
      if (usingKey && mounted) fields[_Input.recoveryKey]!.clear();
      error = switch (e.status) {
        400 || 422 => 'Revisa los datos e inténtalo de nuevo.',
        401 || 403 when usingKey => 'Revisa el negocio, el usuario y tu clave de recuperación. Solo puedes usarla una vez.',
        401 || 403 =>
          mode.social
              ? 'No se pudo validar el acceso. Revisa la cuenta y el código.'
              : 'Revisa los datos y los códigos o solicita otros.',
        409 =>
          signup
              ? 'Ese negocio o contacto ya está registrado.'
              : 'No se pudieron verificar los datos.',
        429 => 'Demasiados intentos. Espera un minuto para reintentar.',
        >= 500 when mode == _AccessMode.reset && finalStep && !resend => 'No pudimos confirmar el cambio. Intenta entrar con tu nueva contraseña antes de repetir la recuperación.',
        >= 500 when supportsKey && !usingKey => 'No pudimos enviar el correo. Si guardaste una clave de recuperación, puedes usarla ahora.',
        _ => 'Servicio no disponible. Revisa la conexión e inténtalo de nuevo.',
      };
    } on PlatformException {
      error = 'No se pudo abrir el navegador del dispositivo.';
    } catch (_) {
      error = 'No se pudo completar la operación. Vuelve a intentarlo.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  String get title {
    if (mode.social) return 'Entrar con ${mode.label}';
    if (signup && step == 2) return 'Cuenta del propietario';
    if (finalStep && !linking) {
      return signup ? 'Protege tu cuenta' : 'Nueva contraseña';
    }
    return linking && mailOnly ? "Verificar correo" : mode.label;
  }

  String get subtitle {
    if (usingKey) {
      return finalStep
          ? 'Usa la clave que guardaste en Cobrario. Cambiar la contraseña cierra todas tus sesiones y conserva la verificación en dos pasos si la activaste.'
          : 'Indica tu negocio y usuario. Necesitarás la clave de un solo uso que generaste en Mi cuenta.';
    }
    if (mode.social) {
      return finalStep
          ? 'Escribe los ocho dígitos del navegador antes de que pasen dos minutos.'
          : 'Usa el mismo correo que verificaste en Cobrario. Te llevaremos a ${mode.label} en tu navegador.';
    }
    if (finalStep) {
      if (!verifiedFlow) {
        return 'Crea una contraseña para administrar tu negocio.';
      }
      if (mailOnly) {
        return 'Ingresa el código de seis dígitos que enviamos a tu correo. Vence en 10 minutos.';
      }
      return linking
          ? 'Escribe los códigos de tu correo y celular y confirma tu contraseña actual.'
          : 'Introduce los códigos del correo y del SMS y elige una contraseña. Los códigos caducan en 10 minutos.';
    }
    if (signup) {
      if (step == 1) {
        return 'Elige un identificador para entrar a Cobrario y nombra tu primera sucursal.';
      }
      if (mailOnly) {
        return 'Verificaremos tu correo para que puedas recuperar el acceso.';
      }
      return verifiedFlow
          ? 'Verificaremos tu correo y tu celular para que puedas recuperar el acceso.'
          : 'Elige cómo quieres entrar a Cobrario.';
    }
    if (mailOnly) {
      return linking
          ? 'Vincula un correo a tu cuenta.'
          : 'Escribe el correo que verificaste al registrarte.';
    }
    return linking
        ? 'Vincula tus datos a tu cuenta para recuperar el acceso y entrar con tu correo verificado.'
        : 'Escribe el correo y el celular que verificaste en Cobrario. Necesitas tener acceso a ambos.';
  }

  String get action {
    if (mode.social) return finalStep ? 'Entrar' : 'Abrir ${mode.label}';
    if (!finalStep) {
      return verifiedFlow && step == steps - 1
          ? (mailOnly ? 'Enviar código' : 'Enviar códigos')
          : 'Continuar';
    }
    if (signup) return 'Crear cuenta';
    return linking ? 'Verificar datos' : 'Guardar contraseña';
  }

  Widget input(_Input kind, {String? help, bool done = false}) => _AccessInput(
    kind,
    fields[kind]!,
    busy,
    help: help,
    onDone: done ? submit : null,
    match: kind == _Input.confirm ? fields[_Input.newPassword] : null,
  );

  @override
  Widget build(BuildContext context) => PopScope<_AccessResult>(
    canPop: !busy && step == 1,
    onPopInvokedWithResult: (didPop, result) {
      if (!didPop) back();
    },
    child: _AccessScaffold(
      title: title,
      subtitle: subtitle,
      step: step,
      steps: steps,
      back: busy ? null : back,
      children: [
        if (supportsKey && widget.options.verification)
          OutlinedButton.icon(
            onPressed: busy ? null : switchMethod,
            icon: Icon(usingKey ? Icons.mail_outline : Icons.key_outlined),
            label: Text(
              usingKey
                  ? (mailOnly ? 'Usar correo' : 'Usar correo y SMS')
                  : 'Usar clave de recuperación',
              textAlign: TextAlign.center,
            ),
          ),
        AutofillGroup(
          key: ValueKey((step, usingKey)),
          onDisposeAction: AutofillContextAction.cancel,
          child: Form(
            key: form,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (!finalStep) ...[
                  if (step == 1)
                    input(
                      _Input.tenant,
                      help: signup
                          ? 'Por ejemplo, mercado-centro. Tu equipo también usará este identificador.'
                          : null,
                    ),
                  if (signup && step == 1) ...[
                    if (mailOnly) ...[
                      input(_Input.business),
                      input(
                        _Input.address,
                        help: 'Solo la verá el propietario. Puedes añadir la ubicación después.',
                      ),
                    ],
                    input(_Input.branch, done: true),
                  ] else ...[
                    if (signup) input(_Input.name),
                    input(_Input.login, done: !verifiedFlow),
                    if (verifiedFlow) ...[
                      input(_Input.email, done: mailOnly),
                      if (!mailOnly)
                        input(
                          _Input.phone,
                          help: '10 dígitos con o sin +52',
                          done: true,
                        ),
                    ],
                  ],
                ] else ...[
                  if (mode.social) input(_Input.socialCode, done: true),
                  if (usingKey)
                    input(
                      _Input.recoveryKey,
                      help: '32 caracteres, con o sin guiones',
                    ),
                  if (verifiedFlow) ...[
                    if (local)
                      const _AccessMessage(
                        'Prueba local. Consulta los códigos en .tools/identity-codes.jsonl.',
                      ),
                    input(_Input.emailCode),
                    if (!mailOnly) input(_Input.smsCode),
                    TextButton(
                      onPressed: busy || secondsLeft > 0
                          ? null
                          : () => submit(resend: true),
                      child: Text(
                        secondsLeft > 0
                            ? 'Reenviar en ${secondsLeft}s'
                            : mailOnly
                            ? 'Reenviar código'
                            : 'Reenviar códigos',
                      ),
                    ),
                  ],
                  if (linking)
                    input(_Input.password, done: true)
                  else if (!mode.social) ...[
                    input(_Input.newPassword, help: 'Mínimo 15 caracteres'),
                    input(_Input.confirm, done: true),
                  ],
                  if ((signup || mode.social) && widget.canProtect)
                    _BiometricOption(
                      protect,
                      busy,
                      (next) => setState(() => protect = next),
                    ),
                ],
                if (error != null) _AccessMessage(error!, warning: true),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: busy ? null : submit,
                  child: Text(action),
                ),
                if (busy) const LinearProgressIndicator(),
                TextButton(
                  onPressed: busy ? null : back,
                  child: Text(
                    step == 1 ? 'Volver al inicio de sesión' : 'Paso anterior',
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    ),
  );
}
