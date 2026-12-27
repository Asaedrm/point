const items = document.querySelector<HTMLElement>('#items')!;
const result = document.querySelector<HTMLElement>('#result')!;
const charge = document.querySelector<HTMLButtonElement>('#charge')!;
const rows = Array.from(items.querySelectorAll<HTMLElement>('.row')).map((row) => {
  const output = row.querySelector('output')!;
  const [less, more] = row.querySelectorAll('button');
  const initial = Number(output.value);
  const stock = Number(row.dataset.stock);
  const price = Number(row.dataset.price);
  const amount = row.querySelector('strong')!;
  return { output, less, more, initial, stock, price, amount, qty: initial };
});
let total = 0;
function update() {
  total = 0;
  for (const row of rows) {
    row.less.disabled = !row.qty;
    row.more.disabled = row.qty >= row.stock;
    row.output.value = String(row.qty);
    row.amount.textContent = '$' + row.price * row.qty;
    total += row.price * row.qty;
  }
  document.querySelector('.total b')!.textContent = '$' + total;
  charge.disabled = total === 0;
}
for (const row of rows) {
  row.less.onclick = () => {
    row.qty--;
    update();
  };
  row.more.onclick = () => {
    row.qty++;
    update();
  };
}
charge.onclick = () => {
  const paid = !items.hidden;
  items.hidden = paid;
  result.hidden = !paid;
  document.querySelector('#order')!.textContent = paid
    ? 'Venta de ejemplo registrada'
    : 'Pedido de mostrador';
  charge.textContent = paid ? 'Probar otro pedido' : 'Simular cobro en efectivo';
  if (paid) {
    const stock = rows.map((r) => r.stock - r.qty);
    result.textContent =
      'Caja   +$' +
      total +
      ' en efectivo\nInventario   ' +
      stock[0] +
      ' lattes de 20 y ' +
      stock[1] +
      ' conchas de 12 disponibles\nWallet   Ticket de $' +
      total +
      ' guardado';
  } else {
    for (const row of rows) row.qty = row.initial;
    update();
  }
  document.querySelector('.total span')!.textContent = paid ? 'Cobro simulado' : 'Total';
};
update();
