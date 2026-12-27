export const businesses = [
  {
    id: 'abarrotes',
    label: 'Abarrotes',
    shop: 'Abarrotes',
    products: [
      { name: 'Refresco', price: 20, initial: 2, stock: 20, one: 'un refresco', many: 'refrescos' },
      {
        name: 'Papas',
        price: 18,
        initial: 1,
        stock: 12,
        one: 'una bolsa de papas',
        many: 'bolsas de papas',
      },
    ],
  },
  {
    id: 'cafeteria',
    label: 'Cafetería',
    shop: 'Café Luna',
    products: [
      { name: 'Latte', price: 45, initial: 2, stock: 20, one: 'un latte', many: 'lattes' },
      { name: 'Concha', price: 25, initial: 1, stock: 12, one: 'una concha', many: 'conchas' },
    ],
  },
];
export const initialTotal = businesses[0].products.reduce((sum, p) => sum + p.price * p.initial, 0);

export function mountDemo() {
  const demo = document.querySelector('#demo')!;
  const selector = demo.querySelector<HTMLFieldSetElement>('#businesses')!;
  const options = selector.querySelectorAll('input');
  const items = demo.querySelector<HTMLElement>('#items')!;
  const result = demo.querySelector<HTMLElement>('#result')!;
  const charge = demo.querySelector<HTMLButtonElement>('#charge')!;
  const returns = demo.querySelector<HTMLElement>('#returns')!;
  const refunds = Array.from(returns.querySelectorAll('button'));
  const next = demo.querySelector<HTMLElement>('#next-step')!;
  const title = demo.querySelector<HTMLElement>('#order')!;
  const amountLabel = demo.querySelector('.total span')!;
  const amountDue = demo.querySelector('.total b')!;
  const receiptTotal = demo.querySelector('#receipt-total')!;
  const receiptName = demo.querySelector('#receipt-name')!;
  const rows = Array.from(items.querySelectorAll('.row')).map((row, i) => {
    const [less, more] = row.querySelectorAll('button');
    return {
      less,
      more,
      name: row.querySelector('.item-name')!,
      unit: row.querySelector('small')!,
      output: row.querySelector('output')!,
      amount: row.querySelector('strong')!,
      line: demo.querySelector('#receipt-line-' + i)!,
      subtotal: demo.querySelector('#receipt-amount-' + i)!,
      qty: 0,
    };
  });
  let business = businesses[0];
  let charged: number | null = null;

  function reset() {
    charged = null;
    title.textContent = 'Pedido de mostrador';
    receiptName.textContent = business.shop;
    rows.forEach((row, i) => {
      const { name, price, one, initial } = business.products[i];
      row.qty = initial;
      row.name.textContent = name;
      row.unit.textContent = '$' + price + ' por pieza';
      row.less.setAttribute('aria-label', 'Quitar una unidad de ' + name);
      row.more.setAttribute('aria-label', 'Añadir una unidad de ' + name);
      row.output.setAttribute('aria-label', 'Cantidad de ' + name);
      refunds[i].textContent = 'Devolver ' + one + ' · $' + price;
    });
    update();
  }

  function total() {
    return rows.reduce((sum, row, i) => sum + row.qty * business.products[i].price, 0);
  }

  function update() {
    const net = total();
    const paid = charged !== null;
    items.hidden = paid;
    result.hidden = next.hidden = !paid;
    returns.hidden = !paid || !net;
    selector.disabled = paid;
    charge.disabled = !paid && !net;
    charge.textContent = paid ? 'Probar otro pedido' : 'Simular cobro en efectivo';
    amountDue.textContent = receiptTotal.textContent = '$' + net;
    rows.forEach((row, i) => {
      const product = business.products[i];
      row.less.disabled = !row.qty;
      row.more.disabled = row.qty >= product.stock;
      row.output.value = String(row.qty);
      row.line.textContent = row.qty + ' × ' + product.name;
      row.amount.textContent = row.subtotal.textContent = '$' + product.price * row.qty;
      refunds[i].disabled = !row.qty;
    });
    if (charged === null) {
      amountLabel.textContent = 'Total';
      return;
    }
    const refunded = charged - net;
    title.textContent = !net
      ? 'Devolución completa'
      : refunded
        ? 'Devolución parcial'
        : 'Venta simulada';
    amountLabel.textContent = refunded ? 'Venta neta' : 'Cobro simulado';
    const stock = business.products.map((product, i) => {
      const left = product.stock - rows[i].qty;
      const units = left === 1 ? product.one : left + ' ' + product.many;
      return units + ' de ' + product.stock;
    });
    result.textContent =
      'Caja de prueba   +$' +
      charged +
      ' en efectivo\n' +
      (refunded ? 'Devuelto   −$' + refunded + ' en efectivo\n' : '') +
      'Inventario   ' +
      stock.join(' y ') +
      ' disponibles';
  }

  options.forEach((option, i) => {
    if (option.checked) business = businesses[i];
    option.onchange = () => {
      if (!option.checked || charged !== null) return;
      business = businesses[i];
      reset();
    };
  });
  rows.forEach((row, i) => {
    row.less.onclick = () => {
      if (charged !== null || !row.qty) return;
      row.qty--;
      update();
      if (row.less.disabled) row.more.focus();
    };
    row.more.onclick = () => {
      if (charged !== null || row.qty >= business.products[i].stock) return;
      row.qty++;
      update();
      if (row.more.disabled) row.less.focus();
    };
    const refund = refunds[i];
    refund.onclick = () => {
      if (charged === null || !row.qty) return;
      row.qty--;
      update();
      if (refund.disabled) (refunds.find((b) => !b.disabled) ?? next.querySelector('a')!).focus();
    };
  });
  charge.onclick = () => {
    if (charged === null) {
      charged = total();
      update();
    } else {
      reset();
    }
    title.focus({ preventScroll: true });
  };
  reset();
}
