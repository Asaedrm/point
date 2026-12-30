import type { Employee, Role } from './phase3';
import type { Sale } from './model';
import type { PosCommand } from './pos-commands';

export const permissionLabels = {
  sell: 'Vender, pausar ventas y gestionar apartados',
  credit: 'Consultar fiados y, con permiso de venta, fiar y recibir abonos',
  orders: 'Preparar y gestionar pedidos',
  branchSales: 'Consultar ventas de otras personas de la sucursal',
  discounts: 'Aplicar descuentos manuales',
  refunds: 'Devolver sin autorización y cancelar apartados',
  tills: 'Administrar cajas y consultar cortes',
  prices: 'Crear productos y cambiar precios',
  inventory: 'Ajustar existencias, lotes y conteos',
  favorites: 'Cambiar los favoritos de la sucursal',
  promotions: 'Configurar promociones, recompensas y garantías',
  store: 'Configurar el catálogo de la tienda en línea',
  finance: 'Ver costos y gestionar compras y gastos',
  export: 'Exportar los datos disponibles',
};
export type Permission = keyof typeof permissionLabels;
export const permissionKeys = Object.keys(permissionLabels) as Permission[];
type Subject = Pick<Employee, 'role' | 'permissions'>;

export function defaultPermissions(role: Role): Permission[] {
  if (role === 'Propietario') return [...permissionKeys];
  if (role === 'Encargado') return permissionKeys.filter((p) => p !== 'discounts' && p !== 'credit');
  return role === 'Cajero' ? ['sell', 'orders'] : [];
}

export function permits(employee: Subject, permission: Permission) {
  if (employee.role === 'Propietario') return true;
  if (employee.role !== 'Encargado' && employee.role !== 'Cajero') return false;
  if (permission === 'branchSales' && employee.role === 'Cajero') return false;
  return (employee.permissions ?? defaultPermissions(employee.role)).includes(permission);
}

export function effectivePermissions(employee: Subject) {
  return permissionKeys.filter((p) => permits(employee, p));
}

export function canVisit(employee: Subject, page: string) {
  if (employee.role === 'Propietario') return true;
  const can = (p: Permission) => permits(employee, p);
  switch (page) {
    case 'ventas':
      return true;
    case 'fiado':
      return can('credit');
    case 'vender':
    case 'facturas':
    case 'servicios':
    case 'apartados':
    case 'cotizaciones':
      return can('sell');
    case 'recompensas':
    case 'garantias':
      return can('sell') || can('promotions');
    case 'pedidos':
      return can('orders');
    case 'cajas':
      return can('tills');
    case 'inventario':
    case 'etiquetas':
      return can('prices') || can('inventory');
    case 'conteo':
    case 'movimientos':
    case 'lotes':
      return can('inventory');
    case 'promociones':
      return can('promotions');
    case 'tienda':
      return can('store');
    case 'compras':
      return can('finance');
    case 'inicio':
    case 'asistente':
    case 'finanzas':
    case 'reabastecimiento':
    case 'conciliacion':
      return can('finance') && can('branchSales');
    default:
      return false;
  }
}

export function visibleSale(employee: Subject, user: string, sale: Sale) {
  return permits(employee, 'branchSales') || (!!user && sale.sellerId === user);
}

// Check local writes before creating a durable outbox entry. Rust checks them again at sync.
export function permissionForCommand(employee: Subject, { path, body }: PosCommand): boolean {
  if (employee.role === 'Propietario') return true;
  const can = (p: Permission) => permits(employee, p);
  switch (path) {
    case 'sales':
    case 'paused':
      return (
        can('sell') &&
        (!body['orderId'] || can('orders')) &&
        (!body['lines']?.some((line: { manualDiscount?: number }) => line.manualDiscount) ||
          can('discounts'))
      );
    case 'layaways':
      return can('sell') && (body['action'] !== 'cancel' || can('refunds'));
    case 'quotes':
    case 'gifts':
    case 'invoices':
      return can('sell');
    case 'claims':
      return body['id'] ? can('promotions') : can('sell');
    case 'policies':
    case 'reward-rule':
    case 'promotions':
      return can('promotions');
    case 'orders':
    case 'orders/reprice':
    case 'order-status':
      return can('orders');
    case 'products':
      return can('prices');
    case 'stock':
    case 'counts':
    case 'lots':
      return can('inventory');
    case 'tills':
      return can('tills');
    case 'settings':
      return can('store');
    case 'favorites':
      return can('favorites');
    case 'purchases':
    case 'suppliers':
    case 'expenses':
      return can('finance');
    case 'reviews':
      return can('finance') && can('branchSales');
    case 'approvals':
      return can('sell') && body['action'] === 'request' && !can('refunds');
    case 'refunds':
      return can('sell'); // The server verifies the approval for this ticket and till.
    default:
      return false;
  }
}
