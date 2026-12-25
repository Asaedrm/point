import 'dart:convert';
import 'dart:io';

bool isWalletCode(String code) =>
    RegExp(r'^PW1[A-F0-9]{20}$', caseSensitive: false).hasMatch(code.trim());

typedef WalletMap = Map<String, dynamic>;

// Shared fixture for the PWA and demo registers. Android can use adb reverse.
class WalletApi {
  static const base = String.fromEnvironment(
    'POINT_WALLET_URL',
    defaultValue: 'http://127.0.0.1:4203',
  );
  const WalletApi();
  Future<WalletMap?> post(String path, WalletMap body) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 2);
    Future<WalletMap?> send() async {
      final request = await client.postUrl(Uri.parse('$base/mock/$path'));
      request.headers.contentType = ContentType.json;
      request.add(utf8.encode(jsonEncode(body)));
      final response = await request.close();
      if (response.statusCode != 200) {
        throw const HttpException('Point Wallet sin conexión');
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
