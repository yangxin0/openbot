import { copy, Modal } from "../ui.tsx";

/** What to run on a computer, seen from another device: a program is never added from far away. */
export function CommandDialog({ title, text, command, onClose }: { title: string; text: string; command: string; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="stack">
        <p>{text}</p>
        <div className="command-line">
          <code>{command}</code>
          <button type="button" className="pill small" onClick={() => copy(command)}>
            Copy
          </button>
        </div>
        <div className="row-buttons end">
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
