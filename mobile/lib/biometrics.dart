import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

// Preferences only identify the server. The native vault requires a new
// biometric operation for each read, even while the device is unlocked.
class BiometricVault {
  static const channel = MethodChannel('point/biometrics');
  static const marker = 'point.pos.biometric.enabled';
  final SharedPreferences prefs;
  const BiometricVault(this.prefs);

  bool get enabled => prefs.get(marker) == true || prefs.get(marker) is String;

  // Older installations stored only a flag. The encrypted origin is always
  // checked again on unlock, even when the displayed shortcut matches.
  bool enabledFor(String origin, {bool allowLegacy = false}) =>
      prefs.get(marker) == origin || (allowLegacy && prefs.get(marker) == true);

  Future<bool> available() async {
    try {
      return await channel.invokeMethod<bool>('available') == true;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }

  Future<void> save(String value, {required String origin}) async {
    if (await channel.invokeMethod<bool>('save', value) != true ||
        !await prefs.setString(marker, origin)) {
      await channel.invokeMethod<void>('clear');
      await prefs.remove(marker);
      throw PlatformException(code: 'unavailable');
    }
  }

  Future<String> read() async {
    if (!enabled) throw PlatformException(code: 'unavailable');
    final value = await channel.invokeMethod<String>('read');
    if (value == null) throw PlatformException(code: 'unavailable');
    return value;
  }

  Future<void> clear() async {
    if (!enabled) return;
    try {
      await channel.invokeMethod<void>('clear');
    } finally {
      await prefs.remove(marker);
    }
  }
}
