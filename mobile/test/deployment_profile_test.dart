import 'package:flutter_test/flutter_test.dart';
import 'package:point/store.dart';
import 'package:point/ticket.dart';

void main() {
  test(
    'Staging y producción mantienen separados Wallet, bóveda y cola',
    () async {
      final staging = PosApi(PosApi.stagingOrigin);
      final api = PosApi(PosApi.productionOrigin);
      const production =
          String.fromEnvironment('POINT_ENVIRONMENT') == 'production';
      for (final endpoint in [staging, api]) {
        final match = <String, dynamic>{
          'service': 'point-api',
          'ready': true,
          'environment': endpoint.isProduction ? 'production' : 'staging',
        };
        expect(endpoint.acceptsEnvironment(match), isTrue);
        expect(
          endpoint.acceptsEnvironment({...match, 'ready': false}),
          isFalse,
        );
        expect(
          endpoint.acceptsEnvironment({...match, 'service': 'point-web'}),
          isFalse,
        );
        expect(
          endpoint.acceptsEnvironment({
            ...match,
            'environment': endpoint.isProduction ? 'staging' : 'production',
          }),
          isFalse,
        );
      }
      expect(ticketFooter, contains('No es factura fiscal'));
      expect(
        ticketFooter.contains('demostración'),
        !(production && posUrl == PosApi.productionOrigin),
      );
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
