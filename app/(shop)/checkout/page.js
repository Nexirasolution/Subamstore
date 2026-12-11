'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import Script from 'next/script';
import toast from 'react-hot-toast';
import { useCart, cartKey } from '@/components/CartContext';
import { formatINR } from '@/lib/utils';
import { INDIAN_STATES } from '@/lib/indianStates';

// Palette: 60% white/cream · 25% navy · 10% gold · 5% pale gold
const WHITE = '#FFFFFF';
const CREAM = '#F8F6EF';
const NAVY = '#102A56';
const NAVY_DARK = '#071A3A';
const GOLD = '#C9A227';

const INK = NAVY_DARK;
const INK_SOFT = 'rgba(16, 42, 86, 0.65)';
const LINE = 'rgba(230, 211, 154, 0.9)';
const PAPER = WHITE;
const SURFACE = CREAM;
const FONT_SERIF = "'Playfair Display', Georgia, 'Times New Roman', serif";

const inputClass =
  'w-full text-sm outline-none transition-colors px-3.5 py-2.5 bg-white text-[#071A3A] ' +
  'border border-[#E6D39A] rounded-[3px] placeholder:text-[#102A56]/45 ' +
  'focus:border-[#C9A227] focus:ring-1 focus:ring-[#C9A227]';

const sectionHeadClass = 'text-lg mb-4';

// Cart items may store a selected add-on as { id } or { optionId } (or _id).
// The server needs it as { id } to add the add-on price to the total.
function addonPayload(sel) {
  const id = sel?.id || sel?.optionId || sel?._id;
  return id ? { id: String(id) } : null;
}

function SSRKInput({ placeholder, type = 'text', value, onChange, autoComplete, inputMode, maxLength }) {
  return (
    <input
      type={type}
      placeholder={placeholder}
      autoComplete={autoComplete}
      inputMode={inputMode}
      maxLength={maxLength}
      value={value}
      onChange={onChange}
      className={inputClass}
    />
  );
}

export default function CheckoutPage() {
  const { items, subtotal, clearCart, updateQty, removeItem, setItemStock } = useCart();
  const router = useRouter();
  const [form, setForm] = useState({
    name: '', phone: '', email: '',
    line1: '', line2: '', city: '', state: '', pincode: '', landmark: ''
  });
  const [coupon, setCoupon] = useState('');
  const [discount, setDiscount] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState('razorpay');
  const [submitting, setSubmitting] = useState(false);
  const [checkingStock, setCheckingStock] = useState(false);

  const [shipping, setShipping] = useState(null);
  const [freeShippingAbove, setFreeShippingAbove] = useState(null);
  const [shippingLoading, setShippingLoading] = useState(false);
  const [shippingRefresh, setShippingRefresh] = useState(0); // bump to force a recalculation

  // Never let the discount exceed the subtotal.
  const safeDiscount = Math.min(Math.max(0, discount), subtotal);
  const discountedSubtotal = subtotal - safeDiscount;
  const total = shipping !== null ? Math.round(discountedSubtotal + shipping) : null;

  const totalQty = items.reduce((sum, i) => sum + (i.qty || 0), 0);

  // A coupon discount is calculated for a specific subtotal. If the cart
  // changes, drop it so the customer re-applies it instead of seeing a
  // stale discount that the server would not honour.
  useEffect(() => {
    setDiscount(0);
  }, [subtotal]);

  // Single place that builds the line items sent to the server, so the
  // Razorpay order and final order use the same data
  // (including pant/shawl add-ons, which change the price).
  const buildOrderItems = useCallback(
    () =>
      items.map((i) => ({
        productId: i.productId,
        variantId: i.variantId,
        size: i.size,
        sleeveType: i.sleeveType || '',
        zipType: i.zipType || '',
        pantOption: addonPayload(i.pantOption),
        shawlOption: addonPayload(i.shawlOption),
        qty: i.qty,
        isCombo: i.isCombo || false,
        comboId: i.comboId
      })),
    [items]
  );

  // Shipping estimate. Uses an AbortController so a slow, older response can
  // never overwrite a newer one (which could show the wrong shipping fee).
  // variantId + size are sent so the server can use the size/variant weight
  // (size → variant → product → store default).
  useEffect(() => {
    if (items.length === 0) {
      setShipping(null);
      return undefined;
    }

    const controller = new AbortController();

    (async () => {
      setShippingLoading(true);
      try {
        const res = await fetch('/api/admin/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            subtotal: discountedSubtotal,
            totalQty,
            state: form.state,
            items: items.map((i) => ({
              productId: i.productId,
              variantId: i.variantId,
              size: i.size,
              qty: i.qty,
              isCombo: i.isCombo || false,
              comboId: i.comboId
            }))
          })
        });
        const data = await res.json();
        if (res.ok) {
          setShipping(data.shippingCost);
          setFreeShippingAbove(data.freeShippingAbove);
        } else {
          setShipping(null);
          toast.error(data.error || 'Could not calculate shipping');
        }
      } catch (err) {
        if (err.name === 'AbortError') return;
        setShipping(null);
        toast.error('Could not calculate shipping');
      } finally {
        if (!controller.signal.aborted) setShippingLoading(false);
      }
    })();

    return () => controller.abort();
  }, [discountedSubtotal, totalQty, items, form.state, shippingRefresh]);

  function update(field, value) { setForm((f) => ({ ...f, [field]: value })); }

  async function applyCoupon() {
    if (!coupon.trim()) return;
    try {
      const res = await fetch('/api/coupons/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: coupon, subtotal })
      });
      const data = await res.json();
      if (data.valid) { setDiscount(Number(data.discount) || 0); toast.success(data.message); }
      else { setDiscount(0); toast.error(data.message); }
    } catch {
      toast.error('Could not apply coupon');
    }
  }

  async function validateStockBeforeOrder() {
    setCheckingStock(true);
    try {
      const res = await fetch('/api/cart/validate-stock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: items.map((i) => ({
            productId: i.productId,
            variantId: i.variantId,
            size: i.size,
            qty: i.qty,
            name: i.name,
            pantOption: addonPayload(i.pantOption),
            shawlOption: addonPayload(i.shawlOption),
          })),
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        toast.error(data.error || 'Could not verify stock, please try again');
        return false;
      }

      if (data.valid) return true;

      (data.issues || []).forEach((issue) => {
        const key = cartKey(issue);
        if (issue.reason === 'unavailable' || issue.reason === 'out_of_stock') {
          toast.error(`${issue.name || 'An item'} is out of stock and was removed from your cart`);
          removeItem(key);
        } else if (issue.reason === 'insufficient_stock') {
          toast.error(`Only ${issue.availableStock} left of ${issue.name || 'an item'} — quantity adjusted`);
          updateQty(key, issue.availableStock);
          setItemStock(key, issue.availableStock);
        }
      });

      return false;
    } catch {
      toast.error('Could not verify stock, please try again');
      return false;
    } finally {
      setCheckingStock(false);
    }
  }

  function validateForm() {
    if (!form.name.trim() || !form.phone.trim() || !form.line1.trim() || !form.city.trim() || !form.state || !form.pincode.trim()) {
      toast.error('Please fill all required fields');
      return false;
    }
    const phoneDigits = form.phone.replace(/\D/g, '');
    if (!(phoneDigits.length === 10 || (phoneDigits.length === 12 && phoneDigits.startsWith('91')))) {
      toast.error('Please enter a valid 10-digit phone number');
      return false;
    }
    if (!/^\d{6}$/.test(form.pincode.trim())) {
      toast.error('Please enter a valid 6-digit pincode');
      return false;
    }
    if (form.email.trim() && !/^\S+@\S+\.\S+$/.test(form.email.trim())) {
      toast.error('Please enter a valid email address');
      return false;
    }
    return true;
  }

  async function placeOrder() {
    if (submitting) return;
    if (items.length === 0) { toast.error('Your cart is empty'); return; }
    if (!validateForm()) return;
    if (shipping === null) { toast.error('Shipping is still being calculated, please wait'); return; }

    setSubmitting(true);

    const stockOk = await validateStockBeforeOrder();
    if (!stockOk) {
      setSubmitting(false);
      return;
    }

    const orderItems = buildOrderItems();
    const customer = { name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim() };

    try {
      if (paymentMethod === 'razorpay') {
        const orderRes = await fetch('/api/payment/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: orderItems,
            customer,
            shippingAddress: form,
            couponCode: coupon,
            expectedTotal: total
          })
        });
        const orderData = await orderRes.json();
        if (!orderRes.ok) {
          toast.error(orderData.error || 'Payment gateway error');
          if (orderRes.status === 409) setShippingRefresh((n) => n + 1);
          setSubmitting(false);
          return;
        }

        if (!window.Razorpay) {
          toast.error('Payment window failed to load. Please refresh and try again.');
          setSubmitting(false);
          return;
        }

        const rzp = new window.Razorpay({
          key: orderData.keyId,
          amount: orderData.order.amount,
          currency: 'INR',
          name: 'Subham stores',
          order_id: orderData.order.id,
          prefill: { name: customer.name, contact: customer.phone, email: customer.email },
          theme: { color: NAVY_DARK },
          handler: async function (response) {
            try {
              const finalRes = await fetch('/api/orders', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  items: orderItems,
                  customer,
                  shippingAddress: form,
                  couponCode: coupon,
                  paymentMethod: 'razorpay',
                  razorpayOrderId: response.razorpay_order_id,
                  razorpayPaymentId: response.razorpay_payment_id,
                  razorpaySignature: response.razorpay_signature
                })
              });
              const finalData = await finalRes.json();
              if (finalRes.ok) {
                clearCart();
                router.push(`/order-success/${finalData.order._id}`);
                return;
              }
            } catch (err) {
              console.error('Order confirmation failed', err);
            } finally {
              setSubmitting(false);
            }

            // Payment succeeded but confirmation failed; the webhook will
            // still create the order from the stored pending payload.
            toast.error(
              `Payment received — confirming your order. If it doesn't appear shortly, contact support with payment ID ${response.razorpay_payment_id}.`,
              { duration: 8000 }
            );
            clearCart();
            router.push('/');
          },
          modal: { ondismiss: () => setSubmitting(false) }
        });
        rzp.on?.('payment.failed', (resp) => {
          toast.error(resp?.error?.description || 'Payment failed. Please try again.');
          setSubmitting(false);
        });
        rzp.open();
      } else {
        const res = await fetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: orderItems,
            customer,
            shippingAddress: form,
            couponCode: coupon,
            paymentMethod: 'cod'
          })
        });
        const data = await res.json();
        if (res.ok) { clearCart(); router.push(`/order-success/${data.order._id}`); }
        else { toast.error(data.error || 'Could not place order'); }
        setSubmitting(false);
      }
    } catch {
      toast.error('Something went wrong. Please try again.');
      setSubmitting(false);
    }
  }

  const placeOrderDisabled = submitting || shippingLoading || checkingStock || shipping === null || items.length === 0;

  const amountToFreeShipping =
    freeShippingAbove !== null && freeShippingAbove > 0
      ? freeShippingAbove - discountedSubtotal
      : 0;
  const showFreeShippingBanner = shipping !== null && shipping > 0 && amountToFreeShipping > 0;

  return (
    <div className="max-w-5xl mx-auto px-5 sm:px-8 py-8 sm:py-14" style={{ background: PAPER }}>
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="afterInteractive" />

      <h1 className="text-[24px] sm:text-[28px]" style={{ fontFamily: FONT_SERIF, color: INK }}>
        Checkout
      </h1>
      <div className="mt-3 mb-8 h-[2px] w-12" style={{ background: GOLD }} />

      {showFreeShippingBanner && (
        <div
          className="text-sm py-3 px-4 mb-8"
          style={{ background: CREAM, color: INK, border: `1px solid ${LINE}`, borderLeft: `3px solid ${GOLD}`, borderRadius: '3px' }}
        >
          Add <strong style={{ color: NAVY }}>{formatINR(amountToFreeShipping)}</strong> more to get{' '}
          <strong>free shipping</strong>
        </div>
      )}

      <div className="flex flex-col gap-10 md:grid md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] md:gap-12 md:items-start">

        {/* Left: shipping form */}
        <div>
          <h2 className={sectionHeadClass} style={{ fontFamily: FONT_SERIF, color: INK }}>Shipping details</h2>
          <div className="space-y-3">
            <SSRKInput placeholder="Full Name *" autoComplete="name" value={form.name} onChange={(e) => update('name', e.target.value)} />
            <SSRKInput placeholder="Phone Number *" type="tel" inputMode="numeric" autoComplete="tel" value={form.phone} onChange={(e) => update('phone', e.target.value)} />
            <SSRKInput placeholder="Email (optional)" type="email" autoComplete="email" value={form.email} onChange={(e) => update('email', e.target.value)} />
            <SSRKInput placeholder="Address Line 1 *" autoComplete="address-line1" value={form.line1} onChange={(e) => update('line1', e.target.value)} />
            <SSRKInput placeholder="Address Line 2" autoComplete="address-line2" value={form.line2} onChange={(e) => update('line2', e.target.value)} />
            <div className="grid grid-cols-2 gap-3">
              <input
                placeholder="City *"
                autoComplete="address-level2"
                value={form.city}
                onChange={(e) => update('city', e.target.value)}
                className={inputClass}
              />
              <select
                autoComplete="address-level1"
                value={form.state}
                onChange={(e) => update('state', e.target.value)}
                className={`${inputClass} ${form.state ? '' : 'text-[#102A56]/45'}`}
              >
                <option value="">State *</option>
                {INDIAN_STATES.map((s) => (
                  <option key={s} value={s} className="text-[#071A3A]">{s}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input
                placeholder="Pincode *"
                inputMode="numeric"
                maxLength={6}
                autoComplete="postal-code"
                value={form.pincode}
                onChange={(e) => update('pincode', e.target.value.replace(/\D/g, ''))}
                className={inputClass}
              />
              <input
                placeholder="Landmark"
                value={form.landmark}
                onChange={(e) => update('landmark', e.target.value)}
                className={inputClass}
              />
            </div>
          </div>
        </div>

        {/* Right: summary card */}
        <aside
          className="p-5 sm:p-6 md:sticky md:top-6"
          style={{ background: SURFACE, border: `1px solid ${LINE}`, borderTop: `3px solid ${GOLD}`, borderRadius: '3px' }}
        >
          <h2 className={sectionHeadClass} style={{ fontFamily: FONT_SERIF, color: INK }}>Order summary</h2>

          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {items.map((i, idx) => (
              <div key={idx} className="flex justify-between text-sm py-1 gap-2" style={{ color: INK_SOFT }}>
                <span className="truncate">
                  {i.name} ({[i.color, i.size, i.sleeveType, i.zipType, i.pantOption?.name, i.shawlOption?.name].filter(Boolean).join('/')}) ×{i.qty}
                </span>
                <span className="shrink-0" style={{ color: INK }}>{formatINR(i.price * i.qty)}</span>
              </div>
            ))}
          </div>

          {/* Coupon */}
          <div className="mt-4 flex gap-2">
            <input
              placeholder="Coupon code"
              value={coupon}
              onChange={(e) => setCoupon(e.target.value)}
              className={inputClass}
            />
            <button
              type="button"
              onClick={applyCoupon}
              className="shrink-0 px-4 text-sm border rounded-[3px] transition-colors hover:bg-[#C9A227] hover:text-[#071A3A]"
              style={{ borderColor: GOLD, color: NAVY }}
            >
              Apply
            </button>
          </div>

          <div style={{ height: '1px', background: LINE }} className="my-4" />

          <div className="space-y-1.5 text-sm">
            <div className="flex justify-between" style={{ color: INK_SOFT }}>
              <span>Subtotal</span>
              <span>{formatINR(subtotal)}</span>
            </div>
            {safeDiscount > 0 && (
              <div className="flex justify-between" style={{ color: NAVY }}>
                <span>Discount</span>
                <span>−{formatINR(safeDiscount)}</span>
              </div>
            )}
            <div className="flex justify-between" style={{ color: INK_SOFT }}>
              <span>Shipping</span>
              <span>
                {shippingLoading
                  ? <span style={{ opacity: 0.6 }}>Calculating…</span>
                  : shipping === 0
                    ? <span style={{ color: NAVY, fontWeight: 500 }}>Free</span>
                    : shipping !== null
                      ? formatINR(shipping)
                      : <span style={{ opacity: 0.6 }}>—</span>
                }
              </span>
            </div>
          </div>

          <div className="flex justify-between items-baseline mt-3 pt-3 text-base" style={{ borderTop: `1px solid ${NAVY}` }}>
            <span style={{ color: INK }}>Total</span>
            <span className="text-xl" style={{ color: NAVY, fontFamily: FONT_SERIF }}>{total !== null ? formatINR(total) : '—'}</span>
          </div>

          {/* Payment method */}
          <div className="mt-6">
            <h2 className={sectionHeadClass} style={{ fontFamily: FONT_SERIF, color: INK }}>Payment method</h2>
            <label
              className="flex items-center gap-3 text-sm cursor-pointer px-4 py-3"
              style={{
                color: INK,
                background: PAPER,
                border: `1px solid ${paymentMethod === 'razorpay' ? GOLD : LINE}`,
                borderRadius: '3px',
              }}
            >
              <input
                type="radio"
                checked={paymentMethod === 'razorpay'}
                onChange={() => setPaymentMethod('razorpay')}
                className="w-4 h-4"
                style={{ accentColor: NAVY }}
              />
              Pay Online (Cards / UPI / Netbanking)
            </label>
          </div>

          <button
            onClick={placeOrder}
            disabled={placeOrderDisabled}
            className="w-full mt-6 py-3.5 text-sm font-medium rounded-[4px] border transition-colors
                       bg-[#071A3A] text-[#E6D39A] border-[#C9A227]
                       hover:bg-[#C9A227] hover:text-[#071A3A]
                       disabled:bg-[#F8F6EF] disabled:border-[#E6D39A] disabled:text-[#102A56]/45 disabled:cursor-not-allowed
                       focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C9A227]"
          >
            {submitting
              ? (checkingStock ? 'Checking stock…' : 'Placing Order…')
              : shippingLoading
                ? 'Calculating shipping…'
                : total !== null
                  ? `Place Order — ${formatINR(total)}`
                  : 'Place Order'
            }
          </button>
        </aside>
      </div>
    </div>
  );
}