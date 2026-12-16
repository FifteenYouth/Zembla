import { ImageOff, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { attachmentImageData } from "../../ipc/client";

const t = zhCN.agent;

export function AttachmentThumbnail({
  workId,
  path,
  name,
}: {
  workId: string;
  path: string;
  name: string;
}) {
  const frame = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>();
  useEffect(() => {
    let active = true;
    const load = () => {
      void attachmentImageData(workId, path).then(
        (data) => {
          if (active) setSrc(data.data_url);
        },
        () => {
          if (active) setSrc(null);
        },
      );
    };
    // Keep long histories from decoding every screenshot when opening a conversation.
    let observer: IntersectionObserver | undefined;
    if (frame.current && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver((entries) => {
        if (active && entries.some((entry) => entry.isIntersecting)) {
          observer?.disconnect();
          load();
        }
      });
      observer.observe(frame.current);
    } else {
      load();
    }
    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [path, workId]);

  return (
    <span
      ref={frame}
      title={path}
      className="grid h-18 w-24 place-items-center overflow-hidden rounded-lg border border-line bg-bg-subtle text-ink-soft"
    >
      {src ? (
        <img
          src={src}
          alt={name}
          decoding="async"
          draggable={false}
          onError={() => setSrc(null)}
          className="h-full min-h-0 w-full min-w-0 object-contain"
        />
      ) : src === null ? (
        <span
          className="flex flex-col items-center gap-1 text-[11px]"
          role="img"
          aria-label={t.thumbnailUnavailable + " " + name}
        >
          <ImageOff size={17} aria-hidden="true" />
          {t.thumbnailUnavailable}
        </span>
      ) : (
        <LoaderCircle
          size={16}
          className="motion-safe:animate-spin"
          aria-label={t.thumbnailLoading}
        />
      )}
    </span>
  );
}
