import mongoose from 'mongoose';
import Product from '@/models/Product';
import Combo from '@/models/Combo';

const isId = (v) => mongoose.Types.ObjectId.isValid(v);
const positive = (n) => (Number(n) > 0 ? Number(n) : 0);

// Weight (grams) of ONE piece, most specific first:
//   size.weight → variant.weight → product.weight → store default
export function resolvePieceWeight(product, variantId, size, defaultWeight = 0) {
  if (!product) return defaultWeight;
  const variant = variantId
    ? (product.variants || []).find((v) => String(v._id) === String(variantId))
    : null;
  const sizeEntry = variant && size
    ? (variant.sizes || []).find((s) => s.size === size)
    : null;
  return (
    positive(sizeEntry?.weight) ||
    positive(variant?.weight) ||
    positive(product.weight) ||
    defaultWeight
  );
}

// Total cart weight in grams.
// Normal items need { productId, variantId, size, qty }; combos need
// { isCombo: true, comboId, qty }. If variantId/size are missing, the
// product's own weight is used. A combo weighs the sum of its products
// (1 piece of each, using each sub-product's variant + size weight).
// Shared by the shipping-estimate route and buildOrderItemsAndTotals.
export async function getCartWeightGrams(items, defaultWeight = 0) {
  const list = (items || []).filter((i) => Number(i?.qty) > 0);
  if (list.length === 0) return 0;

  // Load combos first so their sub-products can be fetched in the same batch.
  const comboIds = [
    ...new Set(
      list
        .filter((i) => i.isCombo === true && isId(i.comboId))
        .map((i) => String(i.comboId))
    ),
  ];
  const combos = comboIds.length
    ? await Combo.find({ _id: { $in: comboIds } }).lean()
    : [];
  const comboMap = new Map(combos.map((c) => [String(c._id), c]));

  const productIds = new Set();
  for (const i of list) {
    if (i.isCombo !== true && isId(i.productId)) productIds.add(String(i.productId));
  }
  for (const c of combos) {
    for (const sub of c.products || []) {
      if (isId(sub.product)) productIds.add(String(sub.product));
    }
  }

  const products = productIds.size
    ? await Product.find({ _id: { $in: [...productIds] } })
        .select('weight variants._id variants.weight variants.sizes.size variants.sizes.weight')
        .lean()
    : [];
  const productMap = new Map(products.map((p) => [String(p._id), p]));

  let total = 0;
  for (const item of list) {
    const qty = Number(item.qty);

    if (item.isCombo === true && item.comboId) {
      const combo = comboMap.get(String(item.comboId));
      if (!combo) continue;
      let comboWeight = 0;
      for (const sub of combo.products || []) {
        comboWeight += resolvePieceWeight(
          productMap.get(String(sub.product)),
          sub.variantId,
          sub.size,
          defaultWeight
        );
      }
      total += comboWeight * qty;
      continue;
    }

    const product = productMap.get(String(item.productId));
    if (!product) continue;
    total += resolvePieceWeight(product, item.variantId, item.size, defaultWeight) * qty;
  }

  return total;
}