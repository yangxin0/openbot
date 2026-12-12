import { useEffect, useRef, useState } from "react";
import { type ChatPicture, usePicture } from "../../client/chat-pictures.ts";
import { nameParts, sizeLabel } from "../../shared/message-files.ts";
import { Icon } from "../icons.tsx";
import { PictureWait } from "./ChatPicture.tsx";

/** A file to look at: where it comes from, its name, and whose it is. */
export interface OpenFile {
  /** Fetched and kept like a picture of the chat. */
  file: ChatPicture;
  name: string;
  caption: string;
}

/** The phone apps cannot save a file from a page yet. */
const IN_PHONE_APP = "openbotApp" in window;

/**
 * What a file's card says (the canvas's "A file in a message" board): its name and its size,
 * never its text. A long name gives way in the middle, so the kind of file stays in sight.
 */
export function FileCardText({ name, bytes }: { name: string; bytes: number }) {
  const [start, end] = nameParts(name);
  return (
    <>
      <Icon name="file" size={20} />
      <span className="file-card-text">
        <span className="file-name" title={name}>
          <span className="file-name-start">{start}</span>
          {end ? <span className="file-name-end">{end}</span> : null}
        </span>
        <span className="file-size">{sizeLabel(bytes)}</span>
      </span>
    </>
  );
}

/**
 * A text file of the chat over the window, in the picture's view: as plain text, exactly as it
 * is. It is fetched when it is opened and kept on this device, like a picture.
 */
export function FileView({ open, onClose }: { open: OpenFile; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const state = usePicture(open.file, true, true);
  const src = state.status === "here" ? state.src : null;
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  // Its bytes are here: read them as the text they are.
  useEffect(() => {
    if (!src) return;
    let gone = false;
    fetch(src)
      .then((r) => r.text())
      .then((t) => {
        if (!gone) setText(t);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [src]);

  function save() {
    if (!src) return;
    const a = document.createElement("a");
    a.href = src;
    a.download = open.name;
    a.click();
  }

  // The dialog's own close gives the keyboard back to where it was in the chat.
  const leave = () => dialog.current?.close();

  return (
    <dialog
      ref={dialog}
      className="picture-dialog file-dialog"
      aria-label={open.name}
      onClose={(e) => e.target === dialog.current && onClose()}
    >
      <div className="picture-top">
        <span className="picture-caption">
          <b>{open.name}</b>
          {open.caption}
        </span>
        <span />
        <span className="picture-end">
          {text === null || IN_PHONE_APP ? null : (
            <button type="button" className="round-icon dark" aria-label="Save" title="Save" onClick={save}>
              <Icon name="download" />
            </button>
          )}
          <button type="button" className="round-icon dark" aria-label="Close" title="Close" onClick={leave}>
            <Icon name="close" />
          </button>
        </span>
      </div>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it natively; the click is for beside the file */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: as above */}
      <div className="file-area" onClick={(e) => e.target === e.currentTarget && leave()}>
        {text === null ? (
          <div className="file-wait">
            <PictureWait picture={open.file} state={state} what="file" />
          </div>
        ) : (
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a long file is scrolled with the keyboard too
          <pre className="file-sheet" tabIndex={0}>
            {text}
          </pre>
        )}
      </div>
    </dialog>
  );
}
