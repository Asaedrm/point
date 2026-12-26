import 'store.dart';

const ownerRole = 'Propietario',
    managerRole = 'Encargado',
    cashierRole = 'Cajero';
const staffRoles = [ownerRole, managerRole, cashierRole];

extension Team on Store {
  List<RecordMap> get team => rows(
    state['team'] ??= <RecordMap>[
      {'id': 1, 'name': 'Ana Martínez', 'role': ownerRole, 'active': true},
      {'id': 2, 'name': 'Omar Luna', 'role': managerRole, 'active': true},
      {'id': 3, 'name': 'Sofía Cruz', 'role': cashierRole, 'active': true},
    ],
  );
  RecordMap get operatorProfile {
    final profile = team
        .where((e) => e['id'] == (state['operatorId'] ?? 1) && e['active'])
        .firstOrNull;
    return profile ??
        team.firstWhere((e) => e['role'] == ownerRole && e['active']);
  }

  String get actor => operatorProfile['name'];
  String get role => operatorProfile['role'];
  bool get isOwner => role == ownerRole;
  bool get canManage => isOwner || role == managerRole;

  void requireManagement() {
    pos?.requireActive();
    if (!canManage) {
      throw StateError(
        'Solo el encargado o propietario puede hacer este cambio.',
      );
    }
  }

  void requireOwner() {
    pos?.requireActive();
    if (!isOwner) {
      throw StateError('Solo el propietario puede hacer este cambio.');
    }
  }

  List<RecordMap> get audit => rows(state['audit'] ??= <RecordMap>[]);
  void logAction(String action, String detail) {
    audit.insert(0, {
      'at': DateTime.now().millisecondsSinceEpoch,
      'actor': actor,
      'actorId': operatorProfile['id'],
      'role': role,
      'branch': branch,
      'shop': shop['name'],
      'box': till,
      'action': action,
      'detail': detail,
    });
  }

  void switchOperator(int id) {
    if (pos != null) throw StateError('Ingresa con tu propia cuenta.');
    final next = team.where((e) => e['id'] == id && e['active']).firstOrNull;
    if (next == null) throw StateError('Empleado inactivo o no disponible.');
    if (id == operatorProfile['id']) return;
    if (cart.isNotEmpty || wallet != null) {
      throw StateError(
        'Pausa o termina la venta antes de cambiar de operador.',
      );
    }
    final from = actor;
    state['operatorId'] = id;
    logAction('Cambio de operador', 'Antes · $from');
  }

  void saveEmployee(
    String name,
    String newRole, {
    RecordMap? employee,
    bool active = true,
  }) {
    requireOwner();
    if (pos != null) throw StateError('Usa la administración de usuarios.');
    name = name.trim().replaceAll(RegExp(r'\s+'), ' ');
    if (name.isEmpty || name.length > 60 || !staffRoles.contains(newRole)) {
      throw StateError('Revisa el nombre y el rol.');
    }
    if (team.any(
      (e) => e != employee && e['name'].toLowerCase() == name.toLowerCase(),
    )) {
      throw StateError('Ya existe un empleado con ese nombre.');
    }
    if (employee != null) {
      if (!team.contains(employee) ||
          employee == operatorProfile ||
          employee['id'] == 1) {
        throw StateError('El perfil principal y el activo están protegidos.');
      }
      if (employee['active'] != active || employee['role'] != newRole) {
        for (final r in approvals.where(
          (r) => r['actorId'] == employee['id'] && _usable(r),
        )) {
          r['status'] = 'Vencida';
        }
      }
    }
    final person = employee ?? <String, dynamic>{'id': team.length + 1};
    person.addAll({'name': name, 'role': newRole, 'active': active});
    if (employee == null) team.add(person);
    logAction(
      employee == null ? 'Alta de empleado' : 'Cambio de empleado',
      "$name · $newRole · ${active ? 'Activo' : 'Inactivo'}",
    );
  }

  List<RecordMap> get approvals => rows(state['approvals'] ??= <RecordMap>[]);
  bool _usable(RecordMap r) =>
      r['status'] == 'Pendiente' || r['status'] == 'Aprobada';
  bool _sameTicket(RecordMap r, RecordMap s) =>
      r['branch'] == branch && r['ticket'] == s['id'];

  RecordMap? approvalFor(RecordMap sale) => approvals
      .where(
        (r) => _sameTicket(r, sale) && r['actorId'] == operatorProfile['id'],
      )
      .firstOrNull;

  bool canRefund(RecordMap sale) {
    if (canManage) return true;
    final request = approvalFor(sale);
    return request != null &&
        request['status'] == 'Aprobada' &&
        (pos == null || request['box'] == till) &&
        request['amount'] == sale['total'] - credited(sale);
  }

  void requestRefund(RecordMap sale) {
    if (canManage || !history.contains(sale) || returned(sale)) {
      throw StateError('Este ticket no requiere autorización.');
    }
    final prior = approvalFor(sale);
    if (prior != null && _usable(prior)) return;
    final amount = sale['total'] - credited(sale);
    send('approvals', {
      'action': 'request',
      'ref': reference(sale),
      'box': till,
    });
    approvals.insert(0, {
      'at': DateTime.now().millisecondsSinceEpoch,
      'actorId': operatorProfile['id'],
      'actor': actor,
      'branch': branch,
      'shop': shop['name'],
      'box': till,
      'ticket': sale['id'],
      'amount': amount,
      'status': 'Pendiente',
    });
    logAction(
      'Solicitud de devolución',
      "Ticket #${sale['id']} · ${money(amount)}",
    );
  }

  void decideRefund(RecordMap request, bool approve) {
    requireOwner();
    if (!approvals.contains(request) || request['status'] != 'Pendiente') {
      throw StateError('La solicitud ya se resolvió.');
    }
    send('approvals', {
      'action': approve ? 'approve' : 'reject',
      'id': request['id'],
    });
    request['status'] = approve ? 'Aprobada' : 'Rechazada';
    request['resolvedBy'] = actor;
    request['resolvedAt'] = DateTime.now().millisecondsSinceEpoch;
    logAction(
      approve ? 'Devolución autorizada' : 'Devolución rechazada',
      "${request['shop']} · Ticket #${request['ticket']} · ${request['actor']}",
    );
  }

  // Once the ticket balance changes, every other request for that balance expires.
  void consumeRefund(RecordMap sale) {
    if (!canRefund(sale)) {
      throw StateError('Pide autorización para devolver este ticket.');
    }
    for (final r in approvals.where(
      (r) => _sameTicket(r, sale) && _usable(r),
    )) {
      r['status'] = !canManage && r['actorId'] == operatorProfile['id']
          ? 'Aplicada'
          : 'Vencida';
    }
  }

  List<RecordMap> ownerOverview() {
    requireOwner();
    final start = today().millisecondsSinceEpoch;
    final cutoff = afterDays(7).millisecondsSinceEpoch;
    final result = <RecordMap>[];
    for (final (i, b) in rows(state['shops']).indexed) {
      final tickets = [...rows(b['sales']), ...demo[i]];
      var net = 0, count = 0;
      for (final s in tickets) {
        if (s['at'] < start || (b['returns'] as List).contains(s['id'])) {
          continue;
        }
        final credit = total(rows(b['refunds']?[s['id'].toString()] ?? []));
        net += (s['total'] as int) - credit;
        count++;
      }
      final lots = rows(b['lots'] ?? [])
          .where((l) => l['qty'] > 0 && l['expires'] <= cutoff);
      final expired = <int, int>{};
      for (final l in lots.where((l) => l['expires'] < start)) {
        expired[l['product']] =
            (expired[l['product']] ?? 0) + (l['qty'] as int);
      }
      final lastReview = rows(b['reviews'] ?? [])
          .where((r) => r['day'] == start)
          .firstOrNull;
      result.add({
        'name': b['name'],
        'sales': count,
        'total': net,
        'low': rows(b['items'])
            .where((p) => p['stock'] - (expired[p['id']] ?? 0) <= p['min'])
            .length,
        'expiring': lots.length,
        'losses': total(rows(b['losses'] ?? []).where((e) => e['at'] >= start)),
        'overdue': rows(b['layaways'] ?? [])
            .where((e) => e['status'] == 'Activo' && e['due'] < start)
            .length,
        'open': (b['open'] as List).where((opened) => opened == true).length,
        'pending': approvals
            .where((r) => r['branch'] == i && r['status'] == 'Pendiente')
            .length,
        'differences':
            lastReview != null &&
            methods.any(
              (m) => lastReview['actual'][m] != lastReview['expected'][m],
            ),
      });
    }
    return result;
  }
}
