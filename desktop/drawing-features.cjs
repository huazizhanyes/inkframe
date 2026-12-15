// Shared by the main process and the renderer. Rebuild after changing this flag.
const autoRecognition = false;
const newProjectType = autoRecognition ? 'auto' : 'character';
const imageProjectType = autoRecognition ? 'auto' : 'faithful';

module.exports = { autoRecognition, newProjectType, imageProjectType };
