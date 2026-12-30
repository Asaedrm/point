import 'package:flutter_test/flutter_test.dart';
import 'package:point/store.dart';

void main() {
  test(
    'Staging y producción mantienen separados Wallet, bóveda y cola',
    () async {
      final staging = PosApi(PosApi.stagingOrigin);
      final api = PosApi(PosApi.productionOrigin);
      const production =
          String.fromEnvironment('POINT_ENVIRONMENT') == 'production';
      expect(staging.isStaging, isTrue);
      expect(staging.isProduction, isFalse);
      expect(staging.storageOrigin, isNot(api.storageOrigin));
      expect(api.isProduction, production);
      expect(api.isStaging, !production);
      expect(api.storageOrigin == PosApi.productionOrigin, !production);
      expect(
        await staging.signup(),
        'https://wallet.staging.cobrario.com/#registro',
      );
      expect(await api.signup(), 'https://wallet.cobrario.com/#registro');
      expect(
        shopDomain,
        posUrl == PosApi.stagingOrigin
            ? 'staging.cobrario.com'
            : 'cobrario.com',
      );
    },
  );
}
