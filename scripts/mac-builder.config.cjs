const pkg = require('../package.json');
const { genericUpdateProvider } = require('../desktop/update-config.cjs');
const { writeMacManifest } = require('./mac-update-manifest.cjs');

const build = structuredClone(pkg.build);
const feed = genericUpdateProvider(process.env.INKFRAME_MAC_UPDATE_URL, 'INKFRAME_MAC_UPDATE_URL');
if (feed) {
  build.mac.publish = null;
  build.dmg = { ...build.dmg, writeUpdateInfo: false };
  build.extraMetadata = { macUpdateUrl: feed.url };
  build.afterAllArtifactBuild = async result => {
    const images = result.artifactPaths.filter(file => file.endsWith('.dmg'));
    if (!images.length) return [];
    const version = result.configuration.extraMetadata?.version ?? pkg.version;
    return [await writeMacManifest(result.outDir, version, images)];
  };
}
module.exports = build;
