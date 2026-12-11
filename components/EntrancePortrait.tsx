import type { Ref } from "react";
import { preload } from "react-dom";
import small from "./entrance-art/alpine-535.avif";
import desktop from "./entrance-art/alpine-768.avif";
import medium from "./entrance-art/alpine-1070.avif";
import large from "./entrance-art/alpine-1605.avif";
import extraLarge from "./entrance-art/alpine-2140.avif";
import fallback from "./entrance-art/alpine-1070.webp";
import styles from "./SpatialEntrance.module.css";

const portraitSources = [small, desktop, medium, large, extraLarge]
  .map(({ src, width }) => `${src} ${width}w`)
  .join(", ");
// Allow for the frame's matting and its available height in the desktop grid.
const portraitSizes = [
  "(max-width: 650px) and (orientation: portrait) min(402px, 75vw)",
  "(min-width: 1100px) and (min-height: 600px) min(702px, 40vw, 66vh)",
  "min(702px, 40vw, 60vh)",
].join(", ");

export default function EntrancePortrait({ portraitRef }: { portraitRef: Ref<HTMLElement> }) {
  preload(medium.src, {
    as: "image", type: "image/avif", fetchPriority: "high",
    imageSrcSet: portraitSources, imageSizes: portraitSizes,
  });
  return <figure ref={portraitRef} className={styles.portrait} data-entrance-portrait>
    <div className={styles.portraitFrame}>
      <picture>
        <source type="image/avif" srcSet={portraitSources} sizes={portraitSizes} />
        <img
          src={fallback.src}
          alt="Sameer as Napoleon, pointing over the Alps from a rearing horse wearing gold Codex face armor."
          width={fallback.width}
          height={fallback.height}
          fetchPriority="high"
          decoding="async"
        />
      </picture>
    </div>
  </figure>;
}
