import 'dart:convert';

import 'store.dart';

const supportTopics = {
  'pos': 'Cobros y caja',
  'payments': 'Pagos y conciliación',
  'returns': 'Cambios y devoluciones',
  'stock': 'Inventario, conteo y lotes',
  'labels': 'Códigos y etiquetas',
  'bulk': 'Venta a granel',
  'purchases': 'Compras y reabastecimiento',
  'sales': 'Promociones, cotizaciones y apartados',
  'store': 'Tienda en línea',
  'orders': 'Pedidos y recogida',
  'wallet': 'Wallet y tickets',
  'benefits': 'Recompensas y garantías',
  'access': 'Acceso y seguridad',
  'staff': 'Equipo y permisos',
  'devices': 'Dispositivos',
  'sync': 'Sincronización',
  'reports': 'Informes',
  'plan': 'Suscripción',
  'other': 'Otro',
};

const supportStates = {
  'open': 'Por atender',
  'waiting': 'En espera de respuesta',
  'resolved': 'Resuelto',
};

typedef SupportCase = ({
  String id,
  String subject,
  String category,
  String branch,
  String state,
  int version,
  int updated,
  bool blocked,
  bool unread,
});

typedef SupportMessage = ({int seq, bool fromSupport, String text, int at});
typedef SupportInbox = ({
  List<SupportCase> cases,
  bool more,
  int unread,
  bool creationDisabled,
});
typedef SupportThread = ({
  SupportCase ticket,
  List<SupportMessage> messages,
  bool more,
});

final _caseId = RegExp(r'^[a-f0-9]{32}$');
final _sensitive = RegExp(
  r'[0-9](?:[-\s]*[0-9]){12}|[a-zA-Z0-9]{40}|[\x00-\x09\x0b-\x1f\x7f-\x9f]',
);

String? supportText(String? value, int min, int max) {
  final text = value?.trim() ?? '';
  if (text.runes.length < min || text.runes.length > max) {
    return 'Escribe entre $min y $max caracteres.';
  }
  if (_sensitive.hasMatch(text)) {
    return 'Quita números de tarjeta, claves o caracteres especiales.';
  }
  return null;
}

// Only the POS session can read merchant cases. Never write their contents or
// drafts to the offline replica, the sales outbox or device preferences.
class SupportDesk {
  final PosSync pos;
  SupportDesk(this.pos);

  bool get owner => pos.profile['scope']['role'] == 'owner';
  String get branch => pos.api.branch!;
  Map<String, String> get branches => {
    for (final b in rows(pos.profile['branches']))
      if (owner || b['id'] == branch) b['id']: b['name'],
  };

  Future<RecordMap> _call(String action, RecordMap body) async {
    if (pos.locked) throw const PosFailure(401);
    final data = await pos.api.request('support/$action', body);
    if (pos.locked) throw const PosFailure(401);
    return data;
  }

  SupportCase _ticket(RecordMap row) {
    // The server scopes employees by author. Reject operator/Wallet projections
    // as well as stale responses from a different tenant or employee branch.
    if (row['channel'] != 'merchant' ||
        row['tenant'] != pos.profile['scope']['tenant'] ||
        !owner && row['branchId'] != branch ||
        row.containsKey('routing')) {
      throw const PosFailure(403);
    }
    if (row['id'] is! String ||
        !_caseId.hasMatch(row['id']) ||
        row['version'] is! int ||
        row['version'] < 1 ||
        !supportStates.containsKey(row['state']) ||
        !supportTopics.containsKey(row['category']) ||
        !const ['normal', 'blocked'].contains(row['priority'])) {
      throw const PosFailure(502);
    }
    return (
      id: row['id'] as String,
      subject: row['subject'] as String,
      category: row['category'] as String,
      branch: row['branch'] as String,
      state: row['state'] as String,
      version: row['version'] as int,
      updated: row['updated'] as int,
      blocked: row['priority'] == 'blocked',
      unread: row['unread'] as bool,
    );
  }

  Future<SupportInbox> inbox({
    String state = '',
    String search = '',
    int offset = 0,
  }) async {
    final result = await _call('cases', {
      'search': search.trim(),
      'state': state,
      'offset': offset,
    });
    if (result.containsKey('counts')) throw const PosFailure(403);
    return (
      cases: rows(result['rows']).map(_ticket).toList(),
      unread: result['unread'] as int,
      more: result['more'] as bool,
      creationDisabled: result['creationDisabled'] == true,
    );
  }

  Future<SupportThread> thread(String id, {int before = 0}) async {
    if (!_caseId.hasMatch(id)) throw const PosFailure(404);
    final data = await _call('thread', {
      'id': id,
      'channel': 'merchant',
      'before': before,
    });
    final ticket = _ticket(data['case']);
    if (ticket.id != id) throw const PosFailure(403);
    final messages = <SupportMessage>[];
    for (final row in rows(data['messages'])) {
      if (!const ['support', 'merchant'].contains(row['sender'])) {
        throw const PosFailure(403);
      }
      final seq = row['seq'] as int;
      if (seq <= 0 ||
          before > 0 && seq >= before ||
          messages.isNotEmpty && messages.last.seq >= seq) {
        throw const PosFailure(502);
      }
      messages.add((
        seq: seq,
        fromSupport: row['sender'] == 'support',
        text: row['message'] as String,
        at: row['at'] as int,
      ));
    }
    if (messages.isEmpty) throw const PosFailure(502);
    return (ticket: ticket, messages: messages, more: data['more'] as bool);
  }

  // Keep the same request ID until a matching acknowledgement. Refreshing a
  // thread after a timeout can advance its version without changing the draft.
  String? _draft;
  String? _requestId;
  Future<String> _send(String action, RecordMap payload, {int? version}) async {
    final draft = jsonEncode(payload);
    if (draft != _draft) {
      _draft = draft;
      _requestId = newOrderId();
    }
    final result = await _call(action, {
      ...payload,
      'version': ?version,
      'requestId': _requestId,
    });
    final id = result['id'];
    if (id is! String ||
        !_caseId.hasMatch(id) ||
        payload['id'] != null && payload['id'] != id) {
      throw const PosFailure(502);
    }
    _draft = null;
    _requestId = null;
    return id;
  }

  Future<String> create({
    required String branchId,
    required String category,
    required String subject,
    required String message,
    required bool blocked,
  }) async {
    if (!branches.containsKey(branchId)) throw const PosFailure(403);
    if (!supportTopics.containsKey(category) ||
        supportText(subject, 4, 100) != null ||
        supportText(message, 8, 1600) != null) {
      throw const PosFailure(400);
    }
    return _send('create', {
      'branch': branchId,
      'category': category,
      'subject': subject.trim(),
      'message': message.trim(),
      'priority': blocked ? 'blocked' : 'normal',
    });
  }

  Future<String> reply(SupportCase ticket, String message) async {
    if (supportText(message, 2, 1600) != null) throw const PosFailure(400);
    return _send('reply', {
      'id': ticket.id,
      'channel': 'merchant',
      'message': message.trim(),
      'state': 'open',
      'internal': false,
    }, version: ticket.version);
  }
}
