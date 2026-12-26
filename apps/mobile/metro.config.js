const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");
const { withSpineWorkspace } = require("@spine/ui-native/metro-config-base");

// The monorepo wiring (what Metro watches and where it finds packages) is shared by every native app.
const config = withSpineWorkspace(getDefaultConfig(__dirname), __dirname);

module.exports = withNativeWind(config, { input: "./global.css" });
