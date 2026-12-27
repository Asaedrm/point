import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/push.dart';
import 'package:point/store.dart';

class _Device implements PushDevice {
  int registrations = 0;
  int removals = 0;
  bool allowed = false;
  @override
  String get platform => 'android';
  @override
  Future<String?> register(RecordMap config) async {
    registrations++;
    return allowed ? 'e' * 22 : null;
  }

  @override
  Future<void> unregister(RecordMap config) async {
    removals++;
  }
}

class _Api extends PosApi {
  _Api() : super('https://test.example');
  bool configured = true;
  bool enabled = false;
  final writes = <String>[];
  @override
  Future<RecordMap> request(String path, [RecordMap? data]) async {
    if (data != null) {
      writes.add(path);
      enabled = path == 'push/enable';
      if (enabled) expect(data, {'fid': 'e' * 22, 'platform': 'android'});
    }
    return {
      'enabled': enabled,
      'used': 18,
      'limit': 300,
      'clients': {
        if (configured) 'android': <String, dynamic>{'appId': 'fake'},
      },
    };
  }
}

void main() {
  testWidgets('Se pide permiso solo al pulsar y se puede revocar el alta', (
    t,
  ) async {
    final api = _Api();
    final device = _Device();
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: PushPreferences(api, device: device)),
      ),
    );
    await t.pumpAndSettle();
    expect(device.registrations, 0);
    expect(find.text('18 de 300 este mes'), findsOneWidget);
    final button = find.byType(OutlinedButton);
    await t.tap(button);
    await t.pumpAndSettle();
    expect(find.textContaining('Permite las notificaciones'), findsOneWidget);
    expect(api.writes, isEmpty);
    device.allowed = true;
    await t.tap(button);
    await t.pumpAndSettle();
    expect(api.enabled, isTrue);
    expect(find.textContaining('Desactivar avisos'), findsOneWidget);
    await t.tap(button);
    await t.pumpAndSettle();
    expect(api.enabled, isFalse);
    expect(device.removals, 1);
    expect(api.writes, ['push/enable', 'push/disable']);
  });
  testWidgets('Sin proveedor no se ofrece un alta ficticia', (t) async {
    final api = _Api()..configured = false;
    final device = _Device();
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: PushPreferences(api, device: device)),
      ),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('aún no está disponible'), findsOneWidget);
    expect(find.byType(OutlinedButton), findsNothing);
    expect(device.registrations, 0);
    expect(api.writes, isEmpty);
  });
}
