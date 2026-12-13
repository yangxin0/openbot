// A picture to look at closely (the canvas's "Pictures and files on a phone", A picture and Zoomed): fitted to
// the screen; pinch, or tap twice, for its full size, and move around in it; tap twice again to fit it. Not
// zoomed, a swipe down closes it, and a sideways swipe goes to the next picture (the pager's own).

import { Image } from "expo-image";
import { useState } from "react";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

/** Dragged down this far (or flicked), it closes. */
const CLOSE_AT = 120;

export function Zoomable({
  uri,
  width,
  height,
  boxWidth,
  boxHeight,
  fade,
  onZoomed,
  onClose,
}: {
  uri: string;
  /** Its own size, once known. */
  width: number;
  height: number;
  boxWidth: number;
  boxHeight: number;
  /** The black behind it: it lightens as the picture is dragged down. */
  fade: SharedValue<number>;
  onZoomed: (zoomed: boolean) => void;
  onClose: () => void;
}) {
  const fit = Math.min(boxWidth / width, boxHeight / height, 1e9);
  const w = width * fit;
  const h = height * fit;
  /** Its full size, and at least two and a half times the fitted one. */
  const most = Math.max(2.5, 1 / fit);
  const [zoomed, setZoomed] = useState(false);
  const scale = useSharedValue(1);
  const saved = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const down = useSharedValue(0);

  const report = (z: boolean) => {
    setZoomed(z);
    onZoomed(z);
  };
  const clamp = (v: number, s: number, size: number, box: number) => {
    "worklet";
    const room = Math.max(0, (size * s - box) / 2);
    return Math.min(room, Math.max(-room, v));
  };
  const reset = () => {
    "worklet";
    scale.value = withTiming(1);
    saved.value = 1;
    x.value = withTiming(0);
    y.value = withTiming(0);
  };

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      scale.value = Math.min(most, Math.max(1, saved.value * e.scale));
    })
    .onEnd(() => {
      saved.value = scale.value;
      if (scale.value <= 1.02) reset();
      x.value = clamp(x.value, scale.value, w, boxWidth);
      y.value = clamp(y.value, scale.value, h, boxHeight);
      runOnJS(report)(saved.value > 1.02);
    });

  // Zoomed, a drag moves the picture; else only a drag down counts (sideways is the pager's).
  const pan = (zoomed ? Gesture.Pan() : Gesture.Pan().activeOffsetY([-14, 14]).failOffsetX([-14, 14]))
    .onStart(() => {
      startX.value = x.value;
      startY.value = y.value;
    })
    .onUpdate((e) => {
      if (saved.value > 1.02) {
        x.value = clamp(startX.value + e.translationX, saved.value, w, boxWidth);
        y.value = clamp(startY.value + e.translationY, saved.value, h, boxHeight);
      } else {
        down.value = e.translationY;
        fade.value = 1 - Math.min(1, Math.abs(e.translationY) / 400);
      }
    })
    .onEnd((e) => {
      if (saved.value > 1.02) return;
      if (Math.abs(down.value) > CLOSE_AT || Math.abs(e.velocityY) > 900) runOnJS(onClose)();
      else {
        down.value = withTiming(0);
        fade.value = withTiming(1);
      }
    });

  const twice = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((e) => {
      if (saved.value > 1.02) {
        reset();
        runOnJS(report)(false);
        return;
      }
      const s = Math.min(most, 2.5);
      // The point tapped stays under the finger.
      scale.value = withTiming(s);
      saved.value = s;
      x.value = withTiming(clamp((boxWidth / 2 - e.x) * (s - 1), s, w, boxWidth));
      y.value = withTiming(clamp((boxHeight / 2 - e.y) * (s - 1), s, h, boxHeight));
      runOnJS(report)(true);
    });

  const moved = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value + down.value }, { scale: scale.value }],
  }));
  return (
    <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, twice)}>
      <Animated.View style={{ width: boxWidth, height: boxHeight, alignItems: "center", justifyContent: "center" }}>
        <Animated.View style={[{ width: w, height: h }, moved]}>
          <Image source={{ uri }} style={{ width: w, height: h, borderRadius: 6 }} contentFit="contain" accessibilityLabel="Picture" />
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  );
}
