part of 'store.dart';

// Normalize server calendar dates, register names and cents once, on read.
// The demo constructor and its seeded catalog never run in a POS session.
extension on PosSync {
  RecordMap _snapshot(RecordMap data) {
    final RecordMap branch = data['branch'];
    if (branch['remoteId'] != api.branch) throw const PosFailure(403);
    final name = branch['name'];
    final scope = profile['scope'];
    final role = switch (scope['role']) {
      'owner' => ownerRole,
      'manager' => managerRole,
      _ => cashierRole,
    };
    final boxes = rows(branch['boxes']);
    final tills = [for (final b in boxes) b['name'] as String];
    if (tills.isEmpty) throw const PosFailure(502);
    int index(String name) => tills.indexOf(name);
    int date(dynamic raw) =>
        raw is int ? raw : DateTime.parse(raw).millisecondsSinceEpoch;
    List<RecordMap> list(String key) => rows(branch[key] ?? []);
    final lots = [
      for (final l in list('lots'))
        <String, dynamic>{
          ...l,
          'product': l['productId'],
          'expires': date(l['expiry']),
        },
    ];
    final expiries = {for (final l in lots) l['id']: l['expires']};
    final policies = {for (final p in list('policies')) p['productId']: p};
    final products = list('products');
    for (final p in products) {
      final policy = policies[p['id']];
      if (policy != null && policy['days'] > 0) {
        p['warrantyDays'] = policy['days'];
        p['warrantyTerms'] = policy['terms'];
      }
    }
    void lines(RecordMap doc) {
      for (final l in rows(doc['lines'])) {
        l['total'] ??= lineAmount(l, l['qty'], l['price'] ?? l['cost']);
        for (final a in rows(l['allocations'] ?? [])) {
          a['lot'] = a['id'];
          a['expires'] = expiries[a['id']] ?? date(a['expiry']);
        }
      }
    }

    bool visible(RecordMap doc) =>
        permissions.contains('branchSales') || doc['sellerId'] == scope['user'];
    final sales = list('sales').where(visible).toList();
    final paused = list('paused').where(visible).toList();
    final tickets = {for (final t in sales) t['id']: t};
    final refunds = <String, dynamic>{};
    for (final s in sales) {
      s['box'] = index(s['box']);
      lines(s);
      final events = rows(
        s.remove('refunds') ?? branch['refunds']?[s['id'].toString()] ?? [],
      );
      for (final e in events) {
        lines(e);
      }
      refunds[s['id'].toString()] = events;
    }
    final rule = branch['rewardRule'] ?? {};
    final op = branch['operations'] ?? {};
    final counts = list('stocktake');
    final advances = <RecordMap>[];
    for (final doc in [
      ...list('quotes'),
      ...list('layaways'),
      ...paused,
      ...rows(op['orders'] ?? []),
      ...list('customerOrders'),
    ]) {
      lines(doc);
      doc['total'] ??= total(rows(doc['lines']));
    }
    for (final doc in list('quotes')) {
      doc['shop'] ??= name;
    }
    for (final doc in list('layaways')) {
      doc['due'] = date(doc['due']);
      final payments = rows(doc['payments']);
      for (final (i, payment) in payments.indexed) {
        if (i == payments.length - 1 && doc['status'] == 'Liquidado') continue;
        advances.add({
          'at': payment['at'],
          'box': index(payment['box']),
          'total': payment['amount'],
          'label': payment['amount'] < 0
              ? 'Reembolso de apartado'
              : i == 0
              ? 'Anticipo'
              : 'Abono',
          'layawayId': doc['id'],
        });
      }
    }
    final shop = <String, dynamic>{
      'name': name,
      if (branch['shared'] is bool) 'shared': branch['shared'],
      if (branch['continuity'] == true) 'continuity': true,
      if (branch['retail'] == true) 'retail': true,
      if (branch['providers'] == true) 'providers': true,
      'lanActive': branch['lanActive'] == true,
      'tills': tills,
      'open': [for (final box in boxes) box['open']],
      'shifts': <String, dynamic>{
        for (final box in boxes)
          if (box['open'] == true && box['shiftId'] is String)
            box['name']: box['shiftId'],
      },
      'items': products.where((p) => p['archived'] != true).toList(),
      'archived': products.where((p) => p['archived'] == true).toList(),
      'sales': sales,
      'references': {for (final t in sales) t['id'].toString(): t['ref']},
      'returns': [
        for (final t in sales)
          if (t['returned'] != null && t['returned'] != false) t['id'],
      ],
      'refunds': refunds,
      'lots': lots,
      'paused': paused,
      'layaways': list('layaways'),
      'advances': advances,
      'favorites': branch['favorites'] ?? <int>[],
      'quotes': list('quotes'),
      'storefront': <String, dynamic>{
        'name': name,
        'open': false,
        'pickup': 'Mostrador principal',
        'version': 0,
        'hidden': <int>[],
        ...?branch['storefront'],
      },
      'pickups': list('customerOrders'),
      'suppliers': rows(op['suppliers'] ?? []),
      'orders': rows(op['orders'] ?? []),
      'expenses': [
        for (final v in rows(op['expenses'] ?? []))
          <String, dynamic>{...v, 'total': v['amount']},
      ],
      'reviews': [
        for (final r in rows(op['reviews'] ?? []))
          <String, dynamic>{
            ...r,
            'day': date(r['date']),
            'box': tills.contains(r['box']) ? index(r['box']) : null,
          },
      ],
      'changes': [
        for (final m in list('changes'))
          <String, dynamic>{...m, 'delta': m['qty']},
      ],
      'losses': [
        for (final l in list('waste'))
          <String, dynamic>{
            ...l,
            'product': l['productId'],
            'total': lineAmount(l, l['qty'], l['cost'] ?? 0),
          },
      ],
      'promotions': [
        for (final p in list('promotions'))
          <String, dynamic>{
            ...p,
            'product': p['productId'],
            'enabled': p['active'],
            'from': date(p['start']),
            'until': date(p['end']),
          },
      ],
      'rewards': <String, dynamic>{
        'enabled': rule['active'] ?? false,
        'step': rule['step'] ?? 1000,
        'threshold': rule['threshold'] ?? 10,
        'product': rule['gift'],
        'version': rule['version'] ?? 'legacy',
      },
      'redemptions': [
        for (final g in list('gifts'))
          <String, dynamic>{...g, 'box': g['box'] ?? name},
      ],
      'claims': [
        for (final c in list('claims'))
          if (permissions.contains('branchSales') ||
              tickets.containsKey(c['ticket']))
            <String, dynamic>{
              ...c,
              'product': c['productId'],
              'status': switch (c['status']) {
                'En revisión' => 'Abierta',
                'Aceptada' => 'Resuelta',
                'Producto devuelto' => 'Devuelto',
                _ => c['status'],
              },
            },
      ],
      'invoices': [
        for (final i in list('invoices'))
          if (tickets.containsKey(i['ticket']))
            <String, dynamic>{
              ...i,
              'folio': 'DEMO-${i['id']}',
              'shop': name,
              'lines': tickets[i['ticket']]!['lines'],
              'method': tickets[i['ticket']]!['method'],
            },
      ],
      if (counts.isNotEmpty)
        'stocktake': <String, dynamic>{
          'id': 1,
          'at': DateTime.now().millisecondsSinceEpoch,
          'actor': 'Sucursal',
          'lines': [
            for (final c in counts)
              <String, dynamic>{...c, 'stock': c['expected']},
          ],
        },
    };
    return {
      'grants': permissions.toList(),
      'queue': <RecordMap>[],
      'bindings': <String, dynamic>{},
      'branch': 0,
      'box': 0,
      'shops': [shop],
      'cursor': data['cursor'],
      'truncated': data['truncated'] ?? [],
      'operatorId': scope['user'],
      'team': <RecordMap>[
        {
          'id': scope['user'],
          'active': true,
          'role': role,
          'name': profile['name'],
        },
      ],
      'approvals': [
        for (final r in rows(data['requests'] ?? []))
          if (scope['role'] == 'owner' ||
              r['actorId'] == scope['user'] && tickets.containsKey(r['ticket']))
            <String, dynamic>{
              ...r,
              'shop': name,
              'branch': 0,
              'amount':
                  (tickets[r['ticket']]?['total'] ?? 0) -
                  total(rows(refunds[r['ticket'].toString()] ?? [])),
            },
      ],
      'audit': [
        for (final e in rows(data['audit'] ?? []))
          <String, dynamic>{
            ...e,
            'shop': name,
            'branch': 0,
            'role': e['role'] ?? '',
          },
      ],
    };
  }
}
