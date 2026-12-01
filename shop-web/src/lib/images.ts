/**
 * Product images in the right size: the shop makes smaller WebP copies (320-1600 pixels wide,
 * shop/src/lib/thumbnails.ts) and /media/:id?w= serves the smallest wide enough. The browser
 * picks from srcset by the space the image takes (sizes) and the screen's density.
 */
const WIDTHS = [320, 640, 1024, 1600];

/** srcset for a /media/:id address (anything else is returned as is). */
export function srcSet(url: string | null | undefined): string | undefined {
  if (!url || !/^\/media\/\d+$/.test(url)) return undefined;
  return WIDTHS.map((w) => `${url}?w=${w} ${w}w`).join(', ');
}

/** A small copy for thumbnails (e.g. the gallery strip). */
export const sized = (url: string, width: number) => (/^\/media\/\d+$/.test(url) ? `${url}?w=${width}` : url);
