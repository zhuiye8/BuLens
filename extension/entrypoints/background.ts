import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import type { CaptureImageRole } from '../utils/collector';

interface FetchImagesRequest {
  type: 'BUYLENS_FETCH_IMAGES';
  items: Array<{ url: string; role: CaptureImageRole }>;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Decodes AVIF / WebP / PNG / JPEG natively inside the Chromium service worker via
 * createImageBitmap + OffscreenCanvas and transcodes into JPEG (or PNG for small text labels).
 * Eliminates AVIF rejection in pure-Go imgproc without spoofing any headers.
 */
async function transcodeBlobIfNeeded(
  blob: Blob,
  contentType: string,
  role: CaptureImageRole,
): Promise<{ mime: string; buf: ArrayBuffer; ext: string; transcoded: boolean }> {
  const lowerCT = contentType.toLowerCase();
  const isAVIF = lowerCT.includes('avif');
  const isWebP = lowerCT.includes('webp');
  const needsTranscode =
    isAVIF ||
    isWebP ||
    (!lowerCT.includes('jpeg') && !lowerCT.includes('jpg') && !lowerCT.includes('png'));

  if (!needsTranscode) {
    return {
      mime: lowerCT.includes('png') ? 'image/png' : 'image/jpeg',
      buf: await blob.arrayBuffer(),
      ext: lowerCT.includes('png') ? 'png' : 'jpg',
      transcoded: false,
    };
  }

  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      throw new Error('no 2d context');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    const preferPNG =
      (role === 'tag' || role === 'size_chart') && canvas.width * canvas.height <= 1280 * 1600;
    const outMime = preferPNG ? 'image/png' : 'image/jpeg';
    const outBlob = await canvas.convertToBlob({ type: outMime, quality: preferPNG ? undefined : 0.9 });
    return {
      mime: outMime,
      buf: await outBlob.arrayBuffer(),
      ext: preferPNG ? 'png' : 'jpg',
      transcoded: true,
    };
  } catch {
    return {
      mime: lowerCT.split(';')[0] || 'image/jpeg',
      buf: await blob.arrayBuffer(),
      ext: 'jpg',
      transcoded: false,
    };
  }
}

export default defineBackground(() => {
  // Open persistent Side Panel directly when user clicks the toolbar icon (zero tab-switch workflow!).
  const sp = (
    globalThis as {
      chrome?: {
        sidePanel?: { setPanelBehavior?: (opts: { openPanelOnActionClick: boolean }) => Promise<void> };
      };
    }
  ).chrome?.sidePanel;
  if (sp?.setPanelBehavior) {
    sp.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }

  browser.runtime.onMessage.addListener((rawMsg, _sender, sendResponse) => {
    const msg = rawMsg as FetchImagesRequest | undefined;
    if (msg?.type !== 'BUYLENS_FETCH_IMAGES') return false;

    (async () => {
      const results: Array<{ name: string; role: CaptureImageRole; data_base64: string }> = [];
      let failedCount = 0;
      let transcodedCount = 0;
      const items = (msg.items || []).slice(0, 8);

      let encodedBytes = 0;
      const load = async (item: FetchImagesRequest['items'][number], index: number) => {
        const resp = await fetch(item.url, { credentials: 'omit', signal: AbortSignal.timeout(5000) });
        const ct = resp.headers.get('content-type') || '';
        if (
          !resp.ok ||
          !ct.startsWith('image/') ||
          Number(resp.headers.get('content-length')) > 16 * 1024 * 1024
        )
          throw Error('无法读取图片');
        const blob = await resp.blob();
        if (blob.size < 4096 || blob.size > 16 * 1024 * 1024) throw Error('图片大小不合适');
        const norm = await transcodeBlobIfNeeded(blob, ct, item.role);
        return { norm, index, role: item.role };
      };
      // Retain evidence priority while reading up to three CDN images concurrently.
      for (let start = 0; start < items.length; start += 3) {
        const batch = await Promise.allSettled(
          items.slice(start, start + 3).map((item, i) => load(item, start + i)),
        );
        for (const result of batch) {
          if (result.status === 'rejected') {
            failedCount++;
            continue;
          }
          const { norm, index, role } = result.value;
          const length = Math.ceil(norm.buf.byteLength / 3) * 4;
          if (encodedBytes + length > 36 * 1024 * 1024) {
            failedCount++;
            continue;
          }
          encodedBytes += length;
          if (norm.transcoded) transcodedCount++;
          results.push({
            name: role + '_' + index + '.' + norm.ext,
            role,
            data_base64: 'data:' + norm.mime + ';base64,' + arrayBufferToBase64(norm.buf),
          });
        }
      }
      sendResponse({ images: results, failedCount, transcodedCount });
    })();

    return true;
  });
});
