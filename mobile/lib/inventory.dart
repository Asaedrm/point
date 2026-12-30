import 'store.dart';
import 'team.dart';

enum InventoryOrder {
  catalog('Catálogo'),
  most('Más vendidos'),
  least('Menos vendidos');

  final String label;
  const InventoryOrder(this.label);
}

typedef SalesSlot = ({int id, int day, int hour});

class InventoryReport {
  final int days;
  final bool advanced;
  final bool partial;
  final String plan;
  final _units = <int, int>{};
  final _slots = <SalesSlot, int>{};

  InventoryReport._(this.days, this.plan, this.advanced, this.partial);

  // Never infer access to paid reports from the device's own sales history.
  // Unsynced sales use a clearly marked, local-only ranking until refreshed.
  static Future<InventoryReport> load(Store db, int days) async {
    db.requireManagement();
    final pos = db.pos;
    if (pos == null || pos.pending > 0) return local(db, days);
    try {
      final offset = DateTime.now().timeZoneOffset.inMinutes;
      final data = await pos.api.request(
        'inventory-insights?days=$days&offsetMinutes=$offset',
      );
      pos.requireActive();
      if (pos.pending > 0) return local(db, days);
      final advanced = data['advanced'] == true;
      final report = InventoryReport._(days, data['plan'], advanced, false);
      // A new product can have a provisional ID until the next snapshot.
      final ids = <int, int>{
        for (final p in db.products)
          (db.state['bindings']?[p['id'].toString()] ?? p['id']): p['id'],
      };
      for (final row in rows(data['rows'])) {
        final id = ids[row['id']];
        if (id != null) {
          report._add(id, row['qty'], row['weekday'], row['hour']);
        }
      }
      return report;
    } on PosFailure catch (e) {
      if (e.status == 403 && days > 30) return load(db, 30);
      if (e.status == 401 || e.status == 403) rethrow;
      return local(db, days);
    }
  }

  static InventoryReport local(Store db, int days, {DateTime? now}) {
    db.requireManagement();
    final demo = db.pos == null;
    if (!demo && days > 30) days = 30;
    final report = InventoryReport._(days, demo ? 'Demo' : '', demo, !demo);
    final end = now ?? DateTime.now();
    final start = DateTime(end.year, end.month, end.day - days + 1);
    for (final sale in db.history) {
      final at = DateTime.fromMillisecondsSinceEpoch(sale['at']);
      if (at.isBefore(start) || at.isAfter(end) || db.returned(sale)) continue;
      for (final item in rows(db.netSale(sale)['lines'])) {
        report._add(item['id'], item['qty'], at.weekday - 1, at.hour);
      }
    }
    return report;
  }

  void _add(int id, int qty, int? day, int? hour) {
    if (qty <= 0) return;
    _units[id] = units(id) + qty;
    if (advanced && day != null && hour != null) {
      final key = (id: id, day: day, hour: hour);
      _slots[key] = (_slots[key] ?? 0) + qty;
    }
  }

  int units(int id) => _units[id] ?? 0;

  void sort(List<RecordMap> products, InventoryOrder order) {
    if (order == InventoryOrder.catalog) return;
    products.sort((a, b) {
      final byUnits = compareQty(a, units(a['id']), b, units(b['id']));
      if (byUnits != 0) {
        return order == InventoryOrder.most ? -byUnits : byUnits;
      }
      final name = (a['name'] as String).compareTo(b['name']);
      return name != 0 ? name : (a['id'] as int).compareTo(b['id']);
    });
  }

  // Filters use the same product IDs as the visible list. Selecting both a
  // weekday and an hour intersects them for the product ranking.
  ({List<int> weekdays, List<int> hours, Map<int, int> products}) breakdown(
    Set<int> ids, {
    int? day,
    int? hour,
  }) {
    final weekdays = List.filled(7, 0);
    final hours = List.filled(24, 0);
    final products = <int, int>{};
    _slots.forEach((slot, qty) {
      if (!ids.contains(slot.id)) return;
      weekdays[slot.day] += qty;
      if (day != null && day != slot.day) return;
      hours[slot.hour] += qty;
      if (hour != null && hour != slot.hour) return;
      products[slot.id] = (products[slot.id] ?? 0) + qty;
    });
    return (weekdays: weekdays, hours: hours, products: products);
  }
}
