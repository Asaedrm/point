import 'dart:convert';
import 'dart:io';

bool isWalletCode(String code) =>
    RegExp(r'^PW1[A-F0-9]{20}$', caseSensitive: false).hasMatch(code.trim());

typedef WalletMap = Map<String, dynamic>;

// Android can reach the local Rust bridge with adb reverse.
class WalletApi {
  static const base = String.fromEnvironment(
    'POINT_WALLET_URL',
    defaultValue: 'http://127.0.0.1:4203',
  );
  const WalletApi();
  Future<WalletMap?> post(String path, WalletMap body) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 2);
    Future<WalletMap?> send() async {
      final uri = Uri.parse('$base/mock/$path');
      final request = await client.postUrl(uri);
      if (uri.origin == 'http://127.0.0.1:4303' ||
          uri.origin == 'http://localhost:4303') {
        request.followRedirects = false;
        request.headers.set('X-Point-Client', 'flutter');
      }
      request.headers.contentType = ContentType.json;
      request.add(utf8.encode(jsonEncode(body)));
      final response = await request.close();
      if (response.statusCode != 200) {
        throw const HttpException('Cobrario Wallet sin conexión');
      }
      return jsonDecode(await response.transform(utf8.decoder).join())
          as WalletMap?;
    }

    try {
      return await send().timeout(const Duration(seconds: 3));
    } finally {
      client.close(force: true);
    }
  }

  Future<String> signup() async {
    final data = await post('info', {});
    return '${data!['url']}#registro';
  }
}
