// A separate one-click installer, profile and app ID; never use the public update feed.
const build = structuredClone(require('../package.json').build);
const label = '0.05 内测';
build.appId += '.preview';
build.productName = '闪帧Ai画师 ' + label;
build.extraMetadata = {
  name: 'inkframe-preview', version: '0.0.5', productName: build.productName,
  testEdition: { label, appId: build.appId },
};
build.directories.output = 'dist/windows-0.05-test';
build.win.artifactName = '闪帧Ai画师-0.05-内测-Windows-${arch}.${ext}';
build.win.publish = null;
build.nsis.differentialPackage = false;
module.exports = build;
