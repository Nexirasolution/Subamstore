import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import sharp from 'sharp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// ── Limits ────────────────────────────────────────────────────────────────
// No size limit for images (PNG, JPG, WebP, AVIF, GIF, ...): whatever the
// size, they are compressed and uploaded. Videos stay capped because they
// are buffered in memory and cannot be compressed here.
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_WIDTH = 1920;
const TARGET_BYTES = 400 * 1024;          // aim for output under ~400 KB
const QUALITY_STEPS = [80, 72, 64, 56, 48];
const WIDTH_STEPS = [1920, 1600, 1280, 1024];

// SVG is vector, so leave it as is.
const PASSTHROUGH_IMAGES = new Set(['image/svg+xml']);

// Some browsers / drag-drop sources send an empty file.type (it happens with
// PNGs). Fall back to the file extension so those uploads are not rejected.
const EXT_TO_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

const r2 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

function safeExt(name) {
  return name?.includes('.')
    ? name.split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5)
    : '';
}

// Compress to WebP (keeps PNG transparency). The big original is decoded and
// downscaled ONCE into a raw pixel buffer; the quality/width retries then run
// on that small buffer, so even a 100 MB PNG is only decoded a single time.
async function compressImage(input, animated) {
  // Animated GIFs: keep the animation, a single pass only.
  if (animated) {
    return sharp(input, { failOn: 'none', limitInputPixels: false, animated: true })
      .resize({ width: MAX_IMAGE_WIDTH, withoutEnlargement: true })
      .webp({ quality: QUALITY_STEPS[2], effort: 4 })
      .toBuffer();
  }

  const { data, info } = await sharp(input, {
    failOn: 'none',
    limitInputPixels: false,
    sequentialRead: true,
  })
    .rotate() // apply EXIF orientation, strips metadata (incl. GPS)
    .resize({ width: MAX_IMAGE_WIDTH, withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const rawOpts = { raw: { width: info.width, height: info.height, channels: info.channels } };
  let best = null;

  for (const width of WIDTH_STEPS) {
    for (const quality of QUALITY_STEPS) {
      const out = await sharp(data, rawOpts)
        .resize({ width, withoutEnlargement: true })
        .webp({ quality, alphaQuality: Math.min(quality + 10, 100), effort: 4 })
        .toBuffer();

      if (!best || out.length < best.length) best = out;
      if (out.length <= TARGET_BYTES) return out;
    }
  }
  return best; // smallest we could get
}

export async function POST(req) {
  let formData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: 'Invalid upload' }, { status: 400 });
  }

  const file = formData.get('file');
  const rawFolder = formData.get('folder') || 'uploads';

  if (!file || typeof file === 'string') {
    return NextResponse.json({ error: 'No file' }, { status: 400 });
  }

  let ext = safeExt(file.name);
  const type = file.type || EXT_TO_MIME[ext] || '';
  const isImage = type.startsWith('image/');
  const isVideo = type.startsWith('video/');

  if (!isImage && !isVideo) {
    return NextResponse.json({ error: 'Only images and videos can be uploaded' }, { status: 415 });
  }

  // Size limit applies to videos only; images are always compressed.
  if (isVideo && file.size > MAX_VIDEO_BYTES) {
    return NextResponse.json(
      { error: `Video too large (max ${Math.round(MAX_VIDEO_BYTES / 1024 / 1024)} MB)` },
      { status: 413 }
    );
  }

  const folder =
    String(rawFolder)
      .replace(/[^a-zA-Z0-9/_-]/g, '')
      .split('/')
      .filter(Boolean)
      .join('/') || 'uploads';

  let body = Buffer.from(await file.arrayBuffer());
  let contentType = type || 'application/octet-stream';

  // ── Always compress images (PNG, JPG, WebP, AVIF, GIF) ──
  if (isImage && !PASSTHROUGH_IMAGES.has(type)) {
    try {
      body = await compressImage(body, type === 'image/gif');
      contentType = 'image/webp';
      ext = 'webp';
    } catch (err) {
      console.error('Image processing failed:', err);
      return NextResponse.json({ error: 'Invalid or unsupported image' }, { status: 400 });
    }
  }

  const key = `${folder}/${randomUUID()}${ext ? `.${ext}` : ''}`;

  try {
    await r2.send(
      new PutObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );

    return NextResponse.json({
      url: `${process.env.R2_PUBLIC_URL.replace(/\/$/, '')}/${key}`,
      publicId: key,
    });
  } catch (err) {
    console.error('R2 upload failed:', err);
    return NextResponse.json({ error: 'Upload failed' }, { status: 500 });
  }
}