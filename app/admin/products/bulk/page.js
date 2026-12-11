'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { X, UploadCloud, Loader2, Plus, Upload } from 'lucide-react';

export default function BulkAddProductsPage() {
  const router = useRouter();
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState('');
  const [categorySizes, setCategorySizes] = useState([]);

  const [skuPrefix, setSkuPrefix] = useState(''); // short code used to build SKUs, e.g. "MT" -> MT001
  const [description, setDescription] = useState('');
  const [fabric, setFabric] = useState('');
  const [weight, setWeight] = useState(''); // DEFAULT grams per piece, used for shipping
  const [price, setPrice] = useState(''); // default price for every size
  const [compareAtPrice, setCompareAtPrice] = useState('');
  const [stockBySize, setStockBySize] = useState({}); // { S: 10, M: 10, ... }
  const [priceBySize, setPriceBySize] = useState({}); // { S: '', XL: '1299', ... } blank = use default price
  const [weightBySize, setWeightBySize] = useState({}); // { S: '', XL: '320', ... } blank = use default weight

  // Applies to every product created in this batch
  const [isReadyToShip, setIsReadyToShip] = useState(false);

  // Per-product shipping override, applied to every product in this batch.
  const [shippingMode, setShippingMode] = useState('default');
  const [shippingFee, setShippingFee] = useState('');

  const [sleeveOptions, setSleeveOptions] = useState([]);
  const [zipOptions, setZipOptions] = useState([]);

  const [sizeChart, setSizeChart] = useState([]);
  const [sizeChartUploading, setSizeChartUploading] = useState(false);

  // Fallback for categories that have no predefined sizes configured
  const [manualSizeName, setManualSizeName] = useState('');
  const [manualSizeStock, setManualSizeStock] = useState('');
  const [manualSizePrice, setManualSizePrice] = useState('');
  const [manualSizeWeight, setManualSizeWeight] = useState('');
  const [manualSizes, setManualSizes] = useState([]); // [{ size, stock, price, weight }]

  const [files, setFiles] = useState([]); // File[]
  const [previews, setPreviews] = useState([]); // objectURL[]
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    fetch('/api/categories')
      .then((r) => r.json())
      .then((d) => setCategories(d.categories || []))
      .catch(() => toast.error('Failed to load categories'));
  }, []);

  const selectedCategory = categories.find((c) => c._id === category);
  const titlePreview = (selectedCategory?.name || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '') || 'CATEGORY';

  useEffect(() => {
    const cat = categories.find((c) => c._id === category);
    const sizes = cat?.sizes || [];
    setCategorySizes(sizes);
    setStockBySize(Object.fromEntries(sizes.map((s) => [s, ''])));
    setPriceBySize(Object.fromEntries(sizes.map((s) => [s, ''])));
    setWeightBySize(Object.fromEntries(sizes.map((s) => [s, ''])));
    setManualSizes([]);
    setManualSizeName('');
    setManualSizeStock('');
    setManualSizePrice('');
    setManualSizeWeight('');
  }, [category, categories]);

  function toggleSleeveOption(opt) {
    setSleeveOptions((prev) => (prev.includes(opt) ? prev.filter((o) => o !== opt) : [...prev, opt]));
  }

  function toggleZipOption(opt) {
    setZipOptions((prev) => (prev.includes(opt) ? prev.filter((o) => o !== opt) : [...prev, opt]));
  }

  function handleFilesChange(e) {
    const selected = Array.from(e.target.files || []);
    setFiles((prev) => [...prev, ...selected]);
    setPreviews((prev) => [...prev, ...selected.map((f) => URL.createObjectURL(f))]);
    e.target.value = '';
  }

  function removeImage(idx) {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
    setPreviews((prev) => prev.filter((_, i) => i !== idx));
  }

  function addManualSize() {
    const name = manualSizeName.trim().toUpperCase();
    if (!name) return toast.error('Enter a size name (e.g. S, M, Free Size)');
    if (manualSizes.some((s) => s.size === name)) return toast.error('That size is already added');
    if (Number(manualSizeWeight) < 0) return toast.error('Weight cannot be negative');
    setManualSizes((prev) => [
      ...prev,
      {
        size: name,
        stock: manualSizeStock || '0',
        price: manualSizePrice || '',
        weight: manualSizeWeight || '',
      },
    ]);
    setManualSizeName('');
    setManualSizeStock('');
    setManualSizePrice('');
    setManualSizeWeight('');
  }

  function removeManualSize(name) {
    setManualSizes((prev) => prev.filter((s) => s.size !== name));
  }

  async function uploadImage(file) {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch('/api/upload', { method: 'POST', body: formData });
    if (!res.ok) throw new Error(`Failed to upload ${file.name}`);
    const data = await res.json();
    return data.url;
  }

  async function handleSizeChartFilesChange(e) {
    const selected = Array.from(e.target.files || []);
    if (selected.length === 0) return;

    setSizeChartUploading(true);
    try {
      const uploaded = [];
      for (const file of selected) {
        const url = await uploadImage(file);
        uploaded.push(url);
      }
      setSizeChart((prev) => [...prev, ...uploaded]);
      toast.success(`${uploaded.length} size chart image${uploaded.length > 1 ? 's' : ''} uploaded`);
    } catch (err) {
      toast.error(err.message || 'Failed to upload size chart');
    } finally {
      setSizeChartUploading(false);
      e.target.value = '';
    }
  }

  function removeSizeChartImage(idx) {
    setSizeChart((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setResult(null);

    if (!category) return toast.error('Select a category');
    if (!skuPrefix.trim()) return toast.error('Enter a SKU code (e.g. MT)');
    if (!price || Number(price) <= 0) return toast.error('Enter a valid price');
    if (weight !== '' && Number(weight) < 0) return toast.error('Weight cannot be negative');
    if (shippingMode === 'fixed' && shippingFee === '') return toast.error('Enter the fixed shipping fee per piece');
    if (files.length === 0) return toast.error('Add at least one image');

    // A size is included when stock, a price, or a weight was entered for it.
    // price/weight 0 = "use the default above".
    const fromPredefined = Object.entries(stockBySize)
      .filter(([size, stock]) =>
        stock !== '' ||
        (priceBySize[size] ?? '') !== '' ||
        (weightBySize[size] ?? '') !== ''
      )
      .map(([size, stock]) => ({
        size,
        stock: Number(stock) || 0,
        price: Number(priceBySize[size]) || 0,
        weight: Number(weightBySize[size]) || 0,
      }));

    const fromManual = manualSizes.map((s) => ({
      size: s.size,
      stock: Number(s.stock) || 0,
      price: Number(s.price) || 0,
      weight: Number(s.weight) || 0,
    }));

    const sizes = [...fromPredefined, ...fromManual];

    if (sizes.length === 0) {
      if (categorySizes.length === 0) {
        return toast.error('This category has no sizes configured — add a size manually below, or set sizes on the category first.');
      }
      return toast.error('Enter stock for at least one size');
    }

    if (sizes.some((s) => s.price < 0)) return toast.error('Size prices cannot be negative');
    if (sizes.some((s) => s.weight < 0)) return toast.error('Size weights cannot be negative');

    // Every size needs a weight — its own, or the default.
    if (!(Number(weight) > 0) && sizes.some((s) => !(s.weight > 0))) {
      return toast.error('Enter a default weight, or a weight for every size');
    }

    setSubmitting(true);
    try {
      const imageUrls = [];
      for (const file of files) {
        const url = await uploadImage(file);
        imageUrls.push(url);
      }

      const res = await fetch('/api/products/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          skuPrefix,
          description,
          fabric,
          weight: Number(weight) || 0,
          price: Number(price),
          compareAtPrice: Number(compareAtPrice) || 0,
          sizes,
          images: imageUrls,
          isReadyToShip,
          sizeChart,
          sleeveOptions,
          zipOptions,
          shipping: { mode: shippingMode, fee: shippingMode === 'fixed' ? Number(shippingFee) || 0 : 0 },
        }),
      });

      let data;
      try {
        data = await res.json();
      } catch {
        throw new Error(`Server returned an unexpected response (status ${res.status})`);
      }

      if (!res.ok) throw new Error(data.error || `Bulk upload failed (status ${res.status})`);

      setResult(data);
      if (data.createdCount > 0) {
        toast.success(`${data.createdCount} product${data.createdCount > 1 ? 's' : ''} created`);
      }
      if (data.errors?.length) {
        toast.error(`${data.errors.length} item(s) skipped — see details below`);
      }
    } catch (err) {
      toast.error(err.message || 'Something went wrong');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-3xl">
      <h1 className="font-display text-2xl font-bold text-brand-magenta mb-1">Bulk Add Products</h1>
      <p className="text-sm text-brand-ink/50 mb-6">
        One category, description, fabric, weight and shipping rule applied to every product. Each image you upload
        becomes its own product — titles are generated automatically from the category, and SKUs from the code below.
        Pant/Shawl add-ons and state-wise shipping rules can be set afterward from each product's own edit page.
      </p>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-brand-ink/10 outline-none"
              required
            >
              <option value="">Select category...</option>
              {categories.map((c) => (
                <option key={c._id} value={c._id}>{c.name}</option>
              ))}
            </select>
            {category && (
              <p className="text-xs text-brand-ink/40 mt-1">
                Titles auto-generate as {titlePreview}001, {titlePreview}002...
              </p>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">SKU code</label>
            <input
              value={skuPrefix}
              onChange={(e) => setSkuPrefix(e.target.value)}
              placeholder="e.g. MT"
              className="w-full px-3 py-2 text-sm rounded-lg border border-brand-ink/10 outline-none"
              required
            />
            <p className="text-xs text-brand-ink/40 mt-1">
              SKUs auto-generate as {skuPrefix ? skuPrefix.toUpperCase() : 'MT'}001, {skuPrefix ? skuPrefix.toUpperCase() : 'MT'}002...
            </p>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Price (default for all sizes)</label>
            <input
              type="number"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-brand-ink/10 outline-none"
              required
            />
            <p className="text-xs text-brand-ink/40 mt-1">
              Sizes with their own price below override this.
            </p>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Compare-at price (optional)</label>
            <input
              type="number"
              value={compareAtPrice}
              onChange={(e) => setCompareAtPrice(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-brand-ink/10 outline-none"
            />
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Fabric</label>
            <input
              value={fabric}
              onChange={(e) => setFabric(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-brand-ink/10 outline-none"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Default weight per piece (grams)</label>
            <input
              type="number"
              min="0"
              value={weight}
              onChange={(e) => setWeight(e.target.value)}
              placeholder="e.g. 250"
              className="w-full px-3 py-2 text-sm rounded-lg border border-brand-ink/10 outline-none"
            />
            <p className="text-xs text-brand-ink/40 mt-1">
              Used to calculate shipping. Sizes with their own weight below override this.
            </p>
          </div>
        </div>

        {/* Shipping — applied to every product in this batch */}
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Shipping (applied to every product)</label>
            <select
              value={shippingMode}
              onChange={(e) => setShippingMode(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-brand-ink/10 outline-none"
            >
              <option value="default">Default (store rates)</option>
              <option value="free">Free shipping</option>
              <option value="fixed">Fixed fee per piece</option>
            </select>
          </div>
          {shippingMode === 'fixed' && (
            <div>
              <label className="block text-sm font-medium mb-1">Fee per piece (₹)</label>
              <input
                type="number"
                min="0"
                value={shippingFee}
                onChange={(e) => setShippingFee(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-brand-ink/10 outline-none"
              />
            </div>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">Description</label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            className="w-full px-3 py-2 text-sm rounded-lg border border-brand-ink/10 outline-none"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-2">Sleeve Type Options (optional)</label>
            <div className="flex flex-wrap gap-3">
              {['Full Sleeve', 'Half Sleeve', 'Elbow Sleeve', 'Sleeveless'].map((opt) => (
                <label key={opt} className="flex items-center gap-1.5 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sleeveOptions.includes(opt)}
                    onChange={() => toggleSleeveOption(opt)}
                    className="w-4 h-4"
                  />
                  {opt}
                </label>
              ))}
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium mb-2">Zip Type Options (optional)</label>
            <div className="flex flex-wrap gap-3">
              {['With Zip', 'Without Zip'].map((opt) => (
                <label key={opt} className="flex items-center gap-1.5 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={zipOptions.includes(opt)}
                    onChange={() => toggleZipOption(opt)}
                    className="w-4 h-4"
                  />
                  {opt}
                </label>
              ))}
            </div>
          </div>
        </div>

        {/* Size chart — optional, shared across every product in this batch */}
        <div>
          <label className="block text-sm font-medium mb-1">
            Size chart images (optional — applied to every product in this batch; falls back to the category's size chart if left empty)
          </label>
          <div className="grid grid-cols-4 sm:grid-cols-6 gap-3">
            {sizeChart.map((url, idx) => (
              <div key={idx} className="relative aspect-square rounded-md overflow-hidden bg-brand-ink/5">
                <img src={url} alt="" className="w-full h-full object-cover" />
                <button
                  type="button"
                  onClick={() => removeSizeChartImage(idx)}
                  className="absolute top-1 right-1 w-5 h-5 bg-black/60 rounded-full flex items-center justify-center text-white"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={sizeChartUploading}
              onClick={() => document.getElementById('bulk-size-chart-input')?.click()}
              className="aspect-square rounded-md border-2 border-dashed border-brand-ink/20 flex flex-col items-center justify-center gap-1 text-brand-ink/40 hover:border-brand-magenta/40 disabled:opacity-50"
            >
              {sizeChartUploading ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
              <span className="text-[10px]">{sizeChartUploading ? 'Uploading…' : 'Add'}</span>
            </button>
          </div>
          <input
            id="bulk-size-chart-input"
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={handleSizeChartFilesChange}
          />
        </div>

        <label className="flex items-center gap-2 text-sm cursor-pointer w-fit">
          <input
            type="checkbox"
            checked={isReadyToShip}
            onChange={(e) => setIsReadyToShip(e.target.checked)}
            className="w-4 h-4"
          />
          Mark all products in this batch as "Ready to Ship"
        </label>

        {categorySizes.length > 0 && (
          <div>
            <label className="block text-sm font-medium mb-1">Stock, price &amp; weight per size (applies to every product)</label>
            <p className="text-xs text-brand-ink/40 mb-2">
              Leave a size's price empty to use the default price ({price ? `₹${price}` : 'set above'}), and its
              weight empty to use the default weight ({weight ? `${weight} g` : 'set above'}).
            </p>
            <div className="flex flex-col gap-2">
              {categorySizes.map((size) => (
                <div key={size} className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold w-10">{size}</span>
                  <input
                    type="number"
                    min="0"
                    value={stockBySize[size] ?? ''}
                    onChange={(e) => setStockBySize((prev) => ({ ...prev, [size]: e.target.value }))}
                    placeholder="Stock"
                    className="w-20 px-2 py-1.5 text-sm rounded-lg border border-brand-ink/10 outline-none"
                  />
                  <input
                    type="number"
                    min="0"
                    value={priceBySize[size] ?? ''}
                    onChange={(e) => setPriceBySize((prev) => ({ ...prev, [size]: e.target.value }))}
                    placeholder="Price ₹"
                    className="w-24 px-2 py-1.5 text-sm rounded-lg border border-brand-ink/10 outline-none"
                  />
                  <input
                    type="number"
                    min="0"
                    value={weightBySize[size] ?? ''}
                    onChange={(e) => setWeightBySize((prev) => ({ ...prev, [size]: e.target.value }))}
                    placeholder="Weight g"
                    className="w-24 px-2 py-1.5 text-sm rounded-lg border border-brand-ink/10 outline-none"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {category && categorySizes.length === 0 && (
          <div className="border border-brand-gold/40 bg-brand-gold/5 rounded-lg p-3">
            <p className="text-sm font-medium mb-1">No sizes configured for this category</p>
            <p className="text-xs text-brand-ink/50 mb-3">
              Add sizes here for this batch, or go to Categories and set sizes so this shows automatically next time.
              Price and weight are optional — empty uses the default.
            </p>

            <div className="flex flex-wrap items-end gap-2 mb-3">
              <div>
                <label className="block text-xs text-brand-ink/50 mb-1">Size</label>
                <input
                  value={manualSizeName}
                  onChange={(e) => setManualSizeName(e.target.value)}
                  placeholder="e.g. S, Free Size"
                  className="w-32 px-2 py-1.5 text-sm rounded-lg border border-brand-ink/10 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-brand-ink/50 mb-1">Stock</label>
                <input
                  type="number"
                  min="0"
                  value={manualSizeStock}
                  onChange={(e) => setManualSizeStock(e.target.value)}
                  placeholder="0"
                  className="w-24 px-2 py-1.5 text-sm rounded-lg border border-brand-ink/10 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-brand-ink/50 mb-1">Price ₹</label>
                <input
                  type="number"
                  min="0"
                  value={manualSizePrice}
                  onChange={(e) => setManualSizePrice(e.target.value)}
                  placeholder="Optional"
                  className="w-28 px-2 py-1.5 text-sm rounded-lg border border-brand-ink/10 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-brand-ink/50 mb-1">Weight g</label>
                <input
                  type="number"
                  min="0"
                  value={manualSizeWeight}
                  onChange={(e) => setManualSizeWeight(e.target.value)}
                  placeholder="Optional"
                  className="w-28 px-2 py-1.5 text-sm rounded-lg border border-brand-ink/10 outline-none"
                />
              </div>
              <button
                type="button"
                onClick={addManualSize}
                className="flex items-center gap-1 text-sm border rounded-lg px-3 py-1.5 hover:border-brand-magenta transition-colors"
              >
                <Plus size={14} /> Add
              </button>
            </div>

            {manualSizes.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {manualSizes.map((s) => (
                  <span
                    key={s.size}
                    className="flex items-center gap-1 text-xs bg-white border border-brand-ink/10 rounded-full px-2 py-1"
                  >
                    {s.size}: {s.stock}
                    {s.price ? ` · ₹${s.price}` : ''}
                    {s.weight ? ` · ${s.weight} g` : ''}
                    <button type="button" onClick={() => removeManualSize(s.size)}>
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        <div>
          <label className="block text-sm font-medium mb-2">
            Images ({files.length} selected — one product per image)
          </label>
          <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-brand-ink/15 rounded-lg py-8 cursor-pointer text-brand-ink/50 hover:border-brand-magenta/40">
            <UploadCloud size={22} />
            <span className="text-sm">Click to select images</span>
            <input type="file" accept="image/*" multiple onChange={handleFilesChange} className="hidden" />
          </label>

          {previews.length > 0 && (
            <div className="grid grid-cols-4 sm:grid-cols-6 gap-3 mt-4">
              {previews.map((src, idx) => (
                <div key={idx} className="relative aspect-square rounded-md overflow-hidden bg-brand-ink/5">
                  <img src={src} alt="" className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => removeImage(idx)}
                    className="absolute top-1 right-1 w-5 h-5 bg-black/60 rounded-full flex items-center justify-center text-white"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <button type="submit" disabled={submitting} className="btn-primary flex items-center gap-2 text-sm disabled:opacity-60">
          {submitting && <Loader2 size={16} className="animate-spin" />}
          {submitting ? 'Creating products...' : `Create ${files.length || ''} Product${files.length === 1 ? '' : 's'}`}
        </button>
      </form>

      {result && (
        <div className="mt-6 card-soft p-4 text-sm">
          <p className="font-medium mb-2">{result.createdCount} product(s) created.</p>
          {result.errors?.length > 0 && (
            <div className="text-brand-ink/60">
              <p className="font-medium text-brand-magenta mb-1">Skipped:</p>
              <ul className="list-disc pl-5 space-y-0.5">
                {result.errors.map((e, i) => (
                  <li key={i}>{e.name}: {e.error}</li>
                ))}
              </ul>
            </div>
          )}
          <button onClick={() => router.push('/admin/products')} className="mt-3 text-brand-magenta underline text-sm">
            Go to product list
          </button>
        </div>
      )}
    </div>
  );
}