part of 'benefits_views.dart';

class WarrantyPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  final RecordMap? initialSale;
  const WarrantyPage(
    this.db, {
    super.key,
    required this.save,
    this.initialSale,
  });
  @override
  State<WarrantyPage> createState() => _WarrantyPageState();
}

class _WarrantyPageState extends State<WarrantyPage> {
  Store get db => widget.db;
  late RecordMap? sale = widget.initialSale;
  final folio = TextEditingController();
  String? warning;
  int tab = 0;

  @override
  void dispose() {
    folio.dispose();
    super.dispose();
  }

  void lookup(String value) {
    FocusScope.of(context).unfocus();
    final ticket = db.warrantyTicket(value);
    folio.clear();
    setState(() {
      sale = ticket;
      warning = ticket == null
          ? 'Ticket no encontrado en esta sucursal. Revisa el folio o el QR.'
          : null;
    });
  }

  Future<void> edit([RecordMap? current]) async {
    final p = current ?? await chooseStockProduct(context, db);
    if (!mounted || p == null) return;
    final draft = WarrantyDraft(p);
    final key = GlobalKey<FormState>();
    final ok = await showSheetForm<bool>(
      context,
      title: p['name'],
      builder: (ctx, _) => [
        Form(key: key, child: WarrantyFields(draft)),
        Text(
          'Solo cambia la cobertura de nuevas compras.',
          style: context.note,
        ),
        _gap,
        FilledButton(
          onPressed: () {
            if (!key.currentState!.validate()) return;
            draft.apply(db, p);
            Navigator.pop(ctx, true);
          },
          child: const Text('Guardar garantía'),
        ),
      ],
    );
    if (!mounted || ok != true) return;
    widget.save();
    setState(() {});
  }

  Future<void> request(RecordMap ticket, RecordMap item) async {
    String? selected;
    final reason = await showSheetForm<String>(
      context,
      title: 'Solicitud de garantía',
      builder: (ctx, refresh) => [
        Text("Ticket #${ticket['id']} · ${item['name']}", style: context.note),
        _gap,
        Text('Motivo', style: bold(16)),
        const SizedBox(height: 6),
        for (final choice in warrantyReasons)
          ListTile(
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
            selected: selected == choice,
            selectedTileColor: context.pale,
            onTap: () => refresh(() => selected = choice),
            title: Text(choice, style: selected == choice ? bold(16) : null),
            trailing: selected == choice
                ? Icon(Icons.check_circle, color: context.accent)
                : Icon(Icons.circle_outlined, color: context.muted),
          ),
        _gap,
        FilledButton(
          onPressed: selected == null
              ? null
              : () => Navigator.pop(ctx, selected),
          child: const Text('Registrar solicitud'),
        ),
      ],
    );
    if (!mounted || reason == null) return;
    db.openClaim(ticket, item, reason);
    widget.save();
    setState(() {});
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text("Solicitud G${db.claims.first['id']} registrada")),
    );
  }

  Future<void> resolve(RecordMap claim) async {
    final decision = await showSheetForm<bool>(
      context,
      title: "Solicitud G${claim['id']}",
      builder: (ctx, _) => [
        Text(
          "Ticket #${claim['ticket']} · ${claim['name']}",
          style: context.note,
        ),
        _gap,
        Text(claim['reason'], style: bold(16)),
        Text(
          'Cerrar la solicitud deja sin cambios el inventario y los cobros.',
          style: context.note,
        ),
        _gap,
        FilledButton(
          onPressed: () => Navigator.pop(ctx, true),
          child: const Text('Marcar resuelta'),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx, false),
          style: TextButton.styleFrom(foregroundColor: context.scheme.error),
          child: const Text('Rechazar solicitud'),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx),
          child: const Text('Volver'),
        ),
      ],
    );
    if (!mounted || decision == null) return;
    db.resolveClaim(claim, decision);
    widget.save();
    setState(() => tab = 1);
  }

  Widget coverage(RecordMap ticket, RecordMap item) {
    final status = db.warrantyStatus(ticket, item);
    final pending = db.activeClaim(ticket, item);
    return _panel([
      Text(item['name'], style: bold(17)),
      Text(
        status,
        style: bold(
          15,
          status == 'Vigente'
              ? context.accent
              : status == 'En revisión'
              ? context.warning
              : context.muted,
        ),
      ),
      if (item['warrantyDays'] != null) ...[
        _gap,
        Text(
          measured(item)
              ? "${displayQty(item, db.remaining(ticket, item))} de ${displayQty(item, item['qty'])} · ${warrantyDuration(item)}"
              : "${db.remaining(ticket, item)} de ${item['qty']} ${item['qty'] == 1 ? 'unidad' : 'unidades'} · ${warrantyDuration(item)}",
        ),
        Text('Hasta el ${warrantyDate(ticket, item)}'),
        const SizedBox(height: 6),
        Text(item['warrantyTerms'], style: context.note),
        if (pending != null) ...[
          _gap,
          Text("G${pending['id']} · ${pending['reason']}", style: bold(14)),
          if (db.can('promotions'))
            TextButton(
              onPressed: () => resolve(pending),
              child: const Text('Atender solicitud'),
            ),
        ] else if (status == 'Vigente' && db.can('sell'))
          OutlinedButton(
            onPressed: () => request(ticket, item),
            child: const Text('Solicitar garantía'),
          ),
      ],
    ]);
  }

  List<Widget> ticketTab() {
    final ticket = sale;
    return [
      if (ticket == null) ...[
        FilledButton.icon(
          onPressed: () async {
            final code = await _scanCode(context);
            if (mounted && code != null) lookup(code);
          },
          icon: const Icon(Icons.qr_code_scanner),
          label: const Text('Escanear ticket'),
        ),
        _gap,
        TextField(
          controller: folio,
          onSubmitted: lookup,
          keyboardType: TextInputType.number,
          textInputAction: TextInputAction.search,
          decoration: InputDecoration(
            labelText: 'Folio del ticket',
            hintText: 'Ej. 9001',
            suffixIcon: IconButton(
              tooltip: 'Buscar ticket',
              icon: const Icon(Icons.search),
              onPressed: () => lookup(folio.text),
            ),
          ),
        ),
        _gap,
        if (warning != null) Text(warning!, style: context.errorText),
        Text(
          'Usa el QR del ticket o su folio para consultar las condiciones originales de cada producto.',
          style: context.note,
        ),
      ] else ...[
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Text("Ticket #${ticket['id']}", style: bold(20)),
            TextButton(
              onPressed: () => setState(() => sale = null),
              child: const Text('Buscar otro'),
            ),
          ],
        ),
        Text(date(ticket['at']), style: context.note),
        _gap,
        for (final item in rows(ticket['lines'])) coverage(ticket, item),
      ],
    ];
  }

  List<Widget> claimsTab() => [
    if (db.claims.isEmpty)
      Text('Sin solicitudes en esta sucursal.', style: context.note),
    for (final claim in db.claims)
      _panel([
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          children: [
            Text(
              "G${claim['id']} · Ticket #${claim['ticket']}",
              style: bold(16),
            ),
            Text(
              claim['status'],
              style: bold(
                14,
                claim['status'] == 'Abierta' ? context.warning : context.muted,
              ),
            ),
          ],
        ),
        Text(date(claim['at']), style: context.note),
        _gap,
        Text(claim['name'], style: bold(16)),
        Text(claim['reason']),
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          children: [
            TextButton(
              onPressed: () => setState(() {
                tab = 0;
                sale = db.warrantyTicket(claim['ticket'].toString());
                warning = null;
              }),
              child: const Text('Ver ticket'),
            ),
            if (db.can('promotions') && claim['status'] == 'Abierta')
              TextButton(
                onPressed: () => resolve(claim),
                child: const Text('Atender solicitud'),
              ),
          ],
        ),
      ]),
  ];

  List<Widget> rulesTab() {
    final covered = db.products.where((p) => p['warrantyDays'] != null);
    return [
      FilledButton.icon(
        onPressed: edit,
        icon: const Icon(Icons.add),
        label: const Text('Elegir producto'),
      ),
      _gap,
      if (covered.isEmpty)
        Text(
          'Activa una garantía para que su vigencia y condiciones aparezcan en el ticket y en Cobrario Wallet.',
          style: context.note,
        ),
      for (final p in covered)
        _panel([
          Text(p['name'], style: bold(17)),
          Text(warrantyDuration(p), style: bold(15, context.accent)),
          Text(p['warrantyTerms'], style: context.note),
          TextButton(
            onPressed: () => edit(p),
            child: const Text('Editar garantía'),
          ),
        ]),
    ];
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Garantías')),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          SegmentedButton<int>(
            showSelectedIcon: false,
            style: const ButtonStyle(
              padding: WidgetStatePropertyAll(
                EdgeInsets.symmetric(horizontal: 4),
              ),
            ),
            segments: [
              const ButtonSegment(value: 0, label: Text('Ticket')),
              const ButtonSegment(value: 1, label: Text('Solicitudes')),
              if (db.can('promotions'))
                const ButtonSegment(value: 2, label: Text('Productos')),
            ],
            selected: {tab},
            onSelectionChanged: (selected) {
              FocusScope.of(context).unfocus();
              setState(() => tab = selected.first);
            },
          ),
          _gap,
          if (tab == 0)
            ...ticketTab()
          else if (tab == 1)
            ...claimsTab()
          else if (db.can('promotions'))
            ...rulesTab(),
        ],
      ),
    ),
  );
}
