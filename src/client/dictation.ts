// Dictating into a message, in both apps (the web app's composer; the phone app's, PLAN 160h3): the system's speech
// recognition behind the Web Speech API (a browser's own; on the phone, expo-speech-recognition's), what you say
// coming in after what was there, live as you speak.

/** The Web Speech API's SpeechRecognition, as far as dictating uses it. */
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
}

/** Said when the microphone (or speech recognition) is not allowed. */
export const ALLOW_THE_MICROPHONE = "Allow the microphone to dictate.";

/** The errors that mean it is not allowed. */
export const notAllowed = (error: string) => error === "not-allowed" || error === "service-not-allowed";

/** Why it stopped by itself, in the system's words (a phone's says more than a code). */
export const dictationStopped = (error: string, message?: string) => `Dictation stopped: ${(message?.trim() || error).replace(/\.$/, "")}.`;

/**
 * Listens into a text: what was there (`before`), then what you say, given to `show` as it comes; `ended` gets what
 * was said when it stops (by `stop()`, or by itself), `failed` the error that stopped it.
 */
export function listenInto(
  rec: Recognition,
  o: {
    lang: string;
    continuous: boolean;
    before: string;
    show(text: string): void;
    ended(said: string): void;
    failed(error: string, message?: string): void;
  },
) {
  rec.lang = o.lang;
  rec.continuous = o.continuous;
  rec.interimResults = true;
  const before = o.before.trim();
  const join = (...parts: string[]) => parts.filter(Boolean).join(" ");
  let said = "";
  // A browser lists every result so far in each event. The phone's lists only the newest: on an iPhone the whole
  // session's words so far, on Android only the part since the last final one. Finals that a later event leaves out
  // (and does not go on from) were said, and are kept.
  let earlier = "";
  let last = { text: "", final: false, one: false };
  rec.onresult = (e) => {
    let finals = "";
    let interim = "";
    let final = true;
    for (let i = 0; i < e.results.length; i++) {
      const r = e.results[i];
      if (!r) continue;
      if (r.isFinal) finals += r[0].transcript;
      else {
        interim += r[0].transcript;
        final = false;
      }
    }
    const now = (finals + interim).trim();
    const one = e.results.length === 1;
    if (one && last.one && last.final && last.text && !now.startsWith(last.text)) earlier = join(earlier, last.text);
    last = { text: now, final, one };
    said = join(earlier, now);
    o.show(join(before, said));
  };
  rec.onerror = (e) => o.failed(e.error, e.message);
  rec.onend = () => o.ended(said);
  rec.start();
}
