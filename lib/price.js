// Per-size pricing helpers.
// A size can have its own `price`. If it is empty / 0, the size uses the
// variant's price, so every existing product keeps working unchanged.

// Effective price of one size within a variant.
export function sizePrice(variant, size) {
  if (!variant) return 0;
  const s = variant.sizes?.find((x) => x.size === size);
  const p = Number(s?.price);
  return p > 0 ? p : Number(variant.price) || 0;
}

// All effective prices in a variant (one per size, or just the variant price).
function variantPrices(variant) {
  if (!variant) return [];
  const base = Number(variant.price) || 0;
  const list = (variant.sizes || []).map((s) => (Number(s.price) > 0 ? Number(s.price) : base));
  return list.length ? list : [base];
}

// Lowest price in a variant (used for "From ₹…" and listing prices).
export function lowestVariantPrice(variant) {
  const prices = variantPrices(variant);
  return prices.length ? Math.min(...prices) : 0;
}

// True when sizes in this variant are not all the same price.
export function variantHasPriceRange(variant) {
  return new Set(variantPrices(variant)).size > 1;
}

// Lowest price across the whole product — stored as basePrice for sorting/filtering.
export function minProductPrice(variants) {
  const all = (variants || []).map(lowestVariantPrice).filter((n) => n > 0);
  return all.length ? Math.min(...all) : 0;
}