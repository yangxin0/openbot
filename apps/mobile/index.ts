// The phone app's start (PLAN 160): the client's platform first, as the store reads it while it loads,
// then Expo Router, which opens src/app.
import "./src/platform.ts";
import "expo-router/entry";
