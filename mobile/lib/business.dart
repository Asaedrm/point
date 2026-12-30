import 'store.dart';
import 'team.dart';

const expenseCategories = [
  'Servicios',
  'Transporte',
  'Renta',
  'Nómina',
  'Insumos',
  'Otros',
];

String _cleanName(String name) => name.trim().replaceAll(RegExp(r'\s+'), ' ');
String _supplierKey(String name) {
  var key = _cleanName(name).toLowerCase();
  const accents = {'á': 'a', 'é': 'e', 'í': 'i', 'ó': 'o', 'ú': 'u', 'ü': 'u'};
  for (final e in accents.entries) {
    key = key.replaceAll(e.key, e.value);
  }
  return key;
}

bool validSupplierPhone(String raw) {
  final phone = raw.trim();
  return phone.isEmpty ||
      (RegExp(r'^\+?[\d ().-]+$').hasMatch(phone) &&
          RegExp(r'^\d{7,15}$').hasMatch(phone.replaceAll(RegExp(r'\D'), '')));
}

class Profit {
  final int sales, costs, shrinkage, rewardsCost;
  final List<RecordMap> expenses;
  final int? _spending;
  Profit(
    this.sales,
    this.costs,
    this.expenses,
    this.shrinkage,
    this.rewardsCost, {
    this._spending,
  });
  int get spent => _spending ?? total(expenses);
  int get net => sales - costs - spent - shrinkage - rewardsCost;
}

RecordMap purchaseLine(RecordMap product, int qty, int cost) => {
  'id': product['id'],
  'name': product['name'],
  'cost': cost,
  'qty': qty,
  'unit': ?product['unit'],
  'total': lineAmount(product, qty, cost),
};

String tillName(int? box) =>
    box == null ? 'Todas las cajas' : 'Caja 0${box + 1}';

// A snapshot only contains a bounded history. Cash reconciliation accepts
// only the exact server ledger for the selected day, account and register.
class ReviewedPayments {
  final PosSync _pos;
  final String? _till;
  final DateTime date;
  final Map<String, int> expected;
  ReviewedPayments._(this._pos, this._till, this.date, Map<String, int> amounts)
    : expected = Map.unmodifiable(amounts);
}

class SalesDashboard {
  final DateTime date;
  final int total, count, week, month;
  final List<int> daily;
  final List<RecordMap> leaders;
  final List<RecordMap> payments;
  SalesDashboard._(RecordMap response)
    : date = DateTime.parse(response['date']),
      total = response['total'],
      count = response['count'],
      week = response['stats']['week']['value'],
      month = response['stats']['month']['value'],
      daily = [for (final p in rows(response['points'])) p['now'] as int],
      payments = rows(response['payments'] ?? []),
      leaders = rows(response['leaders']) {
    if (daily.length != 7 ||
        daily.last != total ||
        count < 0 ||
        daily.any((v) => v < 0) ||
        leaders.any(
          (p) => p['id'] is! int || p['qty'] is! int || p['name'] is! String,
        )) {
      throw const PosFailure(502);
    }
  }
}

// Branch data is stored alongside the existing stock movements and sales.
extension Business on Store {
  bool truncated(Iterable<String> keys) =>
      (state['truncated'] as List? ?? const []).any(keys.contains);

  Future<RecordMap> _ledger(String path) async {
    requireReports();
    if (pos == null || pos!.pending != 0 || pos!.storageFailed) {
      throw StateError(
        'Sincroniza todos los movimientos antes de consultar el total.',
      );
    }
    final original = shop;
    final data = await pos!.api.request(path);
    if (!identical(shop, original)) throw const PosFailure(409);
    requireReports();
    if (pos!.pending != 0 || pos!.storageFailed) throw const PosFailure(409);
    return data;
  }

  Future<RecordMap> forecastReport(int days) {
    requirePermission('inventory');
    if (![7, 14, 30].contains(days)) throw StateError('Revisa el plazo.');
    return _ledger('forecast?days=$days');
  }

  Future<List<RecordMap>> fullOwnerOverview() async {
    requireOwner();
    final data = await _ledger('overview');
    requireOwner();
    final result = rows(data['branches']);
    final seen = <String>{};
    for (final b in result) {
      if (b['id'] is! String ||
          !seen.add(b['id']) ||
          b['name'] is! String ||
          [
            'total',
            'week',
            'month',
            'count',
            'open',
            'expired',
            'expiring',
            'low',
            'due',
          ].any((k) => b[k] is! int || b[k] < 0)) {
        throw const PosFailure(502);
      }
    }
    if (!seen.contains(pos!.api.branch)) throw const PosFailure(502);
    for (final field in ['total', 'count', 'week', 'month', 'open']) {
      if (result.fold<int>(0, (sum, b) => sum + (b[field] as int)) !=
          data[field]) {
        throw const PosFailure(502);
      }
    }
    return [
      for (final b in result)
        {
          ...b,
          'sales': b['count'],
          'expiring': b['expired'] + b['expiring'],
          'overdue': b['due'],
        },
    ];
  }

  Future<SalesDashboard> salesDashboard() async =>
      SalesDashboard._(await _ledger('insights?kind=dashboard&days=7'));

  Future<Profit> fullProfit({bool month = false}) async {
    final response = await _ledger(
      'insights?kind=finance&period=${month ? 'month' : 'today'}',
    );
    final from = DateTime.parse(response['from']);
    final to = DateTime.parse(response['to']);
    if (from != (month ? DateTime(to.year, to.month) : to)) {
      throw const PosFailure(502);
    }
    final details = profitBetween(
      from,
      DateTime(to.year, to.month, to.day + 1),
    );
    return Profit(
      response['revenue'],
      response['cost'],
      details.expenses,
      response['waste'],
      response['rewards'],
      spending: response['spending'] as int,
    );
  }

  Future<ReviewedPayments> reviewPayments(DateTime? day, int? box) async {
    final name = box == null ? null : tillAt(box);
    final query = Uri(
      queryParameters: {if (day != null) 'date': posDate(day), 'box': ?name},
    ).query;
    final result = await _ledger(
      query.isEmpty ? 'reconcile' : 'reconcile?$query',
    );
    final date = DateTime.parse(result['date']);
    final amounts = result['expected'];
    if (day != null && posDate(day) != result['date'] ||
        result['box'] != (name ?? '') ||
        amounts is! RecordMap ||
        amounts.length != methods.length ||
        methods.any((m) => amounts[m] is! int)) {
      throw const PosFailure(502);
    }
    return ReviewedPayments._(pos!, name, date, Map<String, int>.from(amounts));
  }

  List<RecordMap> get suppliers => rows(
    shop['suppliers'] ??= <RecordMap>[
      {'name': 'Distribuidora Centro', 'phone': ''},
      {'name': 'Lácteos del Valle', 'phone': ''},
    ],
  );

  List<RecordMap> get orders => rows(
    shop['orders'] ??= <RecordMap>[
      if (catalog.any((p) => p['id'] == 2))
        {
          'id': 1001,
          'supplier': 'Lácteos del Valle',
          'at': state['anchor'],
          'status': 'Pendiente',
          'lines': [
            purchaseLine(catalog.firstWhere((p) => p['id'] == 2), 24, 1995),
          ],
        },
    ],
  );
  List<RecordMap> get expenses => rows(
    shop['expenses'] ??= <RecordMap>[
      {
        'at': state['anchor'],
        'category': 'Servicios',
        'concept': 'Servicio de internet',
        'total': 45000,
      },
      {
        'at': state['anchor'],
        'category': 'Transporte',
        'concept': 'Flete de mercancía',
        'total': 18000,
      },
    ],
  );
  List<RecordMap> get reviews => rows(shop['reviews'] ??= <RecordMap>[]);

  bool hasSupplier(String name) =>
      suppliers.any((s) => _supplierKey(s['name']) == _supplierKey(name));

  String addSupplier(String name, String phone) {
    requirePermission('finance');
    name = _cleanName(name);
    if (name.isEmpty ||
        name.length > 80 ||
        hasSupplier(name) ||
        !validSupplierPhone(phone)) {
      throw StateError('Revisa el nombre del proveedor');
    }
    suppliers.insert(0, {
      if (pos != null) 'id': pos!.localId(),
      'name': name,
      'phone': phone.trim(),
    });
    send('suppliers', {
      'name': name,
      'phone': phone.trim(),
    }, local: suppliers.first['id']);
    logAction('Alta de proveedor', name);
    return name;
  }

  void placeOrder(String supplier, List<RecordMap> items) {
    requirePermission('finance');
    if (!hasSupplier(supplier) || items.isEmpty) {
      throw StateError('Elige proveedor y productos');
    }
    final lines = <RecordMap>[];
    final seen = <int>{};
    for (final item in items) {
      final int id = item['id'], cost = item['cost'], qty = item['qty'];
      if (!seen.add(id) ||
          qty < 1 ||
          qty > 999999 ||
          cost < 1 ||
          cost > 9999999999) {
        throw StateError('Revisa la cantidad y el costo de cada producto');
      }
      lines.add(purchaseLine(find(id), qty, cost));
    }
    orders.insert(0, {
      'id': nextId(orders.length + 1001),
      'at': DateTime.now().millisecondsSinceEpoch,
      'supplier': supplier,
      'status': 'Pendiente',
      'lines': lines,
    });
    send('purchases', {
      'supplierId': suppliers.firstWhere(
        (s) => _supplierKey(s['name']) == _supplierKey(supplier),
      )['id'],
      'lines': [
        for (final l in lines)
          <String, dynamic>{
            'id': l['id'],
            'qty': l['qty'],
            'cost': l['cost'],
            'unit': ?l['unit'],
          },
      ],
    }, local: orders.first['id']);
    logAction(
      'Pedido creado',
      "#${orders.first['id']} · $supplier · ${money(total(lines))}",
    );
  }

  void closeOrder(RecordMap order, {required bool receive}) {
    requirePermission('finance');
    if (!orders.contains(order) || order['status'] != 'Pendiente') {
      throw StateError('El pedido ya no está pendiente en esta sucursal');
    }
    if (receive) {
      final items = rows(order['lines']);
      // Resolve and validate every line before touching inventory.
      final products = [for (final l in items) find(l['id'])];
      for (final (i, p) in products.indexed) {
        if (p['unit'] != items[i]['unit'] ||
            p['stock'] + items[i]['qty'] >
                (pos != null || measured(p) ? 999999 : 999999999)) {
          throw StateError('La cantidad excede la capacidad del inventario');
        }
      }
      for (final (i, p) in products.indexed) {
        change(
          p,
          items[i]['qty'],
          "Compra #${order['id']} · ${order['supplier']}",
        );
        p['cost'] = items[i]['cost'];
      }
    }
    send('purchases', {
      'id': order['id'],
      'action': receive ? 'receive' : 'cancel',
    });
    order['status'] = receive ? 'Recibido' : 'Cancelado';
    order['closed'] = DateTime.now().millisecondsSinceEpoch;
    logAction(
      receive ? 'Pedido recibido' : 'Pedido cancelado',
      "#${order['id']} · ${order['supplier']}",
    );
  }

  void addExpense(String category, String concept, int amount) {
    requirePermission('finance');
    if (!expenseCategories.contains(category) ||
        concept.trim().isEmpty ||
        amount < 1) {
      throw StateError('Revisa el gasto');
    }
    expenses.insert(0, {
      'at': DateTime.now().millisecondsSinceEpoch,
      'category': category,
      'concept': concept.trim(),
      'total': amount,
    });
    send('expenses', {
      'category': category,
      'concept': concept.trim(),
      'amount': amount,
    });
    logAction('Gasto registrado', "$category · ${money(amount)}");
  }

  Profit profit({bool month = false}) {
    final now = today();
    final start = month ? DateTime(now.year, now.month) : now;
    return profitBetween(start, afterDays(1));
  }

  Profit profitBetween(DateTime start, DateTime end) {
    requirePermission('finance');
    bool inRange(RecordMap item) =>
        item['at'] >= start.millisecondsSinceEpoch &&
        item['at'] < end.millisecondsSinceEpoch;
    final spending = expenses.where(inRange).toList();
    if (!canReport) return Profit(0, 0, spending, 0, 0);
    final baseline = {for (final p in products) p['id']: p['cost']};
    var sales = 0, costs = 0;
    for (final s in history.where(inRange)) {
      if (returned(s)) continue;
      sales += (s['total'] as int) - credited(s);
      for (final l in rows(s['lines'])) {
        // Older demo receipts did not include a cost snapshot.
        final int cost = l['cost'] ?? baseline[l['id']] ?? 0;
        costs += lineAmount({'unit': ?l['unit']}, remaining(s, l), cost);
      }
    }
    return Profit(
      sales,
      costs,
      spending,
      total(losses.where(inRange)),
      redemptions
          .where(inRange)
          .fold<int>(0, (n, e) => n + (e['cost'] as int? ?? 0)),
    );
  }

  // Reconciliation follows actual cash flow, even when the return is made
  // at another register or after the day of the original purchase.
  Map<String, int> expectedPayments(DateTime date, int? box) {
    requireReports();
    if (pos != null) {
      throw StateError(
        'Consulta los importes completos de la sucursal antes de conciliar.',
      );
    }
    final start = today(date).millisecondsSinceEpoch;
    final end = DateTime(
      date.year,
      date.month,
      date.day + 1,
    ).millisecondsSinceEpoch;
    final result = {for (final m in methods) m: 0};
    bool inDay(int at) => at >= start && at < end;
    void apply(Map<String, int> amounts, int sign) {
      for (final entry in amounts.entries) {
        result[entry.key] = (result[entry.key] ?? 0) + sign * entry.value;
      }
    }

    for (final movement in advances) {
      if (inDay(movement['at']) && (box == null || movement['box'] == box)) {
        result['Efectivo'] = result['Efectivo']! + (movement['total'] as int);
      }
    }
    for (final sale in history) {
      if (inDay(sale['at']) && (box == null || sale['box'] == box)) {
        apply(paymentsOf(sale), 1);
        result['Efectivo'] =
            result['Efectivo']! - (sale['deposit'] as int? ?? 0);
      }
      for (final refund in refunds(sale)) {
        if (inDay(refund['at']) &&
            (box == null || refund['box'] == tillAt(box))) {
          apply(paymentsOf(refund, fallback: sale['method']), -1);
        }
      }
    }
    return result;
  }

  // The same sample bank movement is missing across all views of the day.
  // A manual count alone never acknowledges a deposit in the demo report.
  RecordMap? demoDeposit(DateTime day, int? box) {
    requireReports();
    final start = today(day).millisecondsSinceEpoch;
    final end = DateTime(
      day.year,
      day.month,
      day.day + 1,
    ).millisecondsSinceEpoch;
    final ticket = demo[branch]
        .where(
          (s) =>
              s['at'] >= start &&
              s['at'] < end &&
              s['method'] == 'Tarjeta' &&
              !returned(s) &&
              refunds(s).isEmpty,
        )
        .firstOrNull;
    if (ticket == null || (box != null && ticket['box'] != box)) return null;
    return {
      'id': ticket['id'],
      'box': ticket['box'],
      'amount': paymentsOf(ticket)['Tarjeta']!,
      'settled': reviews.any(
        (r) => r['reported'] == ticket['id'] && r['settled'] == true,
      ),
    };
  }

  void reconcile(
    DateTime date,
    int? box,
    Map<String, int> actual, {
    bool imported = false,
    ReviewedPayments? reviewed,
  }) {
    requireReports();
    if (pos == null && today(date).isAfter(today()) ||
        box != null && (box < 0 || box >= shop['open'].length)) {
      throw StateError('Revisa el día y la caja');
    }
    if (!methods.every(actual.containsKey) || actual.length != methods.length) {
      throw StateError('Captura los importes de todos los métodos');
    }
    if (pos != null &&
        (imported ||
            reviewed == null ||
            reviewed._pos != pos ||
            reviewed._till != (box == null ? null : tillAt(box)) ||
            reviewed.date != today(date) ||
            pos!.pending != 0 ||
            pos!.storageFailed)) {
      throw StateError(
        'Actualiza los importes completos de esta caja antes de guardar.',
      );
    }
    final expected = pos == null
        ? expectedPayments(date, box)
        : reviewed!.expected;
    final deposit = imported ? demoDeposit(date, box) : null;
    send('reviews', {
      'date': posDate(date),
      if (box != null) 'box': tillAt(box),
      'actual': Map<String, int>.of(actual),
      'expected': expected,
    });
    reviews.insert(0, {
      if (pos != null) 'requestId': pos!.queue.last['body']['requestId'],
      'at': DateTime.now().millisecondsSinceEpoch,
      'day': today(date).millisecondsSinceEpoch,
      'box': box,
      'expected': expected,
      if (imported) 'imported': true,
      if (deposit != null) ...{
        'reported': deposit['id'],
        'amount': deposit['amount'],
        'settled':
            deposit['settled'] || actual['Tarjeta'] == expected['Tarjeta'],
      },
      'actual': Map<String, int>.of(actual),
    });
    final differences = methods.where((m) => expected[m] != actual[m]).length;
    logAction(
      'Conciliación',
      "${tillName(box)} · ${differences == 0 ? 'Sin diferencias' : '$differences diferencias'}",
    );
  }
}
