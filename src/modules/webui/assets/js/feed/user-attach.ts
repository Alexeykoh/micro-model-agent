// Attachments of the user's own message in the feed: an image thumbnail that
// opens the shared lightbox on click, or a compact file chip. Leaf module
// (dom + i18n + lightbox), so `core.ts` stays under the file-size gate.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import { openLightbox } from "../lightbox.js";

/** One attachment: a clickable thumbnail for images, a chip for anything else. */
export function attachmentNode(src: string): HTMLElement {
  if (isImageSrc(src)) {
    const caption = t("web.card.attached_image");
    const img = document.createElement("img");
    img.className = "uimg";
    img.alt = caption;
    img.loading = "lazy";
    img.src = src;
    img.tabIndex = 0;
    img.setAttribute("role", "button");
    img.setAttribute("aria-label", caption);
    img.addEventListener("click", () => openLightbox(src, caption));
    img.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openLightbox(src, caption);
      }
    });
    return img;
  }
  const chip = el("div", "u-file");
  chip.appendChild(icon("file", "u-file-ico"));
  chip.appendChild(el("span", "u-file-name", attachmentLabel(src)));
  return chip;
}

function isImageSrc(src: string): boolean {
  // data URLs: only `data:image/*` is an image; other data mimes are files.
  if (/^data:/i.test(src)) return /^data:image\//i.test(src);
  // everything else (absolute, relative `/api/sessions/.../a.png`, or a path)
  // is decided by its extension.
  return /\.(png|jpe?g|gif|webp|bmp|svg|avif|tiff?)(\?|#|$)/i.test(src);
}

function attachmentLabel(src: string): string {
  const data = /^data:([^;,]+)/i.exec(src);
  if (data) return data[1];
  const clean = src.split(/[?#]/)[0];
  return clean.split(/[\\/]/).pop() || src;
}
