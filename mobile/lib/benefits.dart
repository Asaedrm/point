part of 'store.dart';

String _randomId() {
  final random = Random.secure();
  return List.generate(
    16,
    (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
  ).join();
}

DateTime warrantyEnd(RecordMap sale, RecordMap item) {
  final at = DateTime.fromMillisecondsSinceEpoch(sale['at']);
  return DateTime(at.year, at.month, at.day + (item['warrantyDays'] as int));
}

String warrantyDate(RecordMap sale, RecordMap item) =>
    DateFormat('dd/MM/yyyy').format(warrantyEnd(sale, item));

String warrantyDuration(RecordMap item) =>
    "${item['warrantyDays']} ${item['warrantyDays'] == 1 ? 'día' : 'días'}";

String rewardPoints(int n) => '$n ${n == 1 ? 'punto' : 'puntos'}';

int awardedPoints(RecordMap sale, int credited) {
  final int? step = sale['rewardStep'];
  return step == null || step <= 0 ? 0 : (sale['total'] - credited) ~/ step;
}

const warrantyReasons = [
  'Falla de funcionamiento',
  'Defecto de fabricación',
  'Piezas faltantes',
  'Daño al abrir el empaque',
];

// The POS only sees an anonymous, one-use delivery route. The actual balance
// comes from the Wallet fixture and is never saved in the register.
class RewardBalance {
  final String _token;
  final int _branch, points;
  bool _used = false;
  RewardBalance._(this._token, this._branch, this.points);
}

extension Benefits on Store {
  RecordMap get rewards => shop['rewards'] ??= <String, dynamic>{
    'enabled': true,
    'step': 1000,
    'threshold': 10,
    'product': products.where((p) => !measured(p)).firstOrNull?['id'],
  };
  RecordMap? get gift => products
      .where((p) => !measured(p) && p['id'] == rewards['product'])
      .firstOrNull;
  List<RecordMap> get redemptions =>
      rows(shop['redemptions'] ??= <RecordMap>[]);
  RecordMap? get pendingRedemption => shop['pendingRedemption'];
  List<RecordMap> get claims => rows(shop['claims'] ??= <RecordMap>[]);

  void configureRewards(bool enabled, int step, int threshold, RecordMap p) {
    requireManagement();
    if (pendingRedemption != null) {
      throw StateError('Primero confirma el canje pendiente.');
    }
    if (measured(p)) {
      throw StateError('Elige un regalo que se venda por pieza.');
    }
    if (step < 1 ||
        step > 99999999 ||
        threshold < 1 ||
        threshold > 999999 ||
        !products.contains(p) ||
        p['name'].length > 100) {
      throw StateError('Revisa el importe, los puntos y el producto.');
    }
    send('reward-rule', {
      'active': enabled,
      'step': step,
      'threshold': threshold,
      'gift': p['id'],
    });
    rewards.addAll({
      'enabled': enabled,
      'step': step,
      'threshold': threshold,
      'product': p['id'],
    });
    logAction(
      'Recompensas',
      enabled
          ? "${money(step)} por punto · ${p['name']} por ${rewardPoints(threshold)}"
          : 'Programa pausado',
    );
  }

  Future<void> _checkPending() async {
    if (pos != null && pos!.queue.isNotEmpty) {
      await pos!.sync();
      if (pos!.queue.isNotEmpty) {
        throw StateError(
          'Sincroniza los movimientos pendientes antes del canje.',
        );
      }
    }
    bool pending() =>
        rows(shop['sales']).any((s) => s['walletPending'] != null);
    if (pending()) await syncWallet();
    if (pending()) {
      throw StateError(
        'Hay tickets pendientes de enviar. Reintenta al recuperar la conexión con Wallet.',
      );
    }
  }

  Future<RewardBalance> rewardBalance(String value) async {
    final location = branch;
    if (!isWalletCode(value) && phoneKey(value).isEmpty) {
      throw StateError('Escanea el QR de Cobrario Wallet o revisa el celular.');
    }
    await _checkPending();
    final link = await resolveWallet(value.trim());
    final token = link?['token'];
    if (token is! String || token.isEmpty) {
      throw StateError('Wallet no encontrada.');
    }
    final data = await walletApi.post('balance', {'token': token});
    final points = data?['points'];
    if (points is! int || location != branch) {
      throw StateError('Vuelve a consultar el saldo de esta sucursal.');
    }
    return RewardBalance._(token, location, points);
  }

  // Persist one anonymous request before sending it. If the reply gets lost,
  // the same id must be retried, even after closing and reopening the app.
  Future<int> redeemReward([RewardBalance? balance]) async {
    if (_redeeming) throw StateError('Ya hay un canje en curso.');
    _redeeming = true;
    final current = shop;
    try {
      final existing = pendingRedemption;
      final product = gift;
      if (product == null || available(product) < 1) {
        throw StateError('El regalo no tiene unidades vigentes.');
      }
      if (available(product) <= (cart[product['id']] ?? 0)) {
        throw StateError('Termina o pausa la venta que usa estas unidades.');
      }
      if (product['name'].length > 100) {
        throw StateError(
          'El nombre del regalo no puede superar 100 caracteres.',
        );
      }
      if (existing == null) {
        if (!rewards['enabled'] ||
            balance == null ||
            balance._used ||
            balance._branch != branch) {
          throw StateError('Consulta el saldo antes de canjear.');
        }
        if (balance.points < rewards['threshold']) {
          throw StateError('Faltan puntos para este regalo.');
        }
        await _checkPending();
        if (current != shop) throw StateError('Cambió la sucursal.');
        balance._used = true;
        current['pendingRedemption'] = <String, dynamic>{
          'id': _randomId(),
          'token': balance._token,
          'product': product['name'],
          'points': rewards['threshold'],
          'shop': current['name'],
        };
        if (!await save()) {
          throw StateError('No se pudo guardar el intento de canje.');
        }
      } else if (balance != null) {
        throw StateError('Primero confirma el canje pendiente.');
      }
      final request = pendingRedemption!;
      if (pos != null && (!await pos!.persist() || pos!.queue.isNotEmpty)) {
        throw StateError(
          'Sincroniza los movimientos pendientes antes del canje.',
        );
      }
      final result = await walletApi.post('redeem', {...request});
      if (shop != current ||
          result?['ok'] is! bool ||
          result?['points'] is! int) {
        throw StateError(
          'Respuesta pendiente. Reintenta para verificar este canje.',
        );
      }
      if (result!['ok'] != true) {
        current.remove('pendingRedemption');
        await save();
        throw StateError(
          pos == null
              ? 'Saldo insuficiente. Consulta los puntos de nuevo.'
              : 'Canje rechazado. Actualiza los puntos y el stock.',
        );
      }
      if (available(product) < 1) {
        throw StateError('Revisa el stock antes de completar este canje.');
      }
      final before = jsonEncode(state);
      try {
        final receipt = <String, dynamic>{
          'id': request['id'],
          'at': DateTime.now().millisecondsSinceEpoch,
          'product': request['product'],
          'cost': product['cost'],
          'points': request['points'],
          'box': till,
        };
        _consume(line(product, 1), 'Canje de puntos · $till');
        redemptions.insert(0, receipt);
        logAction(
          'Canje de puntos',
          "${receipt['product']} · ${receipt['points']} pts.",
        );
        current.remove('pendingRedemption');
        if (!await save()) {
          throw StateError('No se pudo guardar el canje. Vuelve a intentarlo.');
        }
      } catch (_) {
        state
          ..clear()
          ..addAll(jsonDecode(before) as RecordMap);
        rethrow;
      }
      return result['points'];
    } finally {
      _redeeming = false;
    }
  }

  void configureWarranty(RecordMap p, int days, String terms) {
    requireManagement();
    terms = terms.trim();
    if (!products.contains(p) ||
        days < 0 ||
        days > 1095 ||
        days > 0 && (terms.isEmpty || terms.length > 160)) {
      throw StateError(
        'Indica de 1 a 1095 días y condiciones de hasta 160 caracteres.',
      );
    }
    send('policies', {
      'productId': p['id'],
      'days': days,
      if (days > 0) 'terms': terms,
    });
    if (days == 0) {
      p.remove('warrantyDays');
      p.remove('warrantyTerms');
    } else {
      p.addAll({'warrantyDays': days, 'warrantyTerms': terms});
    }
    logAction(
      'Garantía de producto',
      "${p['name']} · ${days == 0 ? 'Desactivada' : warrantyDuration(p)}",
    );
  }

  RecordMap? warrantyTicket(String raw) {
    final key = raw.trim().replaceFirst(RegExp(r'^#\s*'), '');
    if (RegExp(r'^\d+$').hasMatch(key)) {
      final id = int.tryParse(key);
      return history.where((s) => s['id'] == id).firstOrNull;
    }
    return lookupReceipt(key);
  }

  RecordMap? activeClaim(RecordMap ticket, RecordMap item) => claims
      .where(
        (c) =>
            c['ticket'] == ticket['id'] &&
            c['product'] == item['id'] &&
            c['status'] == 'Abierta',
      )
      .firstOrNull;

  String warrantyStatus(RecordMap ticket, RecordMap item) {
    if (item['warrantyDays'] == null) return 'Sin garantía';
    if (remaining(ticket, item) < 1) return 'Devuelto';
    if (activeClaim(ticket, item) != null) return 'En revisión';
    return warrantyEnd(ticket, item).isBefore(today()) ? 'Vencida' : 'Vigente';
  }

  void openClaim(RecordMap ticket, RecordMap item, String reason) {
    if (!history.contains(ticket) ||
        !rows(ticket['lines']).contains(item) ||
        !warrantyReasons.contains(reason) ||
        warrantyStatus(ticket, item) != 'Vigente') {
      throw StateError(
        'Verifica que la garantía esté vigente y selecciona el motivo.',
      );
    }
    claims.insert(0, <String, dynamic>{
      'id': nextId(claims.length + 1),
      'ticket': ticket['id'],
      'product': item['id'],
      'name': item['name'],
      'at': DateTime.now().millisecondsSinceEpoch,
      'reason': reason,
      'status': 'Abierta',
    });
    send('claims', {
      'ticket': ticket['id'],
      'productId': item['id'],
      'reason': switch (reason) {
        'Piezas faltantes' => 'Accesorio faltante',
        'Daño al abrir el empaque' => 'Producto dañado',
        _ => reason,
      },
    }, local: claims.first['id']);
    logAction(
      'Solicitud de garantía',
      "Ticket #${ticket['id']} · ${item['name']} · $reason",
    );
  }

  void resolveClaim(RecordMap claim, bool accepted) {
    requireManagement();
    if (!claims.contains(claim) || claim['status'] != 'Abierta') {
      throw StateError(
        'La solicitud ya se atendió o corresponde a otra sucursal.',
      );
    }
    send('claims', {'id': claim['id'], 'accept': accepted});
    claim['status'] = accepted ? 'Resuelta' : 'Rechazada';
    claim['closed'] = DateTime.now().millisecondsSinceEpoch;
    logAction(
      'Resolución de garantía',
      "G${claim['id']} · Ticket #${claim['ticket']} · ${claim['status']}",
    );
  }
}
