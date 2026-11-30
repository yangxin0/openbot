import { type ReactNode, useEffect, useRef } from "react";
import type { ComputerDTO } from "../shared/api.ts";

export function Led({ on, title }: { on: boolean; title?: string }) {
  return <span className={on ? "led on" : "led"} role="img" aria-label={title ?? (on ? "online" : "offline")} title={title} />;
}

export function osLabel(c: Pick<ComputerDTO, "platform" | "arch">): string {
  const os = c.platform === "darwin" ? "macOS" : c.platform === "win32" ? "Windows" : c.platform === "linux" ? "Linux" : (c.platform ?? "");
  return [os, c.arch].filter(Boolean).join(" ");
}

export function timeAgo(ms: number | null): string {
  if (!ms) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    // Escape closes a modal dialog natively; the click only handles the backdrop.
    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users close with Escape
    <dialog
      ref={ref}
      className={wide ? "modal wide" : "modal"}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button type="button" className="icon" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed as a child
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function BotMark({ name, color, size = 22 }: { name: string; color: string; size?: number }) {
  return (
    <span className="botmark" style={{ background: color, width: size, height: size, fontSize: size * 0.5 }} aria-hidden="true">
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

export function copy(text: string) {
  void navigator.clipboard?.writeText(text);
}
