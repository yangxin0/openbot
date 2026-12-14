import { type CSSProperties, useEffect, useRef, useState } from "react";
import { type ChatPicture, type PictureState, retryPicture, sizeText, usePicture } from "../../client/chat-pictures.ts";
import { useStore } from "../../client/store.ts";
import { Icon } from "../icons.tsx";

/** A picture on its way shows its word and its line only after this long: a quick one just appears. */
const QUIET_MS = 1000;

/** Whether `ms` have passed since `since` (a time of `performance.now()`); it says so when they have. */
function usePassed(since: number | null, ms: number): boolean {
  const [, tick] = useState(0);
  const left = since === null ? null : since + ms - performance.now();
  useEffect(() => {
    if (left === null || left <= 0) return;
    const t = setTimeout(() => tick((n) => n + 1), left);
    return () => clearTimeout(t);
  }, [left]);
  return left !== null && left <= 0;
}

/**
 * What a picture's place shows while the picture is not there (the canvas's "A picture that
 * is still loading" board): nothing for a second, then a word and a thin line that grows;
 * or that it could not load, with one way out. An opened file's place says the same of a
 * file ("A file in a message").
 */
export function PictureWait({
  picture,
  state,
  what = "picture",
}: {
  picture: ChatPicture;
  state: PictureState;
  what?: "picture" | "file";
}) {
  const sizes = useStore((s) => s.pictureSizes) && what === "picture";
  const late = usePassed(state.status === "loading" ? state.since : null, QUIET_MS);
  const icon = what === "file" ? "file" : "image";
  if (state.status === "failed")
    return (
      <span className="picture-wait failed" role="status">
        <Icon name={icon} size={18} />
        <span>Couldn't load the {what}.</span>
        <button
          type="button"
          className="small"
          onClick={(e) => {
            e.stopPropagation();
            // A file was opened by hand, so it does not wait its turn behind pictures.
            retryPicture(picture, what === "file");
          }}
        >
          Try again
        </button>
      </span>
    );
  if (state.status !== "loading" || !late) return <span className="picture-wait" />;
  return (
    <span className="picture-wait" role="status">
      <Icon name={icon} size={18} />
      <span>Loading {what}…</span>
      {sizes ? <span className="picture-wait-size">{sizeText(state.got, picture.bytes)}</span> : null}
      <span className="picture-wait-line" style={{ width: `${Math.min(100, (100 * state.got) / Math.max(1, picture.bytes))}%` }} />
    </span>
  );
}

/**
 * A picture in a chat: its place is there at once, in the picture's own shape, so nothing
 * jumps; the picture is fetched when the place comes into view. A click opens it large.
 */
export function ChatPictureView({
  picture,
  alt,
  kind,
  most = 300,
  onOpen,
}: {
  picture: ChatPicture;
  alt: string;
  /** One you sent (small, at the end of your side), a step's (as wide as it is), or one the bot sent you. */
  kind: "sent" | "step" | "bot";
  /** How wide one the bot sent is at most: 300 alone, less beside others. */
  most?: number;
  onOpen: () => void;
}) {
  const place = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  const state = usePicture(picture, seen);

  useEffect(() => {
    const el = place.current;
    if (!el || seen) return;
    // A little before it scrolls into view. A folded step is not in view.
    const watch = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "200px" });
    watch.observe(el);
    return () => watch.disconnect();
  }, [seen]);

  // The place has the picture's shape before the picture is there. One you sent is at most 220 high.
  const { width, height } = picture;
  const shape: CSSProperties | undefined =
    width && height
      ? {
          width: `min(100%, ${Math.round(kind === "sent" ? width * Math.min(1, 220 / height) : kind === "bot" ? Math.min(width, most) : width)}px)`,
          aspectRatio: `${width} / ${height}`,
        }
      : undefined;
  const name = `chat-picture ${kind}${shape ? "" : " unsized"}${state.status === "here" ? " here" : ""}`;

  if (state.status === "failed")
    return (
      <span ref={place} className={name} style={shape}>
        <PictureWait picture={picture} state={state} />
      </span>
    );
  return (
    <span ref={place} className={name} style={shape}>
      <button type="button" className="picture-button" onClick={onOpen} aria-label={state.status === "here" ? undefined : alt}>
        {state.status === "here" ? (
          <img className={kind === "step" ? "tool-image" : undefined} src={state.src} alt={alt} />
        ) : (
          <PictureWait picture={picture} state={state} />
        )}
      </button>
    </span>
  );
}
