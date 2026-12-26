import { UnprocessableEntityException } from "@nestjs/common";

const canvasImport = () => import("@napi-rs/canvas");

/** The longest side of a preview, in pixels: sharp in the expense page's preview on a high-density screen. */
const MAX_SIDE = 1000;

export const NO_PREVIEW_MESSAGE = "This file has no preview. Open it to see it.";

/** The first page of a PDF as a JPEG. A damaged or password-protected PDF has none (422). */
export async function pdfFirstPage(bytes: Buffer): Promise<Buffer> {
  const { getDocumentProxy, renderPageAsImage } = await import("unpdf");
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes));
    const viewport = (await pdf.getPage(1)).getViewport({ scale: 1 });
    const scale = Math.min(2, MAX_SIDE / Math.max(viewport.width, viewport.height));
    const png = await renderPageAsImage(pdf, 1, { canvasImport, scale });
    // A page can be transparent where nothing is drawn; paper is white, in dark mode too.
    const { createCanvas, loadImage } = await canvasImport();
    const page = await loadImage(Buffer.from(png));
    const canvas = createCanvas(page.width, page.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(page, 0, 0);
    return await canvas.encode("jpeg", 82);
  } catch {
    throw new UnprocessableEntityException(NO_PREVIEW_MESSAGE);
  } finally {
    await pdf?.loadingTask.destroy().catch(() => undefined);
  }
}

/**
 * The latest previews, by file id: a list of attachments and the page beside
 * it ask for the same ones. A stored file never changes, so neither does its
 * preview. Requests that arrive together share one drawing.
 */
export class PreviewCache {
  private readonly kept = new Map<string, Promise<Buffer>>();
  constructor(private readonly max = 50) {}

  get(id: string, draw: () => Promise<Buffer>): Promise<Buffer> {
    const found = this.kept.get(id);
    if (found) {
      this.kept.delete(id);
      this.kept.set(id, found);
      return found;
    }
    const drawing = draw();
    this.kept.set(id, drawing);
    drawing.catch(() => this.kept.delete(id));
    if (this.kept.size > this.max) this.kept.delete(this.kept.keys().next().value!);
    return drawing;
  }
}
