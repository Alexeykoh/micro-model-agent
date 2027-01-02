import type { AppConfig } from "../../config/types";
import type { ContextManager } from "../context/manager";
import type { SessionLogger } from "../session-logger";
import type { OnMeta } from "../types";
import { t } from "../../i18n/index";
import { join } from "path";

/**
 * Фиксирует пользовательское сообщение хода: прикрепляет pending-картинки,
 * сохраняет их в сессию и явно сообщает в чате, что изображение уходит
 * провайдеру (напоминание о DLP-политике изображений).
 */
export function recordUserInput(opts: {
  contextManager: ContextManager;
  config: AppConfig;
  slog: SessionLogger;
  input: string;
  onMeta?: OnMeta;
  /** Каталог <session>/images, куда persistUserImages сохранил вложения. */
  attachmentDir?: string;
}): void {
  const { contextManager, config, slog, input, onMeta, attachmentDir } = opts;
  const pendingImages =
    typeof contextManager.getPendingImages === "function" ? contextManager.getPendingImages() : [];
  contextManager.addMessage({ role: "user", content: input });
  const imageUrls = pendingImages.flatMap((p) =>
    p.type === "image_url" && p.image_url.url ? [p.image_url.url] : [],
  );
  const userImageRefs = imageUrls.length
    ? slog.persistUserImages(imageUrls, {
        maxCount: config.images?.maxCount ?? 30,
        maxBytes: config.images?.maxBytes ?? 104_857_600,
      })
    : undefined;
  slog.logUser(input, userImageRefs);
  if (userImageRefs?.length && attachmentDir) {
    const paths = userImageRefs.map((r) => join(attachmentDir, r.file)).join(", ");
    contextManager.addMessage({
      role: "user",
      content: `<attachments>${t("image.attached_path_hint", { paths })}</attachments>`,
    });
  }
  if (pendingImages.length > 0) {
    const allowed = config.security?.dataPolicy?.allowImagesToExternal === true;
    const notice = t(allowed ? "image.external_notice" : "image.external_notice_off", {
      provider: config.provider.active || config.provider.type,
    });
    onMeta?.(notice, "notice");
    slog.logDirective("image_egress", notice);
  }
}
