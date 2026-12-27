import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:qr_flutter/qr_flutter.dart';

import 'store.dart';
import 'theme.dart';

const _location = MethodChannel('point/branch-location');
const _gap = SizedBox(height: 16);

Widget _settings(BuildContext context, String title, List<Widget> items) =>
    Scaffold(
      appBar: AppBar(title: Text(title)),
      body: SafeArea(
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 570),
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(18, 22, 18, 40),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: items,
              ),
            ),
          ),
        ),
      ),
    );

Widget _message(BuildContext context, String text) => Semantics(
  liveRegion: true,
  child: Padding(
    padding: const EdgeInsets.only(bottom: 16),
    child: Text(text, style: context.errorText),
  ),
);

class BusinessProfilePage extends StatefulWidget {
  final PosApi api;
  final String branch;
  const BusinessProfilePage(this.api, this.branch, {super.key});
  @override
  State<BusinessProfilePage> createState() => _BusinessProfileState();
}

class _BusinessProfileState extends State<BusinessProfilePage>
    with WidgetsBindingObserver {
  final name = TextEditingController(), address = TextEditingController();
  final form = GlobalKey<FormState>();
  int? version;
  double? lat, lon;
  bool busy = false, loadingLocation = false, include = false, conflict = false;
  String error = '', notice = '';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(load());
  }

  Future<void> load() async {
    setState(() {
      busy = true;
      error = notice = '';
    });
    try {
      final data = await widget.api.request('business');
      if (!mounted) return;
      version = data['version'];
      conflict = false;
      name.text = data['businessName'] ?? widget.branch;
      address.text = data['address'] ?? '';
      lat = (data['latitude'] as num?)?.toDouble();
      lon = (data['longitude'] as num?)?.toDouble();
      include = lat != null && lon != null;
    } on PosFailure catch (e) {
      error = e.toString();
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> cancelLocation() async {
    if (!loadingLocation) return;
    try {
      await _location.invokeMethod<void>('cancel');
    } on PlatformException {
      // There is no active native request.
    } on MissingPluginException {
      // Desktop clients can still save an address.
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) unawaited(cancelLocation());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    unawaited(cancelLocation());
    name.dispose();
    address.dispose();
    super.dispose();
  }

  Future<void> locate() async {
    if (busy || loadingLocation) return;
    FocusScope.of(context).unfocus();
    setState(() {
      loadingLocation = true;
      notice = error = '';
    });
    try {
      final pair = await _location.invokeListMethod<double>('current');
      if (!mounted) return;
      if (pair == null ||
          pair.length != 2 ||
          !pair[0].isFinite ||
          !pair[1].isFinite ||
          pair[0].abs() > 90 ||
          pair[1].abs() > 180) {
        throw const FormatException();
      }
      lat = double.parse(pair[0].toStringAsFixed(4));
      lon = double.parse(pair[1].toStringAsFixed(4));
      include = false;
    } catch (e) {
      error = e is PlatformException && e.code == 'denied'
          ? 'Permiso denegado. Puedes guardar la dirección sin ubicación.'
          : 'Ubicación no disponible. Continúa con la dirección escrita.';
    } finally {
      if (mounted) setState(() => loadingLocation = false);
    }
  }

  Future<void> save() async {
    if (version == null ||
        busy ||
        loadingLocation ||
        !form.currentState!.validate()) {
      return;
    }
    if (lat != null && !include) {
      setState(
        () =>
            error = 'Confirma el uso de la ubicación o quítala para continuar.',
      );
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      busy = true;
      notice = error = '';
    });
    try {
      final reply = await widget.api.request('business', {
        'businessName': name.text.trim(),
        'address': address.text.trim(),
        'version': version,
        'latitude': lat,
        'longitude': lon,
        'consent': include,
      });
      if (!mounted) return;
      version = reply['version'];
      notice = 'Datos guardados en esta sucursal.';
    } on PosFailure catch (e) {
      conflict = e.status == 409;
      error = conflict
          ? 'Otra persona modificó este perfil. Recarga para revisar los datos antes de guardar.'
          : e.toString();
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  String? requiredField(String? value) =>
      value == null || value.trim().isEmpty ? 'Campo obligatorio' : null;

  @override
  Widget build(
    BuildContext context,
  ) => _settings(context, 'Datos del negocio', [
    Text(widget.branch, style: bold(21)),
    _gap,
    if (version != null) ...[
      Form(
        key: form,
        child: Column(
          children: [
            TextFormField(
              controller: name,
              enabled: !busy,
              decoration: const InputDecoration(
                labelText: 'Nombre del negocio',
              ),
              maxLength: 100,
              validator: requiredField,
            ),
            _gap,
            TextFormField(
              controller: address,
              enabled: !busy,
              decoration: const InputDecoration(
                labelText: 'Dirección de la sucursal',
              ),
              maxLength: 240,
              validator: requiredField,
            ),
          ],
        ),
      ),
      _gap,
      Text('Ubicación opcional', style: bold(17)),
      const SizedBox(height: 6),
      Text(
        'Si estás en la sucursal, puedes consultar tu ubicación aproximada una vez. Solo se guarda al confirmar. La dirección y las coordenadas no se publican en la tienda.',
        style: context.note,
      ),
      _gap,
      OutlinedButton.icon(
        onPressed: busy || loadingLocation ? null : locate,
        icon: const Icon(Icons.my_location),
        label: Text(
          loadingLocation ? 'Consultando ubicación…' : 'Usar mi ubicación',
        ),
      ),
      if (lat != null && lon != null) ...[
        _gap,
        Text(
          'Coordenadas aproximadas · ${lat!.toStringAsFixed(4)}, ${lon!.toStringAsFixed(4)}',
          style: context.note,
        ),
        CheckboxListTile(
          contentPadding: EdgeInsets.zero,
          controlAffinity: ListTileControlAffinity.leading,
          title: const Text(
            'Autorizo guardar esta ubicación con el perfil de la sucursal',
          ),
          value: include,
          onChanged: busy || loadingLocation
              ? null
              : (v) => setState(() => include = v == true),
        ),
        TextButton(
          onPressed: busy || loadingLocation
              ? null
              : () => setState(() {
                  lat = lon = null;
                  include = false;
                  error = '';
                  notice = 'Pulsa Guardar datos para quitar la ubicación.';
                }),
          child: const Text('Quitar ubicación'),
        ),
      ],
      _gap,
    ],
    if (error.isNotEmpty) _message(context, error),
    if (notice.isNotEmpty)
      Semantics(
        liveRegion: true,
        child: Text(notice, style: bold(15, context.success)),
      ),
    if (busy) const LinearProgressIndicator(),
    _gap,
    if (version == null || conflict)
      OutlinedButton(
        onPressed: busy ? null : load,
        child: const Text('Recargar perfil'),
      )
    else
      FilledButton(
        onPressed: busy || loadingLocation ? null : save,
        child: const Text('Guardar datos'),
      ),
  ]);
}

class TwoFactorPage extends StatefulWidget {
  final PosApi api;
  final Future<void> Function() onRevoked;
  final bool Function() canLeave;
  const TwoFactorPage(
    this.api, {
    super.key,
    required this.onRevoked,
    required this.canLeave,
  });
  @override
  State<TwoFactorPage> createState() => _TwoFactorState();
}

class _TwoFactorState extends State<TwoFactorPage> {
  final password = TextEditingController(), otp = TextEditingController();
  bool? available;
  bool enabled = false, busy = false;
  String? secret, uri;
  Timer? expiration;
  String error = '';
  @override
  void initState() {
    super.initState();
    unawaited(load());
  }

  @override
  void dispose() {
    expiration?.cancel();
    password.dispose();
    otp.dispose();
    super.dispose();
  }

  void reset() {
    expiration?.cancel();
    secret = uri = null;
    password.clear();
    otp.clear();
    error = '';
  }

  Future<void> load() async {
    setState(() {
      busy = true;
      error = '';
    });
    try {
      final me = await widget.api.request('me');
      if (!mounted) return;
      enabled = me['twoFactor'] == true;
      available = me['twoFactorAvailable'] == true;
    } on PosFailure catch (e) {
      error = e.toString();
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> submit() async {
    if (busy || available != true) return;
    final action = enabled
        ? 'disable'
        : uri != null
        ? 'enable'
        : 'begin';
    if (!widget.canLeave()) {
      setState(
        () => error =
            'Termina o pausa la venta y sincroniza las operaciones pendientes.',
      );
      return;
    }
    if (password.text.isEmpty || (action != 'begin' && otp.text.length != 6)) {
      setState(
        () => error = 'Completa la contraseña y el código si se solicita.',
      );
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      busy = true;
      error = '';
    });
    try {
      final reply = await widget.api.request('two-factor', {
        'action': action,
        'password': password.text,
        if (action != 'begin') 'otp': otp.text,
      });
      if (!mounted) return;
      if (action == 'begin') {
        uri = reply['uri'];
        secret = reply['secret'];
        expiration = Timer(const Duration(minutes: 3), () {
          if (mounted) {
            setState(() {
              reset();
              error = 'El QR venció. Vuelve a configurar el autenticador.';
            });
          }
        });
      } else if (reply['ok'] == true) {
        reset();
        final leave = widget.onRevoked;
        Navigator.of(context).popUntil((route) => route.isFirst);
        await leave();
      } else {
        error = 'No se pudo actualizar la verificación.';
      }
    } on PosFailure catch (e) {
      if (!mounted) return;
      otp.clear();
      error = switch (e.status) {
        401 ||
        400 => 'Revisa tu contraseña y el código actual de tu autenticador.',
        409 =>
          'Cambió la configuración. Cierra esta pantalla y vuelve a abrirla.',
        _ => e.toString(),
      };
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !busy || available == null,
    child: _settings(context, 'Verificación en dos pasos', [
      if (available == false)
        const Text(
          'Tu servidor aún no tiene configurada la verificación en dos pasos.',
        ),
      if (available == true) ...[
        Text(
          enabled ? 'Verificación activa' : 'Protege tu cuenta',
          style: bold(21),
        ),
        _gap,
        Text(
          enabled
              ? 'Cada inicio de sesión requiere un código de tu aplicación de autenticación.'
              : 'Usa una aplicación de autenticación para generar un código temporal al iniciar sesión.',
          style: context.note,
        ),
        _gap,
        TextField(
          controller: password,
          enabled: !busy,
          autocorrect: false,
          enableSuggestions: false,
          obscureText: true,
          decoration: const InputDecoration(labelText: 'Contraseña actual'),
        ),
        if (uri != null) ...[
          _gap,
          const Text(
            'Escanea este QR en tu autenticador o escribe la clave manualmente. La configuración vence en 3 minutos.',
          ),
          _gap,
          Center(
            child: QrImageView(
              data: uri!,
              size: 220,
              backgroundColor: Colors.white,
              semanticsLabel: 'QR privado para tu autenticador',
            ),
          ),
          ExpansionTile(
            title: const Text('Mostrar clave manual'),
            children: [SelectableText(secret!), _gap],
          ),
        ],
        if (enabled || uri != null) ...[
          _gap,
          TextField(
            controller: otp,
            enabled: !busy,
            keyboardType: TextInputType.number,
            inputFormatters: [
              FilteringTextInputFormatter.digitsOnly,
              LengthLimitingTextInputFormatter(6),
            ],
            decoration: const InputDecoration(labelText: 'Código de 6 dígitos'),
          ),
          _gap,
          const Text(
            'Al confirmar se cerrarán tus sesiones en todos los dispositivos.',
          ),
        ],
        _gap,
      ],
      if (error.isNotEmpty) _message(context, error),
      if (busy) const LinearProgressIndicator(),
      if (available == null && !busy)
        OutlinedButton(onPressed: load, child: const Text('Reintentar')),
      if (available == true) ...[
        FilledButton(
          onPressed: busy ? null : submit,
          child: Text(
            enabled
                ? 'Desactivar verificación'
                : uri != null
                ? 'Activar verificación'
                : 'Configurar autenticador',
          ),
        ),
        if (uri != null)
          TextButton(
            onPressed: busy ? null : () => setState(reset),
            child: const Text('Cancelar'),
          ),
      ],
    ]),
  );
}
