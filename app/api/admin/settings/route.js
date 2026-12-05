export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { dbConnect } from '@/lib/mongodb';
import Settings from '@/models/Settings';
import { requireAdmin } from '@/lib/apiAuth';
import { calculateShipping } from '@/lib/shipping';
import { getCartWeightGrams } from '@/lib/cartWeight';
import { loadShippingLines } from '@/lib/productShipping';
import { INDIAN_STATES } from '@/lib/indianStates';

const NUMERIC_FIELDS = ['weightPerPiece', 'pricePerKg', 'defaultShippingCharge', 'freeShippingAbove'];
const nonNegative = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

// Keep only valid, de-duplicated state rules with non-negative numbers, so a
// bad/stale client can't store junk that silently breaks shipping.
function cleanStateShipping(list) {
  if (!Array.isArray(list)) return [];
  const allowed = new Map(INDIAN_STATES.map((s) => [s.toLowerCase(), s]));
  const seen = new Set();
  const out = [];
  for (const r of list) {
    const canonical = allowed.get(String(r?.state || '').trim().toLowerCase());
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push({
      state: canonical,
      pricePerKg: nonNegative(r.pricePerKg),
      freeShippingAbove: nonNegative(r.freeShippingAbove)
    });
  }
  return out;
}

export async function GET() {
  await dbConnect();
  let settings = await Settings.findOne({ key: 'global' });
  if (!settings) settings = await Settings.create({ key: 'global' });
  return NextResponse.json({ settings });
}

export const PUT = requireAdmin(async (req) => {
  try {
    await dbConnect();
    // Drop protected fields: the admin form sends the whole document back.
    const { _id, __v, key, createdAt, updatedAt, ...update } = await req.json();

    for (const k of NUMERIC_FIELDS) {
      if (k in update) update[k] = nonNegative(update[k]);
    }
    if ('stateShipping' in update) update.stateShipping = cleanStateShipping(update.stateShipping);

    const settings = await Settings.findOneAndUpdate(
      { key: 'global' },
      { $set: update },
      { new: true, upsert: true, runValidators: true }
    );
    return NextResponse.json({ settings });
  } catch (err) {
    console.error('Settings update error:', err);
    return NextResponse.json({ error: 'Could not save settings' }, { status: 500 });
  }
});

// POST /api/admin/settings — used by checkout to calculate shipping.
// Body: { subtotal, state, items: [{ productId, qty, isCombo, comboId }], totalQty? }
// Quantity is derived from `items` (never trusted from the client) so the
// estimate always matches what the server charges. `totalQty` is only a
// fallback when `items` is missing.
// The calculation lives in lib/shipping.js and is shared with
// buildOrderItemsAndTotals, so checkout and the Razorpay amount always agree.
export async function POST(req) {
  try {
    const body = await req.json();
    const { subtotal, items, state } = body;

    if (Array.isArray(items) && items.length > 50) {
      return NextResponse.json({ error: 'Too many items' }, { status: 400 });
    }

    const cleanItems = Array.isArray(items)
      ? items
          .map((i) => ({ ...i, qty: Math.max(0, Math.floor(Number(i?.qty) || 0)) }))
          .filter((i) => i.qty > 0)
      : undefined;

    const totalQty = cleanItems
      ? cleanItems.reduce((s, i) => s + i.qty, 0)
      : Math.max(0, Math.floor(Number(body.totalQty) || 0));

    await dbConnect();
    const settings = await Settings.findOne({ key: 'global' }).lean();
    if (!settings) {
      return NextResponse.json({ error: 'Settings not configured' }, { status: 500 });
    }

    const totalWeightGrams = cleanItems
      ? await getCartWeightGrams(cleanItems, Number(settings.weightPerPiece) || 0)
      : undefined;
    const lines = cleanItems ? await loadShippingLines(cleanItems) : undefined;

    return NextResponse.json(
      calculateShipping(settings, {
        subtotal: Number(subtotal) || 0,
        totalQty,
        totalWeightGrams,
        state,
        lines
      })
    );
  } catch (err) {
    console.error('Shipping calculate error:', err);
    return NextResponse.json({ error: 'Could not calculate shipping' }, { status: 500 });
  }
}