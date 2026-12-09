'use client';
// The customers left out of WhatsApp "send to all" (see /api/whatsapp/no-send)
export async function fetchNoSend(): Promise<Set<number>> {
  const res = await fetch('/api/whatsapp/no-send', { cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'list not read');
  return new Set<number>((json.ids || []).map(Number));
}
export async function setNoSend(customerId: number, stop: boolean): Promise<Set<number>> {
  const res = await fetch('/api/whatsapp/no-send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customer_id: customerId, stop }) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'not saved');
  return new Set<number>((json.ids || []).map(Number));
}
