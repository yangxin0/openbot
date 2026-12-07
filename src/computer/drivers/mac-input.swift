// OpenBot's mouse and keyboard on a Mac: a small program the agent starts once and then tells,
// line by line, what to do. It is built ahead (bun scripts/mac-input.ts) and ships inside the
// agent, so no compiler is needed on the Mac.
//
// It stays running, and that matters: a program that posts an event and ends at once loses
// it (measured: a shortcut and Delete never arrived). Three more things that were measured:
// the pointer is where it was sent only a moment later, so what follows waits for it; the
// wheel is told its place, or it turns where the pointer was before; and a modifier is let
// go without its own mark, or the system reads it as pressed again.
//
// A line in:  <id> TAB <command> TAB <argument> ...     A line out:  <id> TAB ok [TAB result]  |  <id> TAB err TAB <why>

import CoreGraphics
import Foundation

let src = CGEventSource(stateID: .hidSystemState)
func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }
func location() -> CGPoint { return CGEvent(source: nil)?.location ?? .zero }
/// Over when the pointer is at this place (or after 40 ms: a place off the screen is never reached).
func arrive(_ p: CGPoint) {
  for _ in 0..<40 {
    let q = location()
    if abs(q.x - p.x) < 1.5 && abs(q.y - p.y) < 1.5 { return }
    usleep(1000)
  }
}
func mouse(_ type: CGEventType, _ p: CGPoint, _ b: CGMouseButton, _ f: CGEventFlags = [], click: Int64 = 1) {
  let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: b)
  e?.setIntegerValueField(.mouseEventClickState, value: click)
  e?.flags = f
  post(e)
}
func btn(_ s: String) -> (CGMouseButton, CGEventType, CGEventType, CGEventType) {
  switch s {
  case "right": return (.right, .rightMouseDown, .rightMouseUp, .rightMouseDragged)
  case "middle": return (.center, .otherMouseDown, .otherMouseUp, .otherMouseDragged)
  default: return (.left, .leftMouseDown, .leftMouseUp, .leftMouseDragged)
  }
}
/// The keys that are modifiers, and the mark each puts on what is pressed while it is held.
let MODS: [CGKeyCode: UInt64] = [56: 0x20000, 59: 0x40000, 58: 0x80000, 55: 0x100000]
/// The buttons held now: while one is, the pointer drags instead of just moving.
var held: [String] = []

struct Refused: Error { let why: String }

func run(_ a: [String]) throws -> String {
  func num(_ i: Int) -> Double { return i < a.count ? (Double(a[i]) ?? 0) : 0 }
  func str(_ i: Int) -> String { return i < a.count ? a[i] : "" }
  func flags(_ i: Int) -> CGEventFlags { return CGEventFlags(rawValue: UInt64(str(i)) ?? 0) }
  switch str(0) {
  case "pos":
    let p = location()
    return "\(p.x) \(p.y)"
  case "move":
    let p = CGPoint(x: num(1), y: num(2))
    if let h = held.last { let (b, _, _, dragged) = btn(h); mouse(dragged, p, b) } else { mouse(.mouseMoved, p, .left) }
    arrive(p)
  case "click":
    let (b, down, up, _) = btn(str(1)); let p = CGPoint(x: num(2), y: num(3)); let f = flags(5)
    mouse(.mouseMoved, p, b); arrive(p)
    let n = max(1, Int(num(4)))
    for i in 1...n { mouse(down, p, b, f, click: Int64(i)); mouse(up, p, b, f, click: Int64(i)); if i < n { usleep(30000) } }
  case "button":
    let (b, down, up, dragged) = btn(str(2)); let p = CGPoint(x: num(3), y: num(4))
    // Which press this is (2: the second of a double click): a Mac's programs are told, they do not count themselves.
    let n = Int64(max(1, num(5)))
    if str(1) == "down" {
      mouse(.mouseMoved, p, b); arrive(p); mouse(down, p, b, click: n)
      held.append(str(2))
    } else {
      mouse(dragged, p, b); arrive(p); mouse(up, p, b, click: n)
      held.removeAll { $0 == str(2) }
    }
  case "drag":
    let f = flags(5); let p1 = CGPoint(x: num(1), y: num(2)); let p2 = CGPoint(x: num(3), y: num(4))
    mouse(.mouseMoved, p1, .left); arrive(p1); mouse(.leftMouseDown, p1, .left, f)
    for i in 1...12 {
      let t = Double(i) / 12
      mouse(.leftMouseDragged, CGPoint(x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t), .left, f)
      usleep(8000)
    }
    arrive(p2); mouse(.leftMouseUp, p2, .left, f)
  case "scroll":
    let p = CGPoint(x: num(1), y: num(2))
    mouse(.mouseMoved, p, .left); arrive(p)
    // One notch an event, a moment apart, as a hand turns a wheel. A program scrolls a page at
    // most for one event however many notches it says (five in one moved 95 points of a low
    // box where one moved 40), and takes notches with no time between them as one (measured
    // in Chrome: 20 ms apart all arrived).
    let (dx, dy) = (Int(num(3).rounded()), Int(num(4).rounded()))
    for n in 0..<max(abs(dx), abs(dy)) {
      if n > 0 { usleep(20_000) }
      let e = CGEvent(
        scrollWheelEvent2Source: src, units: .line, wheelCount: 2,
        wheel1: n < abs(dy) ? (dy > 0 ? -1 : 1) : 0, wheel2: n < abs(dx) ? (dx > 0 ? -1 : 1) : 0, wheel3: 0)
      e?.location = p
      e?.flags = flags(5)
      post(e)
    }
  case "key":
    let f = flags(2)
    let codes = a.dropFirst(3).compactMap { CGKeyCode($0) }
    if str(1) != "up" { for c in codes { let e = CGEvent(keyboardEventSource: src, virtualKey: c, keyDown: true); e?.flags = f; post(e) } }
    if str(1) != "down" {
      var left = f.rawValue
      for c in codes.reversed() {
        // A modifier that is let go no longer carries its own mark.
        if let own = MODS[c] { left &= ~own }
        let e = CGEvent(keyboardEventSource: src, virtualKey: c, keyDown: false)
        e?.flags = CGEventFlags(rawValue: MODS[c] != nil ? left : f.rawValue)
        post(e)
      }
    }
  case "type":
    guard let data = Data(base64Encoded: str(1)), let text = String(data: data, encoding: .utf8) else { throw Refused(why: "the text did not arrive whole") }
    for ch in text {
      var u = Array(String(ch).utf16)
      let d = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)
      d?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u)
      post(d)
      let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
      up?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u)
      post(up)
      usleep(4000)
    }
  default:
    throw Refused(why: "unknown command")
  }
  return ""
}

setvbuf(stdout, nil, _IOLBF, 0)
while let line = readLine(strippingNewline: true) {
  let parts = line.components(separatedBy: "\t")
  if parts.count < 2 { continue }
  do {
    let out = try run(Array(parts.dropFirst()))
    print(out.isEmpty ? "\(parts[0])\tok" : "\(parts[0])\tok\t\(out)")
  } catch let r as Refused {
    print("\(parts[0])\terr\t\(r.why)")
  } catch {
    print("\(parts[0])\terr\t\(error)")
  }
  fflush(stdout)
}
// The agent is gone, and with it whoever held a button: let go, and stay until the system has taken it.
for h in held { let (b, _, up, _) = btn(h); mouse(up, location(), b) }
usleep(100000)
