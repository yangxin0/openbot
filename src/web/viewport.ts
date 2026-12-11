// The page fills what a phone's keyboard leaves, and stays where it is (PLAN 159a). An iPhone slid the
// whole page up under its keyboard, so the top row went out of sight, and the app was left in the top half
// of the screen afterwards.
//
// What the keyboard leaves, measured in the iPhone Simulator with the app: Safari keeps the window's height
// and makes the visual viewport smaller (scale 1); the app's WebView makes the window smaller and reports
// the keyboard as a zoom of the visual viewport (scale 1.07, the window 819 of 874 points). A pinch zoom
// also makes the visual viewport smaller and leaves the window. So: at scale 1 the visual viewport's
// height, otherwise the window's.

/** Starts fitting the page to what the keyboard leaves; returns how to stop. */
export function fitToViewport(vv: VisualViewport | null = window.visualViewport, root = document.documentElement): () => void {
  const fit = () => {
    const zoomed = !vv || Math.abs(vv.scale - 1) > 0.01;
    root.style.setProperty("--app-height", `${Math.round(zoomed ? window.innerHeight : vv.height)}px`);
    // A page that was slid comes back: nothing of it is above the screen.
    if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
  };
  window.addEventListener("resize", fit);
  vv?.addEventListener("resize", fit);
  vv?.addEventListener("scroll", fit);
  fit();
  return () => {
    window.removeEventListener("resize", fit);
    vv?.removeEventListener("resize", fit);
    vv?.removeEventListener("scroll", fit);
  };
}
