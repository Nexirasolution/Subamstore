import { NextResponse } from 'next/server';
import { dbConnect } from '@/lib/mongodb';
import Product from '@/models/Product';
import Category from '@/models/Category';
import slugify from 'slugify';
import { requireAdmin } from '@/lib/apiAuth';
import { minProductPrice } from '@/lib/price';

// POST /api/products/bulk
// body: {
//   category, skuPrefix, description, fabric,
//   weight (DEFAULT grams per piece; optional if every size has its own weight),
//   variantWeight (grams; optional, stored on the variant),
//   price, compareAtPrice,
//   sizes: [{ size, stock, price?, weight? }],  // price/weight 0 or empty = use the default
//   images: [url, url, ...], tags,
//   isReadyToShip, sizeChart: [url, url, ...],
//   sleeveOptions: [...], zipOptions: [...],
//   shipping: { mode: 'default' | 'free' | 'fixed', fee }
// }
// Creates ONE product per image.
// Weight used for shipping: size.weight → variant.weight → product.weight → store default.
export const POST = requireAdmin(async (req) => {
  try {
    await dbConnect();
    const body = await req.json();

    const {
      category,
      skuPrefix,
      description = '',
      fabric = '',
      weight = 0,
      variantWeight = 0,
      price,
      compareAtPrice = 0,
      sizes = [],
      images = [],
      tags = [],
      isReadyToShip = false,
      sizeChart = [],
      sleeveOptions = [],
      zipOptions = [],
      shipping = {},
    } = body;

    if (!category) {
      return NextResponse.json({ error: 'Category is required' }, { status: 400 });
    }
    if (!skuPrefix?.trim()) {
      return NextResponse.json({ error: 'SKU code is required' }, { status: 400 });
    }
    if (!Array.isArray(images) || images.length === 0) {
      return NextResponse.json({ error: 'At least one image is required' }, { status: 400 });
    }
    if (!price || Number(price) <= 0) {
      return NextResponse.json({ error: 'Price is required' }, { status: 400 });
    }
    if (Number(weight) < 0 || Number(variantWeight) < 0) {
      return NextResponse.json({ error: 'Weight cannot be negative' }, { status: 400 });
    }

    const productWeight = Math.max(0, Number(weight) || 0);
    const varWeight = Math.max(0, Number(variantWeight) || 0);

    // Each size keeps its own optional price and weight (0 = use the default).
    const sizeEntries = (sizes || [])
      .filter((s) => s.size)
      .map((s) => ({
        size: s.size,
        stock: Number(s.stock) || 0,
        price: Math.max(0, Number(s.price) || 0),
        weight: Math.max(0, Number(s.weight) || 0),
      }));
    if (sizeEntries.length === 0) {
      return NextResponse.json({ error: 'At least one size with stock is required' }, { status: 400 });
    }

    // Every size must resolve to some weight so shipping can be calculated.
    if (!(productWeight > 0) && !(varWeight > 0) && sizeEntries.some((s) => !(s.weight > 0))) {
      return NextResponse.json(
        { error: 'Enter a default weight, or a weight for every size' },
        { status: 400 }
      );
    }

    const sizeChartImages = Array.isArray(sizeChart)
      ? sizeChart.filter(Boolean)
      : (sizeChart ? [sizeChart] : []);

    const ALLOWED_SLEEVE = ['Full Sleeve', 'Half Sleeve', 'Elbow Sleeve', 'Sleeveless'];
    const ALLOWED_ZIP = ['With Zip', 'Without Zip'];
    const sleeveOptionsClean = Array.isArray(sleeveOptions)
      ? sleeveOptions.filter((s) => ALLOWED_SLEEVE.includes(s))
      : [];
    const zipOptionsClean = Array.isArray(zipOptions)
      ? zipOptions.filter((z) => ALLOWED_ZIP.includes(z))
      : [];

    // Shipping override — validated so a bad value can't fail the whole batch.
    const ALLOWED_SHIP = ['default', 'free', 'fixed'];
    const shippingMode = ALLOWED_SHIP.includes(shipping?.mode) ? shipping.mode : 'default';
    const shippingClean = {
      mode: shippingMode,
      fee: shippingMode === 'fixed' ? Math.max(0, Number(shipping?.fee) || 0) : 0,
      stateRules: [],
    };

    const cat = await Category.findById(category);
    if (!cat) return NextResponse.json({ error: 'Category not found' }, { status: 404 });

    // --- Title code: auto-derived from the category name ---
    const titleCode = (cat.name || 'PRODUCT')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (!titleCode) {
      return NextResponse.json(
        { error: 'Category name must contain letters/numbers to generate a title' },
        { status: 400 }
      );
    }

    // --- SKU code: admin-typed short code, e.g. "MT" ---
    const skuCode = skuPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!skuCode) {
      return NextResponse.json({ error: 'SKU code must contain letters/numbers' }, { status: 400 });
    }

    // Continue title numbering from the highest existing TITLECODE### in this category
    const existingTitles = await Product.find({
      category: cat._id,
      name: { $regex: `^${titleCode}\\d+$`, $options: 'i' },
    }).select('name');

    let maxTitleNum = 0;
    const titleNumRe = new RegExp(`^${titleCode}(\\d+)$`, 'i');
    for (const p of existingTitles) {
      const match = p.name.match(titleNumRe);
      if (match) maxTitleNum = Math.max(maxTitleNum, parseInt(match[1], 10));
    }

    // Continue SKU numbering from the highest existing SKUCODE### (global)
    const existingSkus = await Product.find({
      sku: { $regex: `^${skuCode}\\d+$`, $options: 'i' },
    }).select('sku');

    let maxSkuNum = 0;
    const skuNumRe = new RegExp(`^${skuCode}(\\d+)$`, 'i');
    for (const p of existingSkus) {
      const match = p.sku?.match(skuNumRe);
      if (match) maxSkuNum = Math.max(maxSkuNum, parseInt(match[1], 10));
    }

    const created = [];
    const errors = [];

    for (let i = 0; i < images.length; i++) {
      const titleNum = maxTitleNum + i + 1;
      const name = `${titleCode}${String(titleNum).padStart(3, '0')}`; // e.g. SILKSAREES001
      const slug = slugify(name, { lower: true });

      const skuNum = maxSkuNum + i + 1;
      const sku = `${skuCode}${String(skuNum).padStart(3, '0')}`; // e.g. MT001

      try {
        const slugTaken = await Product.findOne({ slug });
        if (slugTaken) {
          errors.push({ name, error: 'A product with this generated name/slug already exists — skipped' });
          continue;
        }

        const skuTaken = await Product.findOne({ sku });
        if (skuTaken) {
          errors.push({ name, error: `Generated SKU ${sku} already exists — skipped` });
          continue;
        }

        const variant = {
          color: '',
          colorHex: '#000000',
          images: [images[i]],
          price: Number(price),
          compareAtPrice: Number(compareAtPrice) || 0,
          weight: varWeight,
          sizes: sizeEntries.map((s) => ({ ...s })),
        };

        const product = await Product.create({
          name,
          slug,
          sku,
          description,
          category: cat._id,
          fabric,
          weight: productWeight,
          tags,
          variants: [variant],
          // lowest price across all sizes (used for listing/sorting)
          basePrice: minProductPrice([variant]) || Number(price),
          isReadyToShip: !!isReadyToShip,
          sizeChart: sizeChartImages,
          sleeveOptions: sleeveOptionsClean,
          zipOptions: zipOptionsClean,
          shipping: shippingClean,
        });

        created.push({ id: product._id, name: product.name, sku: product.sku });
      } catch (err) {
        errors.push({ name, error: err.message });
      }
    }

    return NextResponse.json(
      { createdCount: created.length, created, errors },
      { status: created.length ? 201 : 400 }
    );
  } catch (err) {
    console.error('POST /api/products/bulk error:', err);
    return NextResponse.json({ error: err.message || 'Bulk upload failed' }, { status: 500 });
  }
});