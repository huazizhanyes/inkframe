const build = structuredClone(require('../package.json').build);
const { genericUpdateProvider } = require('../desktop/update-config.cjs');

const updateProvider = genericUpdateProvider(process.env.INKFRAME_UPDATE_URL);
build.win.publish = updateProvider;
if (updateProvider) build.extraMetadata = { domesticUpdates: true };
if (process.env.INKFRAME_SIGN_WINDOWS === '1') {
  build.win.signExecutable = true;
  build.forceCodeSigning = true;
}

module.exports = build;
