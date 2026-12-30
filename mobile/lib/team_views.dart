part of 'business_views.dart';

Future<void> _chooseOperator(
  BuildContext context,
  Store db,
  VoidCallback save,
) async {
  final current = db.operatorProfile;
  final blocked = db.cart.isNotEmpty
      ? 'Pausa o termina la venta para cambiar de operador.'
      : db.wallet != null
      ? 'Desvincula la Wallet para cambiar de operador.'
      : null;
  final selected = await showSheetForm<int>(
    context,
    title: 'Cambiar operador',
    builder: (ctx, _) => [
      if (blocked != null)
        Text(blocked, style: context.alertText)
      else
        Text('Perfiles de prueba en este dispositivo.', style: context.note),
      _gap,
      for (final p in db.team.where((p) => p['active']))
        ListTile(
          enabled: blocked == null || p == current,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
          selected: p == current,
          selectedTileColor: context.pale,
          title: Text(p['name'], style: bold(16)),
          subtitle: Text(p['role'], style: context.note),
          trailing: p == current ? const Icon(Icons.check_circle) : null,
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

class _Grants extends StatelessWidget {
  final String role;
  final Set<String> grants;
  final ValueChanged<Set<String>> onChanged;
  final bool connected;
  const _Grants(
    this.role,
    this.grants,
    this.onChanged, {
    this.connected = false,
  });

  @override
  Widget build(BuildContext context) {
    if (role == 'owner') {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Text(
          'El propietario tiene acceso completo a todas las sucursales y al equipo.',
          style: context.alertText,
        ),
      );
    }
    final defaults = staffPermissions(role);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Divider(height: 28),
        Text('Permisos de esta cuenta', style: bold(18)),
        const SizedBox(height: 4),
        Text(
          role == 'cashier' ? 'El cajero siempre ve solo sus propias ventas.' : 'Los informes de la sucursal requieren acceso a costos y a ventas de otros empleados.',
          style: context.note,
        ),
        for (final entry in permissionNames.entries)
          if ((entry.key != 'branchSales' || role == 'manager') &&
              (entry.key != 'credit' || connected)) ...[
            if (entry.key == 'prices' ||
                (role == 'manager'
                    ? entry.key == 'branchSales'
                    : entry.key == 'finance'))
              const Divider(),
            CheckboxListTile(
              key: ValueKey(entry.key),
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              value: grants.contains(entry.key),
              title: Text(entry.value),
              subtitle: entry.key == 'credit'
                  ? Text(
                      grants.contains('sell')
                          ? 'Permite consultar las cuentas de esta sucursal.'
                          : 'Solo consulta. Para fiar y abonar también necesita vender.',
                    )
                  : !grants.contains('sell') &&
                        const {'discounts', 'refunds'}.contains(entry.key)
                  ? const Text('Requiere permiso de venta')
                  : null,
              onChanged: (checked) {
                final updated = {...grants};
                if (checked == true) {
                  updated.add(entry.key);
                } else {
                  updated.remove(entry.key);
                }
                onChanged(updated);
              },
            ),
          ],
        TextButton(
          onPressed:
              grants.length == defaults.length && grants.containsAll(defaults)
              ? null
              : () => onChanged(defaults),
          child: const Text('Restablecer permisos del rol'),
        ),
      ],
    );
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
    var grants = staffPermissions(roleId(role), employee?['permissions']);
    String? error;
    final saved = await showSheetForm<bool>(
      context,
      title: employee == null ? 'Nuevo empleado' : 'Editar empleado',
      builder: (ctx, refresh) => [
        Form(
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
                onChanged: (v) {
                  if (v == null || v == role) return;
                  refresh(() {
                    role = v;
                    grants = staffPermissions(roleId(v));
                  });
                },
              ),
              _Grants(
                roleId(role),
                grants,
                (permissions) => refresh(() => grants = permissions),
              ),
              if (employee != null)
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Empleado activo'),
                  value: active,
                  onChanged: (v) => refresh(() => active = v),
                ),
              _gap,
              if (error != null) Text(error!, style: bold(14, context.warning)),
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
                      permissions: grants.toList(),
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
          Text(
            'El perfil principal y el operador en uso están protegidos. Para probar los permisos, cambia de operador en Más.',
            style: context.note,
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
                  if (db.pos == null)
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
                    style: context.note,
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
                  style: context.note,
                ),
                Text("${event['shop']} · ${event['box']}", style: context.note),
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
  Widget build(BuildContext context) => BranchReport<List<RecordMap>>(
    db,
    'overview',
    db.fullOwnerOverview,
    (shops, notice) => overview(shops, notice),
  );
  Widget overview(List<RecordMap>? confirmed, String? notice) {
    final shops = confirmed ?? db.ownerOverview();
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
              if (notice != null)
                Text(notice, style: bold(14, context.warning)),
              Text(
                widget.db.pos == null || confirmed != null
                    ? 'Ventas de hoy · Todas las sucursales'
                    : 'Ventas de hoy · ${widget.db.shop['name']}',
                style: context.note,
              ),
              Text(money(revenue), style: bold(30)),
              Text(
                '$count ventas · ${shops.length} sucursales',
                style: context.note,
              ),
            ]),
            _gap,
            Text('Autorizaciones (${pending.length})', style: bold(19)),
            if (pending.isEmpty)
              Text('Sin solicitudes pendientes.', style: context.note),
            for (final r in pending) ...[
              const SizedBox(height: 10),
              _panel([
                Text("Devolución o cambio · #${r['ticket']}", style: bold(16)),
                Text("${r['actor']} · ${r['shop']}"),
                Text("${r['box']} · ${date(r['at'])}", style: context.note),
                _item('Hasta', money(r['amount'])),
                Text(
                  'Válida para una operación en este ticket.',
                  style: context.note,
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
                      backgroundColor: context.pale,
                      semanticsLabel: 'Proporción de las ventas de hoy',
                    ),
                  ),
                Text("Cajas abiertas · ${b['open']}", style: context.note),
                if (b['low'] > 0)
                  Text(
                    "${b['low']} productos con stock bajo",
                    style: bold(14, context.warning),
                  ),
                if (b['expiring'] > 0)
                  Text(
                    "Alertas de caducidad · ${b['expiring']}",
                    style: bold(14, context.warning),
                  ),
                if (b['overdue'] > 0)
                  Text(
                    confirmed != null
                        ? "Apartados por vencer hoy o vencidos · ${b['overdue']}"
                        : "Apartados vencidos · ${b['overdue']}",
                    style: bold(14, context.warning),
                  ),
                if (confirmed != null) ...[
                  _item('Esta semana', money(b['week'])),
                  _item('Este mes', money(b['month'])),
                ],
                if ((b['losses'] ?? 0) > 0)
                  Text(
                    "Mermas de hoy · ${money(b['losses'])}",
                    style: bold(14, context.warning),
                  ),
                if (b['differences'] == true)
                  Text(
                    'Diferencias en la última conciliación',
                    style: bold(14, context.warning),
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
            if (db.pos == null)
              Text(
                'Simulación local con los datos de este dispositivo.',
                style: context.note,
              ),
          ],
        ),
      ),
    );
  }
}

// These administrative writes are deliberately online-only. Passwords never
// enter the branch cache, audit records, or the retry queue.
class _Accounts extends StatefulWidget {
  final Store db;
  const _Accounts(this.db);
  @override
  State<_Accounts> createState() => _AccountsState();
}

class _AccountsState extends State<_Accounts> {
  PosSync get pos => widget.db.pos!;
  List<RecordMap> staff = [];
  List<RecordMap> get branches => rows(pos.profile['branches']);
  bool busy = true;
  String? error;
  static const roles = {
    'cashier': cashierRole,
    'manager': managerRole,
    'owner': ownerRole,
  };
  @override
  void initState() {
    super.initState();
    refresh();
  }

  Future<void> refresh({String? path, RecordMap? body}) async {
    widget.db.requireOwner();
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (path != null) await pos.api.request(path, body);
      final response = await pos.api.request('me');
      final members = await pos.api.request('staff');
      pos.profile['branches'] = response['branches'];
      staff = rows(members['staff']);
    } on PosFailure catch (e) {
      error = e.toString();
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> edit({bool branch = false, RecordMap? item}) async {
    String name = item?['name'] ?? '', user = item?['login'] ?? '', pw = '';
    String role = item?['role'] ?? 'cashier',
        site = item?['branch'] ?? pos.api.branch!;
    bool active = item?['active'] ?? true;
    var grants = staffPermissions(role, item?['permissions']);
    final key = GlobalKey<FormState>();
    final result = await showSheetForm<bool>(
      context,
      title: branch ? 'Sucursal' : 'Cuenta de empleado',
      builder: (ctx, update) => [
        Form(
          key: key,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextFormField(
                initialValue: name,
                decoration: const InputDecoration(labelText: 'Nombre'),
                maxLength: 80,
                onChanged: (v) => name = v,
                validator: _required,
              ),
              if (!branch) ...[
                TextFormField(
                  initialValue: user,
                  decoration: const InputDecoration(labelText: 'Usuario'),
                  autocorrect: false,
                  maxLength: 64,
                  onChanged: (v) => user = v,
                  validator: (v) =>
                      RegExp(r'^[a-zA-Z0-9@_.-]{3,64}$')
                          .hasMatch(v?.trim() ?? '')
                      ? null
                      : 'Usa entre 3 y 64 letras, números o @ _ . -',
                ),
                TextFormField(
                  decoration: InputDecoration(
                    labelText: item == null
                        ? 'Contraseña'
                        : 'Cambiar contraseña (opcional)',
                    helperText: 'Mínimo 15 caracteres',
                  ),
                  obscureText: true,
                  enableSuggestions: false,
                  autocorrect: false,
                  onChanged: (v) => pw = v,
                  validator: (v) =>
                      (item != null && pw.isEmpty) ||
                          pw.trim().runes.length >= 15
                      ? null
                      : 'Mínimo 15 caracteres',
                ),
                _gap,
                DropdownButtonFormField<String>(
                  initialValue: role,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Rol'),
                  items: [
                    for (final entry in roles.entries)
                      DropdownMenuItem(
                        value: entry.key,
                        child: Text(entry.value),
                      ),
                  ],
                  onChanged: (v) {
                    if (v == null || v == role) return;
                    update(() {
                      role = v;
                      grants = staffPermissions(v);
                    });
                  },
                ),
                _gap,
                DropdownButtonFormField<String>(
                  initialValue: site,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Sucursal'),
                  items: [
                    for (final b in branches)
                      DropdownMenuItem<String>(
                        value: b['id'],
                        child: Text(b['name']),
                      ),
                  ],
                  onChanged: (v) => site = v!,
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Cuenta activa'),
                  value: active,
                  onChanged: (v) => update(() => active = v),
                ),
                _Grants(
                  role,
                  grants,
                  (permissions) => update(() => grants = permissions),
                  connected: true,
                ),
                if (item != null)
                  Text(
                    'Al guardar se cerrarán las sesiones de esta cuenta.',
                    style: context.alertText,
                  ),
              ],
            ],
          ),
        ),
        _gap,
        FilledButton(
          onPressed: () {
            if (key.currentState!.validate()) Navigator.pop(ctx, true);
          },
          child: const Text('Guardar en Cobrario'),
        ),
      ],
    );
    if (!mounted || result != true) return;
    await refresh(
      path: branch ? 'branches' : 'staff',
      body: {
        if (item != null) ...{'id': item['id'], 'version': item['version']},
        'name': name.trim(),
        if (!branch) ...{
          'login': user.trim(),
          'role': role,
          if (role != 'owner') 'permissions': grants.toList(),
          'branch': site,
          'active': active,
          if (pw.isNotEmpty) 'password': pw,
        },
      },
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Equipo y permisos'),
      actions: [
        IconButton(
          tooltip: 'Actualizar',
          onPressed: busy ? null : () => refresh(),
          icon: const Icon(Icons.refresh),
        ),
      ],
    ),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (busy) const LinearProgressIndicator(),
        if (error != null) Text(error!, style: bold(14, context.warning)),
        Text('Sucursales', style: bold(18)),
        for (final b in branches)
          ListTile(
            title: Text(b['name']),
            trailing: const Icon(Icons.edit_outlined),
            onTap: busy ? null : () => edit(branch: true, item: b),
          ),
        OutlinedButton(
          onPressed: busy ? null : () => edit(branch: true),
          child: const Text('Agregar sucursal'),
        ),
        _gap,
        Text('Personal', style: bold(18)),
        for (final p in staff)
          ListTile(
            title: Text(p['name']),
            subtitle: Text(
              "${p['login']} · ${roles[p['role']]}${p['active'] ? '' : ' · Inactiva'}",
            ),
            onTap: busy || p['id'] == pos.profile['scope']['user']
                ? null
                : () => edit(item: p),
          ),
        FilledButton(
          onPressed: busy ? null : () => edit(),
          child: const Text('Agregar empleado'),
        ),
      ],
    ),
  );
}
