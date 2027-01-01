import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';
import 'package:flutter/foundation.dart' show compute;

// CBRES001 is also implemented in src/app/essential-backup.ts. Work factors
// are fixed per version. Never allocate or iterate based on untrusted fields.
class EssentialBackup {
  static const maxBytes = 8 * 1024 * 1024;
  static const overhead = 52;
  static const _version = 'CBRES001';
  static bool encrypted(Uint8List file) =>
      file.length > overhead &&
      file.length <= maxBytes + overhead &&
      String.fromCharCodes(file, 0, 8) == _version;

  static bool valid(String password) =>
      password.length <= 128 && password.trim().runes.length >= 12;

  static Future<Uint8List> seal(Uint8List clear, String password) =>
      compute(_process, (clear, password, true));

  static Future<Uint8List> open(Uint8List file, String password) =>
      compute(_process, (file, password, false));

  static Future<Uint8List> _process((Uint8List, String, bool) args) async {
    final (input, password, saving) = args;
    if (!valid(password) ||
        (saving
            ? input.isEmpty || input.length > maxBytes
            : !encrypted(input))) {
      throw const FormatException();
    }
    final random = Random.secure();
    final header = saving
        ? Uint8List.fromList([
            ...ascii.encode(_version),
            for (var i = 0; i < 28; i++) random.nextInt(256),
          ])
        : input.sublist(0, 36);
    final cipher = AesGcm.with256bits();
    final nonce = header.sublist(24);
    final key =
        await Pbkdf2(
          macAlgorithm: Hmac.sha256(),
          iterations: 600000,
          bits: 256,
        ).deriveKey(
          secretKey: SecretKey(utf8.encode(password)),
          nonce: header.sublist(8, 24),
        );
    try {
      if (saving) {
        final box = await cipher.encrypt(
          input,
          secretKey: key,
          nonce: nonce,
          aad: header,
        );
        return (BytesBuilder(copy: false)
              ..add(header)
              ..add(box.cipherText)
              ..add(box.mac.bytes))
            .takeBytes();
      }
      final end = input.length - 16;
      final box = SecretBox(
        Uint8List.sublistView(input, 36, end),
        nonce: nonce,
        mac: Mac(input.sublist(end)),
      );
      return Uint8List.fromList(
        await cipher.decrypt(box, secretKey: key, aad: header),
      );
    } finally {
      key.destroy();
    }
  }
}
