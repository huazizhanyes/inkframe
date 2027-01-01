// A separate assisted installer, profile and app ID; never use the public update feed.
const { version, build: config } = require('../package.json');
const build = structuredClone(config);
const label = version + '-内测版V5';
build.appId += '.preview.direct';
build.productName = '闪帧Ai画师 ' + label;
build.extraMetadata = {
  name: 'inkframe-preview-direct', version, productName: build.productName,
  testEdition: { label, appId: build.appId },
};
build.directories.output = 'dist/windows-' + version + '-test-v5';
build.win.artifactName = '闪帧Ai画师-' + label + '-Windows-${arch}.${ext}';
build.win.publish = null;
build.nsis.differentialPackage = false;
module.exports = build;
