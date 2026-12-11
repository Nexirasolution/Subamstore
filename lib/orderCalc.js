import mongoose from 'mongoose';
import Product from '@/models/Product';
import Combo from '@/models/Combo';
import Coupon from '@/models/Coupon';
import Settings from '@/models/Settings';
import { genCouponCheck } from '@/lib/utils';
import { calculateShipping } from '@/lib/shipping';
import { getCartWeightGrams } from '@/lib/cartWeight';
import { loadShippingLines } from '@/lib/productShipping';

export class OrderError extends Error {}

const MAX_QTY = 99;
const round2 = (n) => Math.round(n * 100) / 100;

// Add-on selections may arrive as { id }, { optionId } or { _id } depending
// on where the cart item came from. Accept all so a price is never dropped.
function addonId(sel) {
  return sel?.id || sel?.optionId || sel?._id || null;
}

// Quantity must be a whole number between 1 and MAX_QTY.
function cleanQty(value) {
  const q = Math.floor(Number(value));
  if (!Number.isFinite(q) || q < 1 || q > MAX_QTY) throw new OrderError('Invalid quantity in cart');
  return q;
}

// Pure read-only pricing + validation. Does NOT touch stock or coupon usage —
// safe to call twice (once for the Razorpay amount, once at final order creation).
export async function buildOrderItemsAndTotals(items, couponCode, state = '') {
  let subtotal = 0;
  const orderItems = [];
  const stockUpdateItems = [];
  // Only the cart lines that were actually accepted. Weight and shipping are
  // calculated from these, so skipped lines never affect the shipping fee.
  // Each keeps productId + variantId + size, so getCartWeightGrams can use
  // the size → variant → product weight.
  const validCartItems = [];

  for (const raw of items || []) {
    const item = { ...raw, qty: cleanQty(raw?.qty) };

    // ---------- Combo ----------
    if (item.isCombo === true && item.comboId) {
      if (!mongoose.Types.ObjectId.isValid(item.comboId)) continue;

      const combo = await Combo.findById(item.comboId);
      if (!combo || !combo.isActive) {
        throw new OrderError('This combo is no longer available');
      }

      for (const sub of combo.products) {
        const subProduct = await Product.findById(sub.product);
        const subVariant = subProduct?.variants.id(sub.variantId);
        const subSizeEntry = subVariant?.sizes.find((s) => s.size === sub.size);
        if (!subProduct || !subVariant || !subSizeEntry || subSizeEntry.stock < item.qty) {
          throw new OrderError(`Combo "${combo.name}" is out of stock`);
        }
      }

      subtotal += combo.comboPrice * item.qty;
      orderItems.push({
        product: null,
        comboId: combo._id,
        name: combo.name,
        sku: combo.sku || '',
        image: combo.image || '',
        color: '',
        size: '',
        sleeveType: '',
        zipType: '',
        pantOption: null,
        shawlOption: null,
        price: combo.comboPrice,
        qty: item.qty,
        isCombo: true
      });
      stockUpdateItems.push({ isCombo: true, comboProducts: combo.products, qty: item.qty });
      validCartItems.push({ isCombo: true, comboId: item.comboId, qty: item.qty });
      continue;
    }

    // ---------- Normal product ----------
    if (!mongoose.Types.ObjectId.isValid(item.productId) || !mongoose.Types.ObjectId.isValid(item.variantId)) {
      continue;
    }

    const product = await Product.findById(item.productId);
    if (!product) continue;
    const variant = product.variants.id(item.variantId);
    if (!variant) continue;
    const sizeEntry = variant.sizes.find((s) => s.size === item.size);
    if (!sizeEntry || sizeEntry.stock < item.qty) {
      throw new OrderError(`${product.name} (${variant.color}, ${item.size}) is out of stock`);
    }

    const sleeveType = item.sleeveType || '';
    const zipType = item.zipType || '';

    if (product.sleeveOptions?.length) {
      if (!sleeveType || !product.sleeveOptions.includes(sleeveType)) {
        throw new OrderError(`${product.name} — please select a valid sleeve type`);
      }
    }
    if (product.zipOptions?.length) {
      if (!zipType || !product.zipOptions.includes(zipType)) {
        throw new OrderError(`${product.name} — please select a valid zip type`);
      }
    }

    // Pant / Shawl are optional add-ons ("None" is always valid). If a
    // selection is sent it must resolve to a real, in-stock option.
    let pantOption = null;
    const pantId = addonId(item.pantOption);
    if (pantId) {
      const opt = product.pantOptions?.id(pantId);
      if (!opt) throw new OrderError(`${product.name} — selected pant option is no longer available`);
      if (opt.stock < item.qty) throw new OrderError(`${product.name} — ${opt.name} (pant) is out of stock`);
      pantOption = opt;
    }

    let shawlOption = null;
    const shawlId = addonId(item.shawlOption);
    if (shawlId) {
      const opt = product.shawlOptions?.id(shawlId);
      if (!opt) throw new OrderError(`${product.name} — selected shawl option is no longer available`);
      if (opt.stock < item.qty) throw new OrderError(`${product.name} — ${opt.name} (shawl) is out of stock`);
      shawlOption = opt;
    }

    // Per-size price overrides the variant price when set (> 0).
    const sizePrice = Number(sizeEntry.price) > 0 ? Number(sizeEntry.price) : variant.price;
    const addonPrice = (pantOption?.price || 0) + (shawlOption?.price || 0);
    const unitPrice = sizePrice + addonPrice;

    subtotal += unitPrice * item.qty;
    orderItems.push({
      product: product._id,
      name: product.name,
      sku: sizeEntry.sku || product.sku || '',
      image: variant.images?.[0] || '',
      color: variant.color,
      size: item.size,
      sleeveType,
      zipType,
      pantOption: pantOption
        ? { optionId: pantOption._id, name: pantOption.name, image: pantOption.image || '', price: pantOption.price, sku: pantOption.sku || '' }
        : null,
      shawlOption: shawlOption
        ? { optionId: shawlOption._id, name: shawlOption.name, image: shawlOption.image || '', price: shawlOption.price, sku: shawlOption.sku || '' }
        : null,
      price: unitPrice,
      qty: item.qty
    });
    stockUpdateItems.push({
      isCombo: false,
      productId: item.productId,
      variantId: item.variantId,
      size: item.size,
      pantOptionId: pantOption?._id || null,
      shawlOptionId: shawlOption?._id || null,
      qty: item.qty
    });
    validCartItems.push({
      productId: item.productId,
      variantId: item.variantId,
      size: item.size,
      qty: item.qty,
      isCombo: false
    });
  }

  if (!orderItems.length) throw new OrderError('No valid items in cart');

  // ---------- Coupon ----------
  let discount = 0;
  let appliedCoupon = '';
  if (couponCode) {
    const coupon = await Coupon.findOne({ code: genCouponCheck(couponCode), isActive: true });
    if (coupon && subtotal >= (coupon.minOrderValue || 0)) {
      if (!coupon.expiresAt || coupon.expiresAt > new Date()) {
        if (!coupon.usageLimit || coupon.usedCount < coupon.usageLimit) {
          discount = coupon.type === 'percent' ? (subtotal * coupon.value) / 100 : coupon.value;
          if (coupon.maxDiscount) discount = Math.min(discount, coupon.maxDiscount);
          // Never let a coupon push the order below zero.
          discount = round2(Math.max(0, Math.min(discount, subtotal)));
          appliedCoupon = coupon.code;
        }
      }
    }
  }

  // ---------- Shipping ----------
  const settings = await Settings.findOne({ key: 'global' }).lean();
  const totalQty = orderItems.reduce((sum, i) => sum + (i.qty || 0), 0);
  // size → variant → product → Settings.weightPerPiece
  const totalWeightGrams = await getCartWeightGrams(validCartItems, Number(settings?.weightPerPiece) || 0);
  const shippingLines = await loadShippingLines(validCartItems); // per-product shipping overrides
  const discountedSubtotal = subtotal - discount;
  const { shippingCost: shippingFee } = calculateShipping(settings, {
    subtotal: discountedSubtotal,
    totalQty,
    totalWeightGrams,
    state,
    lines: shippingLines
  });
  const total = Math.round(discountedSubtotal + shippingFee);

  return { orderItems, stockUpdateItems, subtotal, discount, appliedCoupon, shippingFee, total, totalWeightGrams };
}