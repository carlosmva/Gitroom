export type PreviewKind = 'image' | 'pdf';

/** Mirrors `preview_content_type` in the backend; anything else gets the text diff only. */
const KIND_BY_EXTENSION: Record<string, PreviewKind> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  bmp: 'image',
  ico: 'image',
  tif: 'image',
  tiff: 'image',
  heic: 'image',
  svg: 'image',
  pdf: 'pdf',
};

function extension(file: string): string {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function previewKind(file: string): PreviewKind | null {
  return KIND_BY_EXTENSION[extension(file)] ?? null;
}

/** SVG is text: it gets a line diff as well as a picture. */
export function hasTextDiff(file: string): boolean {
  const kind = previewKind(file);
  return kind === null || extension(file) === 'svg';
}
