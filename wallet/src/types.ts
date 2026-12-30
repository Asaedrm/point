import { type Measured, lineAmount } from '../../src/app/units';
export type Warranty = {
  warrantyDays?: number;
  warrantyTerms?: string;
  warrantyUntil?: number;
  warrantyDate?: string;
};
export type TicketItem = Measured & Warranty & {
  name: string;
  price: number;
  qty: number;
  regularPrice?: number;
  activeQty?: number;
};
export type Redemption = {
  id: string;
  group: string;
  points: number;
  shop: string;
  product: string;
  at: number;
};
export type WalletTicket = {
  ref: string;
  id: number;
  at: number;
  shop: string;
  box: string;
  method: string;
  payments?: Record<string, number>;
  lines: TicketItem[];
  received?: number;
  layawayId?: number;
  deposit?: number;
  credited: number;
  returned: boolean;
  exchangeOf?: number;
  allowance?: number;
  category?: string;
  warranty?: number;
  points?: number;
  group?: string;
  rewardStep?: number;
  brand?: string;
  sample?: boolean;
};
export type Profile = { name: string; phone: string; code: string; demo: boolean; verified?: boolean };
export type WalletData = {
  profile: Profile;
  tickets: WalletTicket[];
  session: string;
  redemptions?: Redemption[];
};
export type WalletLink = { token: string; delegated?: 'purchase'|'gift' };
export const isWalletCode = (value: string) => /^PW1[A-F0-9]{20}$/i.test(value.trim());
export const gross = (t: WalletTicket) => t.lines.reduce((total, l) => total + lineAmount(l), 0);
export const net = (t: WalletTicket) => Math.max(0, gross(t) - t.credited);
export const earned = (t: WalletTicket) =>
  t.returned ? 0 : t.rewardStep ? Math.floor(net(t) / t.rewardStep) : (t.points ?? 0);
export function balances(tickets: WalletTicket[], redemptions: Redemption[] = []) {
  const groups = new Map<string, { shop: string; points: number; sample: boolean }>();
  for (const t of tickets) {
    if (!t.rewardStep && !t.points) continue;
    const id = t.group ?? 'sample-' + t.shop;
    if (!groups.has(id)) groups.set(id, { shop: t.shop, points: 0, sample: !!t.sample });
    groups.get(id)!.points += earned(t);
  }
  for (const r of redemptions) {
    const group = groups.get(r.group);
    if (group) group.points -= r.points;
  }
  return groups;
}
export function expires(at: number, days: number) {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days + 1).getTime() - 1;
}

// Date-only labels follow the store calendar. The inclusive timestamp is used
// for eligibility, even when the buyer is in a different time zone.
export function warrantyCalendar(until: number, date?: string) {
  return date ? +new Date(date + 'T12:00:00') : until;
}

export function warrantyPeriod(at: number, line: Warranty) {
  const end = line.warrantyUntil ?? expires(at, line.warrantyDays!);
  return { end, calendar: warrantyCalendar(end, line.warrantyDate) };
}
