import type { Ref } from "react";
import Image from "next/image";
import styles from "./SpatialEntrance.module.css";

export default function EntrancePortrait({ portraitRef }: { portraitRef: Ref<HTMLElement> }) {
  return <figure ref={portraitRef} className={styles.portrait} data-entrance-portrait>
    <div className={styles.portraitFrame}>
      <Image
        src="/images/entrance-alpine-detail.webp"
        alt="Sameer as Napoleon, pointing over the Alps from a rearing horse wearing gold Codex face armor."
        width={1070}
        height={1470}
        unoptimized
        priority
      />
    </div>
  </figure>;
}
