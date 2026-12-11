// A phone: one screen at a time, the canvas's Phone page (PLAN 159). The same width the styles call a phone.

import { useEffect, useState } from "react";

export const PHONE_WIDTH = "(max-width: 680px)";

/** Whether the window is a phone's (narrow), and stays up to date when it changes. */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE_WIDTH).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE_WIDTH);
    const changed = () => setPhone(query.matches);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  return phone;
}
