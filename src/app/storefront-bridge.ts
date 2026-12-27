import type { Storefront, RemoteOrder } from '../../wallet/src/market';
import { request, merchantId } from './wallet-bridge';
export const publishShop = (index: number, store: Storefront) =>
  request<{ url: string; code: string; domain?: string }>('publish', {
    merchant: merchantId(index),
    store,
  });
export async function fetchOrders(index: number) {
  return (await request<{ orders: RemoteOrder[] }>('orders', { merchant: merchantId(index) })).orders;
}
export async function markOrder(index: number, id: string, status: string) {
  await request('order-status', { merchant: merchantId(index), id, status });
}
