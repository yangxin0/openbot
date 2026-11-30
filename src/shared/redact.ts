// Hides vault values in text: tool output, live output and logs. Used by the
// computer agent (first) and the server (again, before anything is stored).

export interface Redaction {
  /** The secret to hide. */
  value: string;
  /** What appears instead, for example {{vault:github-token}}. */
  label: string;
}

/** Values shorter than this are not hidden; they would mangle ordinary output. */
const MIN_LENGTH = 2;

export class Redactor {
  private readonly pairs: Redaction[];
  private readonly longest: number;
  private pending = "";

  constructor(pairs: Redaction[] = []) {
    // Longest first, so a value that contains another is hidden whole.
    this.pairs = pairs.filter((p) => p.value.length >= MIN_LENGTH).sort((a, b) => b.value.length - a.value.length);
    this.longest = this.pairs.reduce((n, p) => Math.max(n, p.value.length), 0);
  }

  get active(): boolean {
    return this.pairs.length > 0;
  }

  /** A whole string. */
  text(s: string): string {
    let out = s;
    for (const p of this.pairs) if (out.includes(p.value)) out = out.split(p.value).join(p.label);
    return out;
  }

  /**
   * One chunk of a stream. Holds back the last few characters, which may be
   * the start of a value that the next chunk completes.
   */
  push(chunk: string): string {
    if (!this.active) return chunk;
    this.pending += chunk;
    let cut = this.pending.length - (this.longest - 1);
    if (cut <= 0) return "";
    // Never cut through a value: move the cut to its start.
    for (let moved = true; moved; ) {
      moved = false;
      for (const { value } of this.pairs) {
        for (let i = this.pending.indexOf(value); i !== -1 && i < cut; i = this.pending.indexOf(value, i + 1)) {
          if (i + value.length > cut) {
            cut = i;
            moved = true;
          }
        }
      }
    }
    const out = this.text(this.pending.slice(0, cut));
    this.pending = this.pending.slice(cut);
    return out;
  }

  /** The rest of the stream. */
  flush(): string {
    const out = this.text(this.pending);
    this.pending = "";
    return out;
  }
}
