import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ChatPicture, usePicture } from "../../client/chat-pictures.ts";
import { Icon } from "../icons.tsx";
import { PictureWait } from "./ChatPicture.tsx";

/** Pictures to look at: those of one message or step, which of them first, and what they are. */
export interface Pictures {
  /** Those of a message are fetched and kept like in the chat; those not sent yet are already here. */
  pictures: ChatPicture[];
  first: number;
  caption: string;
  /** The saved file's name, without its ending. */
  file: string;
}

/** The phone apps cannot save a file from a page yet. */
const IN_PHONE_APP = "openbotApp" in window;

/** Saves a picture as a file. Through a blob, because Chrome refuses long `data:` addresses. */
async function save(src: string, type: string, name: string) {
  const url = URL.createObjectURL(await (await fetch(src)).blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.${type === "image/jpeg" ? "jpg" : type.slice("image/".length)}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * A picture of the chat over the window: all of it first, its full size on a click. Never a page
 * of its own, because browsers open no `data:` address as a page.
 */
export function PictureView({ pictures, onClose }: { pictures: Pictures; onClose: () => void }) {
  const { caption } = pictures;
  const all = pictures.pictures;
  const [n, setN] = useState(pictures.first);
  /** Where in the picture it was clicked (0 to 1 both ways), at full size. */
  const [full, setFull] = useState<{ x: number; y: number } | null>(null);
  const [own, setOwn] = useState<{ width: number; height: number } | null>(null);
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);
  const [broken, setBroken] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const picture = all[n];
  // The same picture as in the chat: one that is there opens at once, one on its way shows its line.
  const state = usePicture(picture, true);
  const src = state.status === "here" ? state.src : null;
  const many = all.length > 1;

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  const go = useCallback(
    (by: number) => {
      setN((now) => (now + by + all.length) % all.length);
      setFull(null);
      setOwn(null);
      setBroken(false);
    },
    [all.length],
  );

  useEffect(() => {
    if (!many) return;
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      go(e.key === "ArrowLeft" ? -1 : 1);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [many, go]);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setRoom({ width: el.clientWidth, height: el.clientHeight }));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // The room inside the padding (styles.css); a picture smaller than it keeps its own size.
  const scale =
    own && room ? Math.min(1, (room.width - (room.width > 680 ? 2 * SIDE : SIDE)) / own.width, (room.height - BOTTOM) / own.height) : null;
  const grows = scale !== null && scale < 0.999;
  const big = full !== null && grows;

  // Full size shows the spot that was clicked, as near to the middle as it goes.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || !big || !full || !own) return;
    el.scrollLeft = own.width * full.x - el.clientWidth / 2;
    el.scrollTop = own.height * full.y - el.clientHeight / 2;
  }, [big, full, own]);

  // A swipe to the side shows the next one. It is kept from the browser, which would take it for a
  // glide and swallow the next tap (Chrome on Android, Windows and Linux).
  useEffect(() => {
    const el = area.current;
    if (!el || !many || big) return;
    let from: Touch | null = null;
    const side = (t: Touch) => (from ? { x: t.clientX - from.clientX, y: Math.abs(t.clientY - from.clientY) } : { x: 0, y: 0 });
    const start = (e: TouchEvent) => {
      from = e.touches.length === 1 ? e.touches[0] : null;
    };
    const move = (e: TouchEvent) => {
      const by = side(e.touches[0]);
      if (from && Math.abs(by.x) > by.y) e.preventDefault();
    };
    const end = (e: TouchEvent) => {
      const by = side(e.changedTouches[0]);
      from = null;
      if (Math.abs(by.x) > 50 && Math.abs(by.x) > 2 * by.y) go(by.x > 0 ? -1 : 1);
    };
    const cancel = () => {
      from = null;
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", cancel);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", cancel);
    };
  }, [many, big, go]);

  // Waiting for its size, it is there but not seen, so it does not jump.
  const size: CSSProperties =
    own && scale !== null
      ? { width: own.width * (big ? 1 : scale), height: own.height * (big ? 1 : scale) }
      : { visibility: "hidden", position: "absolute" };

  // Still on its way: its place, in its shape when the message said it, as large as fits.
  const fit =
    picture.width && picture.height && room
      ? Math.min(1, (room.width - 2 * SIDE) / picture.width, (room.height - BOTTOM) / picture.height)
      : null;
  const coming: CSSProperties | undefined =
    fit !== null && picture.width && picture.height ? { width: picture.width * fit, height: picture.height * fit } : undefined;

  // The dialog's own close gives the keyboard back to where it was in the chat.
  const leave = () => dialog.current?.close();

  return (
    <dialog ref={dialog} className="picture-dialog" aria-label={caption} onClose={(e) => e.target === dialog.current && onClose()}>
      <div className={many ? "picture-top many" : "picture-top"}>
        <span className="picture-caption">{caption}</span>
        {many ? (
          <span className="picture-count">
            <button type="button" className="round-icon dark" aria-label="Previous picture" onClick={() => go(-1)}>
              <Icon name="back" />
            </button>
            <span aria-live="polite">
              {n + 1} of {all.length}
            </span>
            <button type="button" className="round-icon dark" aria-label="Next picture" onClick={() => go(1)}>
              <Icon name="chevron" />
            </button>
          </span>
        ) : (
          <span />
        )}
        <span className="picture-end">
          {broken || !src || IN_PHONE_APP ? null : (
            <button
              type="button"
              className="round-icon dark"
              aria-label="Save"
              title="Save"
              onClick={() => void save(src, picture.mediaType, many ? `${pictures.file}-${n + 1}` : pictures.file)}
            >
              <Icon name="download" />
            </button>
          )}
          <button type="button" className="round-icon dark" aria-label="Close" title="Close" onClick={leave}>
            <Icon name="close" />
          </button>
        </span>
      </div>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it natively; the click is for beside the picture */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: as above */}
      <div ref={area} className={big ? "picture-area full" : "picture-area"} onClick={(e) => e.target === e.currentTarget && leave()}>
        {broken ? (
          <p className="picture-why">This picture can’t be shown.</p>
        ) : !src ? (
          <div className="picture-coming" style={coming}>
            <PictureWait picture={picture} state={state} />
          </div>
        ) : (
          <button
            type="button"
            className={grows ? "picture-itself grows" : "picture-itself"}
            aria-label={grows ? (big ? "Fit it in the window" : "Show it at full size") : undefined}
            aria-disabled={!grows}
            tabIndex={grows ? 0 : -1}
            onClick={(e) => {
              if (!grows) return;
              if (big) return setFull(null);
              // From the keyboard there is no spot: the middle.
              const r = e.currentTarget.getBoundingClientRect();
              setFull(e.detail ? { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height } : { x: 0.5, y: 0.5 });
            }}
          >
            <img
              key={n}
              src={src}
              alt={many ? `Picture ${n + 1} of ${all.length}` : caption}
              draggable={false}
              style={size}
              onLoad={(e) => setOwn({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
              onError={() => setBroken(true)}
            />
          </button>
        )}
      </div>
    </dialog>
  );
}

/** The room beside (half of it in a narrow window) and under a picture that fits, in CSS pixels. */
const SIDE = 24;
const BOTTOM = 24;
