import 'categories.dart';
import 'store.dart';
import 'team.dart';

// Capture both the row and its version when the operator selects it. A
// snapshot replacement can reuse an ID, even across different branches.
class CategorySelection {
  final RecordMap product;
  final int id;
  final int? version;
  final String? original;

  CategorySelection(this.product)
    : id = product['id'],
      original = product['category'],
      version = product['version'];
}

extension ProductCategories on Store {
  int assignCategory(Iterable<CategorySelection> selection, String raw) {
    requirePermission('prices');
    if (selection.isEmpty || raw.trim().isEmpty) {
      throw StateError('Selecciona productos y escribe una categoría.');
    }
    final active = {for (final p in products) p['id']: p};
    final category = CategoryCatalog(
      active.values,
      suggestions: false,
    ).resolve(raw);
    final ids = <int>{};
    final updates = <CategorySelection>[];
    for (final s in selection) {
      final p = active[s.id];
      if (p == null ||
          !identical(p, s.product) ||
          !ids.add(s.id) ||
          p['archived'] == true ||
          p['category'] != s.original ||
          p['version'] != s.version ||
          pos != null && (s.version ?? 0) < 1) {
        throw StateError(
          'El inventario cambió. Selecciona de nuevo los productos.',
        );
      }
      if (s.original != category) updates.add(s);
    }
    // Validate the entire selection before changing the first record. Use
    // the ordinary versioned product endpoint with only the changed field.
    for (final s in updates) {
      if (pos != null) {
        send('products', {
          'id': s.id,
          'version': s.version,
          'category': category,
        });
        s.product['version'] = s.version! + 1;
      }
      s.product['category'] = category;
    }
    if (updates.isNotEmpty) {
      logAction(
        'Cambio de categoría',
        updates.length == 1
            ? '$category · 1 producto'
            : '$category · ${updates.length} productos',
      );
    }
    return updates.length;
  }
}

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
    db.requireReports();
    db.requirePermission('inventory');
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
    db.requireReports();
    db.requirePermission('inventory');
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
