part of 'business_views.dart';

Future<void> openInvoice(
  BuildContext context,
  Store db,
  RecordMap sale,
  VoidCallback save,
) => Navigator.push(
  context,
  MaterialPageRoute<void>(builder: (_) => _InvoicePreview(db, sale, save)),
);

class _InvoicePreview extends StatefulWidget {
  final Store db;
  final RecordMap sale;
  final VoidCallback save;
  const _InvoicePreview(this.db, this.sale, this.save);
  @override
  State<_InvoicePreview> createState() => _InvoicePreviewState();
}

class _InvoicePreviewState extends State<_InvoicePreview> {
  DemoTaxProfile profile = demoProfiles.first;
  bool issued = false, busy = false;
  Store get db => widget.db;
  RecordMap get sale => widget.sale;

  void issue() {
    try {
      db.issueInvoice(sale);
      setState(() => issued = true);
      widget.save();
    } on StateError catch (e) {
      _notify(context, e.message);
    }
  }

  Future<void> share(RecordMap invoice) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final bytes = await invoicePdf(invoice, profile: issued ? profile : null);
      await Printing.sharePdf(
        bytes: bytes,
        filename: "Cobrario-${invoice['folio']}.pdf",
      );
    } catch (_) {
      if (mounted) {
        _notify(
          context,
          'No se pudo compartir la factura. Vuelve a intentarlo.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final invoice = db.invoiceFor(sale);
    final details = invoice ?? db.netSale(sale);
    return Scaffold(
      appBar: AppBar(
        title: Text(invoice == null ? 'Facturar ticket' : 'Factura demo'),
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            _panel([
              Text(
                'Simulación sin validez fiscal',
                style: bold(16, context.warning),
              ),
              if (invoice != null) Text(invoice['folio'], style: bold(21)),
              _item("Ticket #${sale['id']}", money(details['total'])),
              Text(db.shop['name'], style: context.note),
              if (invoice != null)
                Text(date(invoice['at']), style: context.note),
              if (invoice != null &&
                  sale['total'] - db.credited(sale) != invoice['total'])
                Text(
                  'El ticket tuvo devoluciones después de la emisión.',
                  style: context.note,
                ),
            ]),
            _gap,
            if (invoice == null) ...[
              Text('Datos fiscales ficticios', style: bold(18)),
              Text(
                'Selecciona un ejemplo. Los datos del receptor solo aparecen en el PDF de esta sesión.',
                style: context.note,
              ),
              _gap,
              DropdownButtonFormField<DemoTaxProfile>(
                isExpanded: true,
                initialValue: profile,
                decoration: const InputDecoration(
                  labelText: 'Nombre o razón social',
                ),
                items: [
                  for (final p in demoProfiles)
                    DropdownMenuItem(
                      value: p,
                      child: Text(p.name, overflow: TextOverflow.ellipsis),
                    ),
                ],
                onChanged: (p) => setState(() => profile = p!),
              ),
              _gap,
              _panel([
                _item('RFC', profile.rfc),
                _item('Código postal', profile.postal),
                _item('Régimen fiscal', profile.regime),
                _item('Uso del CFDI', profile.usage),
              ]),
              _gap,
              FilledButton(
                onPressed: issue,
                child: const Text('Simular emisión'),
              ),
            ] else ...[
              Text(
                issued ? 'Factura de prueba generada' : 'Copia de la tienda',
                style: bold(18),
              ),
              Text(
                issued
                    ? 'Comparte el PDF ahora. Al salir se omitirán los datos ficticios del receptor.'
                    : 'La tienda conserva únicamente los datos de la compra.',
                style: context.note,
              ),
              _gap,
              FilledButton.icon(
                onPressed: busy ? null : () => share(invoice),
                icon: const Icon(Icons.share_outlined),
                label: Text(busy ? 'Preparando PDF…' : 'Compartir PDF'),
              ),
            ],
            _gap,
            _panel([
              Text('Conceptos', style: bold(17)),
              for (final l in rows(details['lines']))
                _item(
                  "${displayQty(l, l['qty'])} × ${l['name']}",
                  money(l['total']),
                ),
            ]),
          ],
        ),
      ),
    );
  }
}

class _BillingPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const _BillingPage(this.db, this.save);
  @override
  State<_BillingPage> createState() => _BillingPageState();
}

class _BillingPageState extends State<_BillingPage> {
  String query = '';
  bool history = false;

  Future<void> open(RecordMap sale) async {
    await openInvoice(context, widget.db, sale, widget.save);
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final db = widget.db;
    final byTicket = {
      for (final invoice in db.invoices) invoice['ticket']: invoice,
    };
    final sales = db.history
        .where(
          (s) =>
              (history
                  ? byTicket.containsKey(s['id'])
                  : (!db.returned(s) && !byTicket.containsKey(s['id']))) &&
              "#${s['id']} ${byTicket[s['id']]?['folio'] ?? ''}"
                  .toLowerCase()
                  .contains(query),
        )
        .toList();
    if (history) {
      sales.sort(
        (a, b) => (byTicket[b['id']]!['at'] as int).compareTo(
          byTicket[a['id']]!['at'],
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(title: const Text('Facturación demo')),
      body: SafeArea(
        child: ListView.builder(
          padding: const EdgeInsets.all(16),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          itemCount: sales.length + 1,
          itemBuilder: (_, i) {
            if (i == 0) {
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  SegmentedButton<bool>(
                    showSelectedIcon: false,
                    segments: const [
                      ButtonSegment(value: false, label: Text('Por facturar')),
                      ButtonSegment(value: true, label: Text('Emitidas')),
                    ],
                    selected: {history},
                    onSelectionChanged: (s) =>
                        setState(() => history = s.first),
                  ),
                  _gap,
                  TextField(
                    decoration: const InputDecoration(
                      prefixIcon: Icon(Icons.search),
                      hintText: 'Ticket o folio',
                    ),
                    onChanged: (v) =>
                        setState(() => query = v.toLowerCase().trim()),
                  ),
                  _gap,
                  if (sales.isEmpty)
                    Text(
                      'Sin resultados para esta selección.',
                      style: context.note,
                    ),
                ],
              );
            }
            final sale = sales[i - 1], invoice = byTicket[sale['id']];
            return ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(
                invoice == null
                    ? "Ticket #${sale['id']}"
                    : "${invoice['folio']} · #${sale['id']}",
              ),
              subtitle: Text(date(invoice?['at'] ?? sale['at'])),
              trailing: Text(
                money(invoice?['total'] ?? sale['total'] - db.credited(sale)),
                style: bold(15),
              ),
              onTap: () => open(sale),
            );
          },
        ),
      ),
    );
  }
}
