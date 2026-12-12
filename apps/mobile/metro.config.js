// Metro for the phone app (PLAN 160). It also reads the client the web app uses (src/client and what it
// takes from src/shared), always with this app's own React and React Native, never the web app's.
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const repo = path.resolve(__dirname, "../..");
const config = getDefaultConfig(__dirname);
config.watchFolders = [path.join(repo, "src/client"), path.join(repo, "src/shared")];
config.resolver.nodeModulesPaths = [path.join(__dirname, "node_modules")];
config.resolver.disableHierarchicalLookup = true;

module.exports = config;
