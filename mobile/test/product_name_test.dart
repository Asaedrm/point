import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:point/product_name.dart';

void main() {
  test(
    'Separa solo la presentación y mantiene la marca y el separador decimal',
    () {
      for (final sample in {
        '500ml': '500 ml',
        '50 centilitros': '50 cl',
        '1.5 litros': '1.5 L',
        '0,5 L': '0,5 L',
        '500 MG': '500 mg',
        '200 gramos': '200 g',
        '1 kilogramo': '1 kg',
        '1 pieza': '1 pza',
        '12PZAS': '12 pzas',
      }.entries) {
        final result = ProductName('Mi-Marca ${sample.key}');
        expect(result.name, 'Mi-Marca');
        expect(result.presentation, sample.value);
        expect(result.value, 'Mi-Marca ${sample.value}');
        expect(
          ProductName(result.name, result.presentation).value,
          result.value,
        );
      }
      expect(ProductName('Coca-Cola', '500ml').value, 'Coca-Cola 500 ml');
      expect(ProductName('Modelo Especial 355ml').name, 'Modelo Especial');
      expect(ProductName('Agua', '6x500ml').value, 'Agua 6x500ml');
      expect(ProductName('Jabón', 'Paquete de 3').value, 'Jabón Paquete de 3');
      expect(ProductName('Refresco', '').value, 'Refresco');
    },
  );

  test('Deja intactos los multipacks, variantes y modelos ambiguos', () {
    for (final name in [
      'Refresco 6x500 ml',
      'Refresco 6 × 500 ml',
      'Refresco 6 botellas de 500 ml',
      'Jabón 100 g + 25 g',
      'Leche 1 L deslactosada',
      'Aceite500ml',
      'Teléfono 5G',
      'Serie 8 L',
      'Modelo 300 g',
      'Batería 500',
    ]) {
      final result = ProductName(name);
      expect(result.name, name);
      expect(result.presentation, isEmpty);
    }
  });

  test(
    'Las medidas equivalentes se guardan una vez y los conflictos se conservan',
    () {
      expect(ProductName('Leche 0,5L', '500ml').value, 'Leche 500 ml');
      expect(ProductName('Café 0,5 kg', '500 g').value, 'Café 500 g');
      expect(ProductName('Agua 1,000 ml', '1 ml').valid, isFalse);
      expect(ProductName('Agua 1,000ml', '1,000 ml').value, 'Agua 1,000 ml');
      expect(ProductName('Café 0.250 kg', '250 g').value, 'Café 250 g');
      expect(ProductName('Azúcar 1g', '1000mg').value, 'Azúcar 1000 mg');
      expect(ProductName('Leche 50 cl', '0.5 L').value, 'Leche 0.5 L');
      final conflict = ProductName('Agua 500ml', '600 ml');
      expect(conflict.valid, isFalse);
      expect(conflict.name, 'Agua 500ml');
      expect(conflict.presentation, '600 ml');
      expect(ProductName('Agua 500ml', '500 g').valid, isFalse);
      expect(ProductName('Agua 500ml sin gas', '600 ml').valid, isFalse);
      expect(ProductName('Agua 500ml', 'Botella 600 ml').valid, isFalse);
      expect(ProductName('Agua 500ml', '6x600ml').valid, isFalse);
    },
  );

  test('Respeta los límites de los campos sin truncar y preserva el texto al editar', () {
    expect(ProductName('', '250 g').valid, isFalse);
    expect(ProductName('a' * 109, 'b' * 40).valid, isTrue);
    expect(ProductName('a' * 110, 'b' * 40).valid, isFalse);
    expect(ProductName('a', 'b' * 41).valid, isFalse);
    expect(ProductName('a' * 101).valid, isTrue);
    expect(ProductName('🍫' * 75).valid, isTrue);
    expect(ProductName('🍫' * 75 + 'a').valid, isFalse);
    expect(ProductName('a' * 151).valid, isFalse);
    expect(ProductName('a', 'b\u0000').valid, isFalse);
    const old = 'Mi marca  0,5L';
    final edit = ProductName.edit(old);
    expect(edit.name, 'Mi marca');
    expect(edit.presentation, '0,5 L');
    expect(edit.value, old);
  });

  testWidgets(
    'Nombres extensos en pantalla angosta cuentan la presentación y no se recortan',
    (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(320, 680);
      addTearDown(t.view.reset);
      var product = ProductName('');
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StatefulBuilder(
              builder: (context, setState) => ProductNameFields(
                product: product,
                onChanged: (v) => setState(() => product = v),
              ),
            ),
          ),
        ),
      );
      final name = 'Café '.padRight(143, 'x');
      final named = find.widgetWithText(TextFormField, 'Nombre');
      await t.enterText(named, name);
      await t.enterText(
        find.widgetWithText(TextFormField, 'Presentación'),
        '500ml',
      );
      await t.pumpAndSettle();
      expect(product.value, '$name 500 ml');
      expect(find.textContaining('150/150'), findsOneWidget);
      expect(t.getSize(named).height, greaterThan(100));
      await t.enterText(named, '${name}x');
      await t.pumpAndSettle();
      expect(product.valid, isFalse);
      expect(find.textContaining('151/150'), findsOneWidget);
      expect(find.text('${name}x'), findsOneWidget);
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'No modifica mientras se escribe. Al salir separa y al guardar compone incluso con foco activo',
    (t) async {
      var product = ProductName('');
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StatefulBuilder(
              builder: (context, setState) => ProductNameFields(
                product: product,
                onChanged: (v) => setState(() => product = v),
              ),
            ),
          ),
        ),
      );
      final name = find.widgetWithText(TextFormField, 'Nombre');
      final pack = find.widgetWithText(TextFormField, 'Presentación');
      await t.enterText(name, 'Coca-Cola 500ml');
      await t.pumpAndSettle();
      expect(find.text('Coca-Cola 500ml'), findsOneWidget);
      expect(product.value, 'Coca-Cola 500 ml');
      await t.testTextInput.receiveAction(TextInputAction.next);
      await t.pumpAndSettle();
      expect(find.text('Coca-Cola'), findsOneWidget);
      expect(find.text('500 ml'), findsOneWidget);
      await t.enterText(pack, '600ml');
      await t.pumpAndSettle();
      expect(product.value, 'Coca-Cola 600 ml');
      await t.enterText(name, 'Coca-Cola 500ml');
      await t.pumpAndSettle();
      FocusManager.instance.primaryFocus?.unfocus();
      await t.pumpAndSettle();
      expect(find.textContaining('Las medidas no coinciden'), findsOneWidget);
      expect(find.text('Coca-Cola 500ml'), findsOneWidget);
      expect(find.text('600 ml'), findsOneWidget);
      expect(product.valid, isFalse);
      await t.enterText(name, 'Coca-Cola');
      await t.pumpAndSettle();
      expect(product.valid, isTrue);
      expect(product.value, 'Coca-Cola 600 ml');
    },
  );
}
