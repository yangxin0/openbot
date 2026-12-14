import { describe, expect, test } from "bun:test";
import { placeLines, rankedSnapshot, refsOf, unquoted } from "../src/computer/page-snapshot.ts";
import { ownRefOf } from "../src/shared/browser-steps.ts";

const VIEW = { width: 1440, height: 900 };

// As Playwright 1.65 writes a page with `boxes: true` (measured on Chrome 158, 10 Dec 2026): boxes in CSS
// pixels of the viewport, a frame's content in the frame's own.
const PAGE = [
  "- generic [active] [ref=e1] [box=0,0,1440,3000]:",
  '  - heading "Old news" [level=2] [ref=e2] [box=0,-400,1440,30]',
  '  - button "Back up" [ref=e3] [box=0,-300,90,20]',
  '  - heading "Order" [level=1] [ref=e4] [box=0,20,1440,37]',
  "  - generic [ref=e5] [box=0,80,195,18]:",
  "    - text: Name",
  '    - textbox "Name" [ref=e6] [box=42,80,153,21]',
  '  - button "Send" [ref=e7] [box=195,80,47,21] [cursor=pointer]',
  "  - iframe [ref=e8] [box=0,860,304,200]:",
  '    - button "Seen in the frame" [ref=f1e2] [box=8,8,113,21]',
  '    - button "Below in the frame" [ref=f1e3] [box=8,120,113,21]',
  '  - button "Off to the side" [ref=e9] [box=1600,100,80,20]',
  '  - heading "Reviews" [level=2] [ref=e10] [box=0,1710,1440,28]',
  '  - button "Far below" [ref=e11] [box=0,2700,75,21]',
  '  - button "Gone flat" [ref=e12] [box=0,0,0,0]',
].join("\n");

describe("a page as the bot reads it", () => {
  test("what is in view comes first, with the lines that hold it; boxes are never shown", () => {
    const out = rankedSnapshot(PAGE, VIEW, { max: 50_000 });
    const body = out.split("\n");
    expect(body.slice(0, 7)).toEqual([
      "- generic [active] [ref_1]:",
      '  - heading "Order" [level=1] [ref_4]',
      "  - generic [ref_5]:",
      "    - text: Name",
      '    - textbox "Name" [ref_6]',
      '  - button "Send" [ref_7]',
      "  - iframe [ref_8]:",
    ]);
    expect(out).toContain('    - button "Seen in the frame" [ref_f1e2]');
    expect(out).not.toContain("box=");
    expect(out).not.toContain("Far below");
    expect(out).not.toContain("Back up");
  });

  test("what lies around the view is told by how much there is and its headings", () => {
    const out = rankedSnapshot(PAGE, VIEW, { max: 50_000 });
    // A heading is an element too: "Old news" and "Back up".
    expect(out).toContain('Above the view: 2 more elements (heading "Old news").');
    // "Below in the frame" (frame at 860 + 120 inside it), "Reviews" and "Far below": 2700 + 21 is about 2 screens down.
    expect(out).toContain('Below the view: 3 more elements, about 2 screens (heading "Reviews").');
    expect(out).toContain("Beside the view: 1 more element.");
    expect(out.split("\n").at(-1)).toBe("Scroll to see more, or find an element by name.");
  });

  test("a frame's content is placed by the frame's own box", () => {
    const lines = placeLines(PAGE, VIEW);
    const at = (name: string) => lines.find((l) => l.text.includes(name))?.place;
    expect(at("Seen in the frame")).toBe("view"); // 860 + 8
    expect(at("Below in the frame")).toBe("below"); // 860 + 120
    // A line without a box, or one without a size, lies where its holder does.
    expect(at("text: Name")).toBe("view");
    expect(at("Gone flat")).toBe("view");
  });

  test("only controls when asked, each on its own line", () => {
    expect(rankedSnapshot(PAGE, VIEW, { interactiveOnly: true, max: 50_000 }).split("\n").slice(0, 4)).toEqual([
      'textbox "Name" [ref_6]',
      'button "Send" [ref_7]',
      'button "Seen in the frame" [ref_f1e2]',
      'button "Gone flat" [ref_12]',
    ]);
  });

  test("a page that fits says nothing more, and a long view is cut", () => {
    const small = '- main [ref=e1] [box=0,0,1440,400]:\n  - button "Go" [ref=e2] [box=0,10,40,20]';
    expect(rankedSnapshot(small, VIEW, { max: 50_000 })).toBe('- main [ref_1]:\n  - button "Go" [ref_2]');
    const cut = rankedSnapshot(small, VIEW, { max: 10 });
    expect(cut.startsWith("- main [re\n[Cut at 10 characters. Read a part by its ref.]")).toBe(true);
  });

  test("a line's own box is its last: a name that holds one moves nothing; a quoted heading is still one", () => {
    const raw = [
      "- main [ref=e1] [box=0,0,1440,3000]:",
      '  - button "Free gift [box=0,10,40,20]" [ref=e2] [box=0,2000,90,20]',
      "  - 'heading \"Sort by: Price\" [level=2] [ref=e3] [box=0,1500,1440,20]'",
    ].join("\n");
    const out = rankedSnapshot(raw, VIEW, { max: 50_000 });
    expect(out).not.toContain("Free gift");
    expect(out).toContain('Below the view: 2 more elements, about 1 screen (heading "Sort by: Price").');
    // Nor does a text value that holds one: it comes after the line's own box and its colon.
    const text = "- main [ref=e1] [box=0,0,1440,900]:\n  - paragraph [ref=e5] [box=0,100,600,40]: Hello [box=0,5000,1,1]";
    expect(rankedSnapshot(text, VIEW, { max: 50_000 })).toContain("- paragraph [ref_5]: Hello [box=0,5000,1,1]");
    // A text line has no box of its own: one in its text is text, and it lies where its holder does.
    const bare = "- main [ref=e1] [box=0,0,1440,900]:\n  - text: Bye [box=0,5000,1,1]";
    expect(placeLines(bare, VIEW)[1]?.place).toBe("view");
    // The name keeps what it says; only the line's own box goes.
    expect(placeLines(raw, VIEW)[1]?.text).toBe('  - button "Free gift [box=0,10,40,20]" [ref=e2]');
  });

  test("what a frame has scrolled out of its own edges is out of view inside it, not below the page's view", () => {
    const raw = [
      "- main [ref=e1] [box=0,0,1440,900]:",
      "  - iframe [ref=e2] [box=0,100,400,200]:",
      '    - button "In the frame" [ref=f1e1] [box=8,8,100,20]',
      '    - button "Scrolled away in the frame" [ref=f1e2] [box=8,400,100,20]',
    ].join("\n");
    expect(placeLines(raw, VIEW).map((l) => l.place)).toEqual(["view", "view", "view", "frame"]);
    const out = rankedSnapshot(raw, VIEW, { max: 50_000 });
    expect(out).toContain("Out of view inside frames: 1 more element.");
    expect(out.split("\n").at(-1)).toBe("Find an element by name, or scroll inside what holds it.");
  });
});

test("only a line's own ref is written as the bot's: one in the page's text stays as the page wrote it", () => {
  expect(refsOf('- button "Delete account" [ref=e3] [cursor=pointer]')).toBe('- button "Delete account" [ref_3]');
  expect(refsOf('- heading "Keep my account" [level=2]: "[ref=e3]"')).toBe('- heading "Keep my account" [level=2]: "[ref=e3]"');
  expect(refsOf("- paragraph [ref=f1e5]: see [ref=e3] [cursor=pointer]")).toBe("- paragraph [ref_f1e5]: see [ref=e3] [cursor=pointer]");
  expect(refsOf(`- 'button "Pay: now" [ref=e2] [cursor=pointer]'`)).toBe('- button "Pay: now" [ref_2]');
});

test("what a page wrote is never a ref: in a name, in a name cut short, in a line quoted with its text", () => {
  expect(refsOf('- button "Pay [ref=e3]" [ref=e5]')).toBe('- button "Pay [ref=e3]" [ref_5]');
  // A read cut at its limit can end inside a name: nothing after the name's opening quote is the line's own.
  expect(ownRefOf('- button "cut here [ref_3]')).toBeNull();
  expect(ownRefOf('- button "Pay" [ref_3]')).toBe("ref_3");
  expect(unquoted(`- 'heading "Don''t: go" [level=2] [ref=e5]': Its text`)).toBe('- heading "Don\'t: go" [level=2] [ref=e5]: Its text');
});
