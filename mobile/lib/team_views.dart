part of 'business_views.dart';

Future<void> _chooseOperator(
  BuildContext context,
  Store db,
  VoidCallback save,
) async {
  final selected = await _sheet<int>(
    context,
    (ctx) => [
      Text('Cambiar operador', style: bold(21)),
      const Text('Perfiles de prueba en este dispositivo.', style: _subtle),
      _gap,
      for (final p in db.team.where((p) => p['active']))
        ListTile(
          contentPadding: EdgeInsets.zero,
          selected: p == db.operatorProfile,
          title: Text(p['name']),
          subtitle: Text(p['role']),
          trailing: p == db.operatorProfile ? const Icon(Icons.check) : null,
          onTap: () => Navigator.pop(ctx, p['id']),
        ),
    ],
  );
  if (selected == null || !context.mounted) return;
  try {
    db.switchOperator(selected);
    save();
  } on StateError catch (e) {
    _notify(context, e.message);
  }
}

class _TeamPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const _TeamPage(this.db, this.save);
  @override
  State<_TeamPage> createState() => _TeamPageState();
}

class _TeamPageState extends State<_TeamPage> {
  Store get db => widget.db;

  Future<void> edit([RecordMap? employee]) async {
    final key = GlobalKey<FormState>();
    String name = employee?['name'] ?? '',
        role = employee?['role'] ?? cashierRole;
    bool active = employee?['active'] ?? true;
    String? error;
    final saved = await _sheet<bool>(
      context,
      (ctx) => [
        Text(
          employee == null ? 'Nuevo empleado' : 'Editar empleado',
          style: bold(22),
        ),
        _gap,
        StatefulBuilder(
          builder: (context, refresh) => Form(
            key: key,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextFormField(
                  decoration: const InputDecoration(
                    labelText: 'Nombre del empleado',
                  ),
                  textCapitalization: TextCapitalization.words,
                  maxLength: 60,
                  initialValue: name,
                  validator: _required,
                  onSaved: (v) => name = v!.trim(),
                ),
                DropdownButtonFormField<String>(
                  initialValue: role,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Rol'),
                  items: [
                    for (final r in staffRoles)
                      DropdownMenuItem(value: r, child: Text(r)),
                  ],
                  onChanged: (v) => refresh(() => role = v!),
                ),
                const SizedBox(height: 8),
                Text(switch (role) {
                  ownerRole =>
                    'Todas las sucursales, equipo, auditoría y autorizaciones.',
                  managerRole => 'Operaciones de tienda, inventario, devoluciones y finanzas.',
                  _ => 'Ventas, historial, apartados y facturación. Requiere autorización para devoluciones y cambios.',
                }, style: _subtle),
                if (employee != null)
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('Empleado activo'),
                    value: active,
                    onChanged: (v) => refresh(() => active = v),
                  ),
                _gap,
                if (error != null) Text(error!, style: bold(14, orange)),
                FilledButton(
                  onPressed: () {
                    if (!key.currentState!.validate()) return;
                    key.currentState!.save();
                    try {
                      db.saveEmployee(
                        name,
                        role,
                        employee: employee,
                        active: active,
                      );
                      Navigator.pop(ctx, true);
                    } on StateError catch (e) {
                      refresh(() => error = e.message);
                    }
                  },
                  child: const Text('Guardar empleado'),
                ),
              ],
            ),
          ),
        ),
      ],
    );
    if (!mounted || saved != true) return;
    setState(() {});
    widget.save();
    _notify(context, 'Equipo actualizado');
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Equipo y permisos')),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          FilledButton.icon(
            onPressed: edit,
            icon: const Icon(Icons.add),
            label: const Text('Nuevo empleado'),
          ),
          _gap,
          for (final person in db.team)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(person['name'], style: bold(16)),
              subtitle: Text(
                "${person['role']} · ${person == db.operatorProfile
                    ? 'En uso'
                    : person['active']
                    ? 'Activo'
                    : 'Inactivo'}",
              ),
              trailing: person == db.operatorProfile || person['id'] == 1
                  ? const Icon(Icons.lock_outline)
                  : const Icon(Icons.edit_outlined),
              onTap: person == db.operatorProfile || person['id'] == 1
                  ? null
                  : () => edit(person),
            ),
          _gap,
          const Text(
            'El perfil principal y el operador en uso están protegidos. Para probar los permisos, cambia de operador en Más.',
            style: _subtle,
          ),
        ],
      ),
    ),
  );
}

class _AuditPage extends StatefulWidget {
  final Store db;
  const _AuditPage(this.db);
  @override
  State<_AuditPage> createState() => _AuditPageState();
}

class _AuditPageState extends State<_AuditPage> {
  String query = '';
  int branch = -1;
  int operatorId = -1;
  @override
  Widget build(BuildContext context) {
    final db = widget.db;
    final events = db.audit
        .where(
          (e) =>
              (branch < 0 || e['branch'] == branch) &&
              (operatorId < 0 || e['actorId'] == operatorId) &&
              "${e['action']} ${e['detail']} ${e['actor']} ${e['box']} ${date(e['at'])}"
                  .toLowerCase()
                  .contains(query),
        )
        .toList();
    return Scaffold(
      appBar: AppBar(title: const Text('Auditoría')),
      body: SafeArea(
        child: ListView.builder(
          padding: const EdgeInsets.all(16),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          itemCount: events.length + 1,
          itemBuilder: (_, i) {
            if (i == 0) {
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  TextField(
                    decoration: const InputDecoration(
                      prefixIcon: Icon(Icons.search),
                      hintText: 'Acción, ticket o fecha',
                    ),
                    onChanged: (v) =>
                        setState(() => query = v.trim().toLowerCase()),
                  ),
                  _gap,
                  DropdownButtonFormField<int>(
                    initialValue: branch,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Sucursal'),
                    items: [
                      const DropdownMenuItem(
                        value: -1,
                        child: Text('Todas las sucursales'),
                      ),
                      for (final (j, b) in rows(db.state['shops']).indexed)
                        DropdownMenuItem(value: j, child: Text(b['name'])),
                    ],
                    onChanged: (v) => setState(() => branch = v!),
                  ),
                  _gap,
                  DropdownButtonFormField<int>(
                    initialValue: operatorId,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Operador'),
                    items: [
                      const DropdownMenuItem(
                        value: -1,
                        child: Text('Todos los operadores'),
                      ),
                      for (final p in db.team)
                        DropdownMenuItem<int>(
                          value: p['id'],
                          child: Text(
                            p['name'],
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                    onChanged: (v) => setState(() => operatorId = v!),
                  ),
                  _gap,
                  Text(
                    events.isEmpty
                        ? 'Sin eventos para estos filtros.'
                        : '${events.length} movimientos',
                    style: _subtle,
                  ),
                ],
              );
            }
            final event = events[i - 1];
            return Padding(
              padding: const EdgeInsets.only(top: 10),
              child: _panel([
                Text(event['action'], style: bold(16)),
                Text(event['detail']),
                const Divider(height: 20),
                Text(
                  "${event['actor']} · ${date(event['at'])}",
                  style: _subtle,
                ),
                Text("${event['shop']} · ${event['box']}", style: _subtle),
              ]),
            );
          },
        ),
      ),
    );
  }
}

class _OwnerPage extends StatefulWidget {
  final Store db;
  final VoidCallback save;
  const _OwnerPage(this.db, this.save);
  @override
  State<_OwnerPage> createState() => _OwnerPageState();
}

class _OwnerPageState extends State<_OwnerPage> {
  Store get db => widget.db;
  void decide(RecordMap r, bool approve) {
    setState(() => db.decideRefund(r, approve));
    widget.save();
    _notify(
      context,
      approve ? 'Autorización de un solo uso concedida' : 'Solicitud rechazada',
    );
  }

  @override
  Widget build(BuildContext context) {
    final shops = db.ownerOverview();
    final pending = db.approvals
        .where((r) => r['status'] == 'Pendiente')
        .toList();
    final count = shops.fold<int>(0, (n, b) => n + (b['sales'] as int));
    final revenue = total(shops);
    return Scaffold(
      appBar: AppBar(title: const Text('Modo propietario')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            _panel([
              const Text(
                'Ventas de hoy · Todas las sucursales',
                style: _subtle,
              ),
              Text(money(revenue), style: bold(30)),
              Text(
                '$count ventas · ${shops.length} sucursales',
                style: _subtle,
              ),
            ]),
            _gap,
            Text('Autorizaciones (${pending.length})', style: bold(19)),
            if (pending.isEmpty)
              const Text('Sin solicitudes pendientes.', style: _subtle),
            for (final r in pending) ...[
              const SizedBox(height: 10),
              _panel([
                Text("Devolución o cambio · #${r['ticket']}", style: bold(16)),
                Text("${r['actor']} · ${r['shop']}"),
                Text("${r['box']} · ${date(r['at'])}", style: _subtle),
                _item('Hasta', money(r['amount'])),
                const Text(
                  'Válida para una operación en este ticket.',
                  style: _subtle,
                ),
                const SizedBox(height: 10),
                Wrap(
                  alignment: WrapAlignment.end,
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    TextButton(
                      onPressed: () => decide(r, false),
                      child: const Text('Rechazar'),
                    ),
                    FilledButton(
                      onPressed: () => decide(r, true),
                      child: const Text('Autorizar'),
                    ),
                  ],
                ),
              ]),
            ],
            _gap,
            Text('Sucursales', style: bold(19)),
            for (final b in shops) ...[
              const SizedBox(height: 10),
              _panel([
                Text(b['name'], style: bold(17)),
                _item("${b['sales']} ventas", money(b['total'])),
                if (revenue > 0)
                  Padding(
                    padding: const EdgeInsets.only(top: 4, bottom: 10),
                    child: LinearProgressIndicator(
                      value: b['total'] / revenue,
                      borderRadius: BorderRadius.circular(4),
                      minHeight: 7,
                      backgroundColor: const Color(0xffe7edff),
                      semanticsLabel: 'Proporción de las ventas de hoy',
                    ),
                  ),
                Text("Cajas abiertas · ${b['open']}", style: _subtle),
                if (b['low'] > 0)
                  Text(
                    "${b['low']} productos con stock bajo",
                    style: bold(14, orange),
                  ),
                if (b['expiring'] > 0)
                  Text(
                    "Alertas de caducidad · ${b['expiring']}",
                    style: bold(14, orange),
                  ),
                if (b['overdue'] > 0)
                  Text(
                    "Apartados vencidos · ${b['overdue']}",
                    style: bold(14, orange),
                  ),
                if (b['losses'] > 0)
                  Text(
                    "Mermas de hoy · ${money(b['losses'])}",
                    style: bold(14, orange),
                  ),
                if (b['differences'])
                  Text(
                    'Diferencias en la última conciliación',
                    style: bold(14, orange),
                  ),
              ]),
            ],
            _gap,
            if (db.approvals.any((r) => r['status'] != 'Pendiente')) ...[
              Text('Solicitudes recientes', style: bold(18)),
              for (final r
                  in db.approvals
                      .where((r) => r['status'] != 'Pendiente')
                      .take(12))
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text("Ticket #${r['ticket']} · ${r['status']}"),
                  subtitle: Text(
                    "${r['shop']} · ${r['actor']} · ${date(r['at'])}",
                  ),
                ),
            ],
            const Text(
              'Simulación local con los datos de este dispositivo.',
              style: _subtle,
            ),
          ],
        ),
      ),
    );
  }
}
