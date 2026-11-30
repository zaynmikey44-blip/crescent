export type MediaVariant = 'card' | 'detail' | 'thumb';

function isInternalMediaUrl(url: string): boolean {
  return url.startsWith('/api/media/') && !url.includes('?');
}

export function getOptimizedImageUrl(url: string, width?: number): string {
  if (!url) return '';
  if (!width || !isInternalMediaUrl(url)) return url;
  return `${url}?w=${width}`;
}

export function getResponsiveImageProps(
  url: string,
  variant: MediaVariant = 'card'
): {
  src: string;
  srcSet?: string;
  sizes?: string;
} {
  if (!url) return { src: '' };
  if (!isInternalMediaUrl(url)) {
    return { src: url };
  }

  if (variant === 'thumb') {
    return {
      src: `${url}?w=320`,
      srcSet: `${url}?w=320 320w, ${url}?w=480 480w`,
      sizes: '96px',
    };
  }

  if (variant === 'detail') {
    return {
      src: `${url}?w=960`,
      srcSet: `${url}?w=640 640w, ${url}?w=960 960w, ${url}?w=1200 1200w`,
      sizes: '(max-width: 1024px) 100vw, 58vw',
    };
  }

  return {
    src: `${url}?w=640`,
    srcSet: `${url}?w=480 480w, ${url}?w=640 640w, ${url}?w=960 960w`,
    sizes: '(max-width: 640px) 46vw, (max-width: 1024px) 31vw, 23vw',
  };
}
