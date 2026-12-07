// Put this in the file that currently exports createOrderIdempotent.
import crypto from 'crypto';
import Order from '@/models/Order';
import Product from '@/models/Product';
import Coupon from '@/models/Coupon';
import { genOrderNumber } from '@/lib/utils';
import { buildOrderItemsAndTotals, OrderError } from '@/lib/orderCalc';
import { getRazorpay } from '@/lib/razorpay';

// Shared by both the client-side "fast path" (/api/orders) and the
// Razorpay webhook. Idempotent on razorpayOrderId — whichever caller
// runs first creates the order; the other gets the existing one back.
//
// opts.skipSignatureVerification: true when called from the webhook,
// which is already authenticated via the webhook's own HMAC signature.
export async function createOrderIdempotent(payload, opts = {}) {
  const {
    items, customer, shippingAddress, couponCode, paymentMethod,
    razorpayOrderId, razorpayPaymentId, razorpaySignature
  } = payload;

  if (!items?.length) throw new OrderError('Cart is empty');
  if (!customer?.name || !customer?.phone) throw new OrderError('Name and phone are required');

  if (razorpayOrderId) {
    const existing = await Order.findOne({ razorpayOrderId });
    if (existing) return { order: existing, created: false };
  }

  if (paymentMethod === 'razorpay') {
    if (!razorpayOrderId || !razorpayPaymentId) {
      throw new OrderError('Missing Razorpay payment identifiers');
    }
    if (!opts.skipSignatureVerification) {
      if (!razorpaySignature) throw new OrderError('Missing payment verification data');
      const expected = crypto
        .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || '')
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest('hex');
      const a = Buffer.from(expected);
      const b = Buffer.from(String(razorpaySignature));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new OrderError('Payment verification failed');
      }
    }
  }

  const calc = await buildOrderItemsAndTotals(items, couponCode, shippingAddress?.state);
  const { orderItems, stockUpdateItems, subtotal, discount, appliedCoupon } = calc;
  let { shippingFee, total } = calc;

  // For Razorpay orders the amount actually charged is the source of truth.
  // Recalculating can drift (price/shipping settings changed, add-ons missing
  // from the payload, etc.), so we store what the customer really paid.
  if (paymentMethod === 'razorpay' && razorpayOrderId) {
    try {
      const razorpay = getRazorpay();
      if (razorpay) {
        const rzpOrder = await razorpay.orders.fetch(razorpayOrderId);
        const paid = Number(rzpOrder?.amount) / 100; // paise -> rupees
        if (Number.isFinite(paid) && paid > 0) {
          if (Math.abs(paid - total) >= 1) {
            console.warn('Order total mismatch (using amount paid)', {
              razorpayOrderId, recomputed: total, paid
            });
          }
          total = Math.round(paid);
          // keep subtotal - discount + shipping === total
          shippingFee = Math.max(0, total - Math.round(subtotal - discount));
        }
      }
    } catch (e) {
      console.error('Could not fetch Razorpay order amount; using recomputed total', e);
    }
  }

  let order;
  try {
    order = await Order.create({
      orderNumber: genOrderNumber(),
      items: orderItems,
      customer,
      shippingAddress,
      subtotal,
      discount,
      couponCode: appliedCoupon,
      shippingFee,
      total,
      paymentMethod: paymentMethod || 'cod',
      paymentStatus: paymentMethod === 'razorpay' ? 'paid' : 'pending',
      razorpayOrderId,
      razorpayPaymentId
    });
  } catch (err) {
    // Race: client path and webhook created the same order at once.
    if (err.code === 11000 && razorpayOrderId) {
      const existing = await Order.findOne({ razorpayOrderId });
      if (existing) return { order: existing, created: false };
    }
    throw err;
  }

  if (appliedCoupon) {
    await Coupon.updateOne({ code: appliedCoupon }, { $inc: { usedCount: 1 } });
  }

  // Stock is decremented atomically and only if enough is left, so two
  // simultaneous buyers can never push stock below zero. If a decrement
  // fails (already sold out), the order is kept (it may already be paid)
  // and a note is added so the admin can handle it.
  const stockProblems = [];

  async function decrementSize(productId, variantId, size, qty, label) {
    const res = await Product.updateOne(
      {
        _id: productId,
        variants: { $elemMatch: { _id: variantId, sizes: { $elemMatch: { size, stock: { $gte: qty } } } } }
      },
      { $inc: { 'variants.$[v].sizes.$[s].stock': -qty, soldCount: qty } },
      { arrayFilters: [{ 'v._id': variantId }, { 's.size': size, 's.stock': { $gte: qty } }] }
    );
    if (!res.modifiedCount) stockProblems.push(`${label} (${size}) oversold`);
  }

  for (const entry of stockUpdateItems) {
    if (entry.isCombo) {
      for (const sub of entry.comboProducts) {
        await decrementSize(sub.product, sub.variantId, sub.size, entry.qty, 'Combo item');
      }
      continue;
    }

    await decrementSize(entry.productId, entry.variantId, entry.size, entry.qty, 'Product');

    if (entry.pantOptionId) {
      const res = await Product.updateOne(
        { _id: entry.productId, pantOptions: { $elemMatch: { _id: entry.pantOptionId, stock: { $gte: entry.qty } } } },
        { $inc: { 'pantOptions.$.stock': -entry.qty } }
      );
      if (!res.modifiedCount) stockProblems.push('Pant add-on oversold');
    }
    if (entry.shawlOptionId) {
      const res = await Product.updateOne(
        { _id: entry.productId, shawlOptions: { $elemMatch: { _id: entry.shawlOptionId, stock: { $gte: entry.qty } } } },
        { $inc: { 'shawlOptions.$.stock': -entry.qty } }
      );
      if (!res.modifiedCount) stockProblems.push('Shawl add-on oversold');
    }
  }

  if (stockProblems.length) {
    console.error('Stock problems for order', order.orderNumber, stockProblems);
    await Order.updateOne(
      { _id: order._id },
      { $set: { notes: `CHECK STOCK: ${stockProblems.join('; ')}` } }
    );
  }

  return { order, created: true };
}