import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import 'lan_link.dart';
import 'lan_register.dart';
import 'reader_link.dart';
import 'scan_view.dart';
import 'wallet.dart';
import 'remove_items.dart';
import 'store.dart';
import 'theme.dart';

class DesktopReader extends StatefulWidget {
  final PairCode? invitation;
  final Store? db;
  final bool canChangeBranch;
  final LanOpener open;
  const DesktopReader({
    super.key,
    this.invitation,
    this.db,
    this.canChangeBranch = false,
    this.open = LanLink.connect,
  });
  @override
  State<DesktopReader> createState() => _DesktopReaderState();
}

class _DesktopReaderState extends State<DesktopReader> {
  ReaderLink? link;
  String status = '';
  bool connecting = false;
  bool error = false;
  bool editing = false;
  bool captured = false;
  bool offerBranchChange = false;
  String? lastCode;
  String detail = '';
  @override
  void initState() {
    super.initState();
    final invitation = widget.invitation;
    if (invitation != null) connect(invitation);
  }

  @override
  void dispose() {
    link?.close();
    super.dispose();
  }

  void disconnect([String reason = '']) {
    link?.close();
    setState(() {
      link = null;
      captured = false;
      lastCode = null;
      status = reason;
      detail = '';
      error = reason.isNotEmpty;
    });
  }

  Future<void> read(String raw) async {
    if (connecting || editing || captured) return;
    final paired = link;
    if (paired != null) {
      await send(paired, raw);
      return;
    }
    final code = PairCode.parseAny(raw);
    if (code == null) {
      setState(() {
        offerBranchChange = false;
        error = true;
        status = 'Ese QR no es de una caja Cobrario.';
      });
      return;
    }
    await connect(code);
  }

  Future<void> connect(PairCode code) async {
    setState(() {
      connecting = true;
      error = false;
      offerBranchChange = false;
      status = 'Vinculando con la caja…';
    });
    try {
      if (code.isLan) {
        await connectLan(code);
        return;
      }
      final connected = await ReaderLink.connect(code);
      if (!mounted) {
        connected.close();
        return;
      }
      setState(() {
        link = connected;
        status = 'Listo para escanear';
      });
      HapticFeedback.mediumImpact();
      connected.closed.then((_) {
        if (mounted && link == connected) {
          disconnect(
            connected.inventory
                ? ''
                : 'Se perdió el enlace. Revisa el ticket y vuelve a vincular.',
          );
        }
      });
    } on LanScopeMismatch catch (e) {
      if (!mounted) return;
      final pos = widget.db!.pos!;
      final pending = LanRegister.unresolved(pos);
      final target = rows(pos.profile['branches'])
          .where((b) => b['id'] == e.branch)
          .firstOrNull;
      setState(() {
        error = true;
        offerBranchChange =
            widget.canChangeBranch && e.branch != null && !pending;
        status = switch (e.branch) {
          null => 'Entra al mismo negocio que la computadora y genera otro QR.',
          _ when pending =>
            'Vincula el turno original para confirmar el cobro pendiente.',
          _ when target != null =>
            "La computadora está en ${target['name']}. Cambia de sucursal y genera otro QR.",
          _ when offerBranchChange => 'Cambia de sucursal con internet y genera otro QR en la computadora.',
          _ => 'Tu cuenta no tiene acceso a esa sucursal. Consulta al propietario.',
        };
      });
    } catch (e) {
      if (mounted) {
        disconnect(switch (e) {
          StateError() when code.isLan => e.message,
          FormatException() when code.isLan => 'No se pudo leer el turno. Revisa las versiones de Cobrario y genera otro QR.',
          _ =>
            'No se pudo conectar. Revisa el Wi-Fi y genera otro QR en la caja.',
        });
      }
    } finally {
      if (mounted) setState(() => connecting = false);
    }
  }

  Future<void> connectLan(PairCode code) async {
    final db = widget.db;
    final pos = db?.pos;
    if (db == null || pos == null) {
      disconnect(
        'Inicia sesión en la misma sucursal que la computadora y vuelve a escanear el QR.',
      );
      return;
    }
    LanRegister.check(db);
    LanChannel? channel = await widget.open(
      code,
      tenant: pos.profile['scope']['tenant'],
      branch: pos.api.branch!,
    );
    try {
      // The user may have backed out or a biometric lock may now cover us.
      if (!mounted || ModalRoute.of(context)?.isCurrent != true) return;
      final till = LanRegister(db, channel);
      await till.start();
      if (!mounted || ModalRoute.of(context)?.isCurrent != true) return;
      Navigator.pop(context, till);
      channel = null; // Home owns this connection until the user disconnects.
      HapticFeedback.mediumImpact();
    } finally {
      channel?.close();
      if (mounted &&
          channel != null &&
          ModalRoute.of(context)?.isCurrent == false) {
        disconnect('Genera otro QR en la computadora y vuelve a escanearlo.');
      }
    }
  }

  Future<void> send(ReaderLink paired, String code) async {
    if (paired.busy) return;
    setState(() {
      status = 'Enviando…';
      error = false;
      detail = '';
      lastCode = null;
    });
    try {
      final result = await paired.scan(code);
      if (!mounted || link != paired) return;
      setState(() {
        error = result['ok'] != true;
        status = result['message'];
        captured = !error && result['inventory'] == true;
        detail = error || captured || isReceipt(code) || isWalletCode(code)
            ? ''
            : result['counted'] == true
            ? "${result['quantity']} en el conteo · ${result['total']}"
            : result['exchange'] == true
            ? "${result['quantity']} en el cambio · ${result['total']}"
            : '${result['quantity']} en el ticket   ·   Total ${result['total']}';
        lastCode = error || captured || isReceipt(code) || isWalletCode(code)
            ? null
            : code;
      });
      if (!error) HapticFeedback.mediumImpact();
    } catch (_) {
      if (mounted && link == paired) {
        disconnect(
          paired.inventory
              ? 'Sin confirmación. Revisa el inventario antes de volver a escanear.'
              : 'Sin confirmación. Revisa el ticket antes de volver a escanear.',
        );
      }
    }
  }

  Future<void> editTicket(ReaderLink paired) async {
    if (paired.busy || editing) return;
    setState(() {
      editing = true;
      lastCode = null;
      detail = '';
      status = 'Consultando ticket…';
      error = false;
    });
    try {
      final current = await paired.ticket();
      if (!mounted || link != paired) return;
      final lines = rows(current['lines'] ?? []);
      if (current['ok'] != true || lines.isEmpty) {
        setState(() {
          error = current['ok'] != true;
          status = error ? current['message'] : 'El ticket está vacío';
        });
        return;
      }
      setState(() => status = "Total ${current['total']}");
      final changes = await pickItems(context, lines);
      if (!mounted || link != paired || changes == null) return;
      final reply = await paired.remove(current['version'], changes);
      if (!mounted || link != paired) return;
      setState(() {
        error = reply['ok'] != true;
        status = reply['message'];
        detail = error
            ? ''
            : "${reply['quantity']} uds. · Total ${reply['total']}";
      });
    } catch (_) {
      if (mounted && link == paired) {
        disconnect('Revisa el ticket en la caja y vuelve a vincular.');
      }
    } finally {
      if (mounted) setState(() => editing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final paired = link;
    final landscape =
        MediaQuery.orientationOf(context) == Orientation.landscape;
    return Scaffold(
      appBar: AppBar(
        title: Text(paired == null ? 'Vincular con PC' : 'Lector para PC'),
        actions: [
          if (paired != null)
            TextButton(
              onPressed: () => disconnect(),
              child: const Text('Desconectar'),
            ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
          children: [
            if (paired == null) ...[
              if (widget.db?.pos != null) ...[
                Text(
                  "Sucursal actual · ${widget.db!.shop['name']}",
                  style: bold(16),
                ),
                const SizedBox(height: 8),
              ],
              Semantics(
                liveRegion: true,
                child: Text(
                  status.isNotEmpty ? status : 'Conecta ambos equipos a la misma red. En la computadora, elige «Vincular celular» para ver el QR.',
                  style: error ? context.errorText : null,
                ),
              ),
              Visibility(
                visible: offerBranchChange,
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    onPressed: connecting
                        ? null
                        : () => Navigator.pop(context, true),
                    icon: const Icon(Icons.store_outlined),
                    label: const Text('Cambiar de sucursal'),
                  ),
                ),
              ),
            ] else
              Row(
                children: [
                  Icon(Icons.check_circle, color: context.success),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      paired.checkout,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                ],
              ),
            const SizedBox(height: 20),
            SizedBox(
              height:
                  (MediaQuery.sizeOf(context).height *
                          (landscape ? 0.54 : 0.45))
                      .clamp(230, 450),
              child: ScanView(
                qr: paired == null,
                acceptReceipt: paired != null && !paired.inventory,
                blocked:
                    connecting || editing || captured || paired?.busy == true,
                onRead: read,
                hint: captured
                    ? 'Código capturado'
                    : paired == null
                    ? 'Escanea el QR de Cobrario'
                    : paired.inventory
                    ? 'Centra el código de barras'
                    : 'Producto, ticket o Cobrario Wallet',
              ),
            ),
            const SizedBox(height: 20),
            if (paired != null && status.isNotEmpty)
              Semantics(
                liveRegion: true,
                child: Text(
                  status,
                  style: Theme.of(context).textTheme.titleLarge
                      ?.copyWith(color: error ? context.scheme.error : null),
                ),
              ),
            if (detail.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(
                  detail,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
            const SizedBox(height: 16),
            if (lastCode != null && paired != null)
              FilledButton.icon(
                onPressed: () => send(paired, lastCode!),
                icon: const Icon(Icons.add),
                label: const Text('Sumar otra unidad'),
              ),
            if (captured)
              OutlinedButton(
                onPressed: () => setState(() {
                  captured = false;
                  status = 'Listo para escanear';
                }),
                child: const Text('Volver a escanear'),
              ),
            if (paired != null && !paired.inventory && paired.editable)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: OutlinedButton.icon(
                  onPressed: editing || paired.busy
                      ? null
                      : () => editTicket(paired),
                  icon: const Icon(Icons.remove_shopping_cart_outlined),
                  label: const Text('Quitar productos'),
                ),
              ),
            if (paired != null && !paired.inventory)
              const Padding(
                padding: EdgeInsets.only(top: 16),
                child: Text(
                  'El ticket y el cobro se gestionan en la computadora.',
                ),
              ),
          ],
        ),
      ),
    );
  }
}
