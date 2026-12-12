import { fmtDuration } from "../state";

export interface ScrubMeta {
  videoId: string;
  duration: number | null;
  baseSrc: string;
}

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function parseFailedBuckets(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(raw.split(",").filter(Boolean));
}

function addFailedBucket(thumbEl: HTMLElement, bucket: string) {
  const set = parseFailedBuckets(thumbEl.dataset.scrubFailed);
  set.add(bucket);
  thumbEl.dataset.scrubFailed = [...set].join(",");
}

function getBucketSrc(videoId: string, baseSrc: string, bucket: string): string {
  if (bucket === "1") return `https://i.ytimg.com/vi/${videoId}/1.jpg`;
  if (bucket === "2") return `https://i.ytimg.com/vi/${videoId}/2.jpg`;
  if (bucket === "3") return `https://i.ytimg.com/vi/${videoId}/3.jpg`;
  return baseSrc;
}

export function attachHoverScrub(
  container: HTMLElement,
  thumbSelector: string,
  resolveMeta: (thumbEl: HTMLElement) => ScrubMeta | null
): void {
  if (!container || container.dataset.scrubBound === "1") return;
  container.dataset.scrubBound = "1";

  container.addEventListener("mousemove", (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    const thumbEl = target?.closest<HTMLElement>(thumbSelector);
    if (!thumbEl || !container.contains(thumbEl)) return;

    const meta = resolveMeta(thumbEl);
    if (!meta || !YT_ID_RE.test(meta.videoId) || !meta.baseSrc) return;

    const img = thumbEl.querySelector<HTMLImageElement>("img");
    if (!img) return;

    if (thumbEl.dataset.scrubVid !== meta.videoId) {
      delete thumbEl.dataset.scrubFailed;
      delete thumbEl.dataset.scrubFrame;
      thumbEl.dataset.scrubVid = meta.videoId;
    }
    thumbEl.dataset.scrubBase = meta.baseSrc;

    const rect = thumbEl.getBoundingClientRect();
    const ratio = Math.min(0.999, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const bucket = ratio < 0.25 ? "0" : ratio < 0.5 ? "1" : ratio < 0.75 ? "2" : "3";

    const failed = parseFailedBuckets(thumbEl.dataset.scrubFailed);
    const effectiveBucket = failed.has(bucket) ? "0" : bucket;
    const desiredSrc = getBucketSrc(meta.videoId, meta.baseSrc, effectiveBucket);

    if (thumbEl.dataset.scrubFrame !== effectiveBucket) {
      thumbEl.dataset.scrubFrame = effectiveBucket;
      if (effectiveBucket !== "0") {
        const boundVid = meta.videoId;
        img.onerror = () => {
          if (thumbEl.dataset.scrubVid !== boundVid) return;
          const activeBucket = thumbEl.dataset.scrubFrame;
          if (!activeBucket || activeBucket === "0") return;
          addFailedBucket(thumbEl, activeBucket);
          thumbEl.dataset.scrubFrame = "0";
          const fallback = thumbEl.dataset.scrubBase || meta.baseSrc;
          if (fallback && img.src !== fallback) {
            img.src = fallback;
          }
        };
      }
      if (img.src !== desiredSrc) {
        img.src = desiredSrc;
      }
    }

    let track = thumbEl.querySelector<HTMLElement>(".scrub-track");
    if (!track) {
      track = document.createElement("div");
      track.className = "scrub-track";
      thumbEl.appendChild(track);
    }
    track.style.display = "block";
    track.style.width = `${(ratio * 100).toFixed(1)}%`;

    if (meta.duration !== null && meta.duration > 0) {
      const durEl = thumbEl.querySelector<HTMLElement>(".vcard-dur");
      const durW = durEl && durEl.offsetWidth > 0 ? durEl.offsetWidth + 6 : 0;
      const maxTimeW = Math.max(0, Math.floor(rect.width - 16 - durW));
      if (maxTimeW < 24) {
        thumbEl.querySelector(".scrub-time")?.remove();
      } else {
        let timeEl = thumbEl.querySelector<HTMLElement>(".scrub-time");
        if (!timeEl) {
          timeEl = document.createElement("span");
          timeEl.className = "scrub-time";
          thumbEl.appendChild(timeEl);
        }
        timeEl.style.display = "block";
        timeEl.style.maxWidth = `${maxTimeW}px`;
        timeEl.style.overflow = "hidden";
        timeEl.style.textOverflow = "ellipsis";
        timeEl.style.whiteSpace = "nowrap";
        timeEl.textContent = fmtDuration(meta.duration * ratio);
      }
    } else {
      thumbEl.querySelector(".scrub-time")?.remove();
    }
  });

  container.addEventListener("mouseout", (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    const thumbEl = target?.closest<HTMLElement>(thumbSelector);
    if (!thumbEl || !container.contains(thumbEl)) return;

    if (e.relatedTarget && thumbEl.contains(e.relatedTarget as Node)) return;

    const meta = resolveMeta(thumbEl);
    const baseSrc = meta?.baseSrc || thumbEl.dataset.scrubBase || "";
    const img = thumbEl.querySelector<HTMLImageElement>("img");
    if (img && baseSrc && img.src !== baseSrc) {
      img.src = baseSrc;
    }

    delete thumbEl.dataset.scrubFrame;
    delete thumbEl.dataset.scrubFailed;
    delete thumbEl.dataset.scrubBase;
    delete thumbEl.dataset.scrubVid;

    thumbEl.querySelector(".scrub-track")?.remove();
    thumbEl.querySelector(".scrub-time")?.remove();
  });
}
