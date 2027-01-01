const { contextBridge, ipcRenderer, webUtils } = require('electron');

const methods = [
  'diagnostics-export', 'diagnostics-show',
  'asset-library', 'studio-person',
  'image-studio', 'image-config', 'image-models', 'image-select', 'image-remove', 'image-chat-delete', 'image-generate', 'image-stop', 'image-view', 'image-export',
  'status', 'redetect', 'models', 'install', 'pick-cli', 'login', 'cancel-login', 'projects', 'demo',
  'create', 'create-from-image', 'project-rename', 'reference', 'view', 'version-thumbnail', 'layer-preview', 'layer-save', 'export', 'cancel-export', 'drawing-plan', 'run', 'stop', 'provider', 'provider-key', 'provider-site', 'provider-open', 'provider-balance', 'verify', 'theme',
  'continue', 'project-effort', 'tasks',
  'github', 'community-qr', 'update-check', 'update-download', 'update-install', 'update-open', 'update-open-github', 'update-open-feishu', 'cli-install-guide', 'project-folder', 'project-folder-pick', 'project-remove',
  'original-svg', 'drawing-history', 'history-preview', 'history-storage', 'history-clean', 'queue-move', 'recovery-artwork', 'adopt-drawing', 'repair-export', 'trash-list', 'trash-thumbnail', 'trash-restore', 'trash-delete', 'trash-clear',
  'character-motion-list', 'character-motion-preview', 'character-motion-save', 'character-motion-remove', 'character-motion-export',
];
const api = Object.fromEntries(methods.map(name => [name, arg => ipcRenderer.invoke('workbench:' + name, arg)]));
api.platform = process.platform;
api.imageProgress = callback => {
  const receive = (_event, data) => callback(data);
  ipcRenderer.on('workbench:image-progress', receive);
  return () => ipcRenderer.removeListener('workbench:image-progress', receive);
};
api.dropReference = (id, file) => ipcRenderer.invoke('workbench:reference', { id, file: webUtils.getPathForFile(file) });
api.pasteReference = (id, file) => {
  const localFile = file && webUtils.getPathForFile(file);
  return ipcRenderer.invoke('workbench:reference', localFile ? { id, file: localFile } : { id, paste: true });
};
api.events = callback => {
  const receive = (_event, data) => callback(data);
  ipcRenderer.on('workbench:event', receive);
  return () => ipcRenderer.removeListener('workbench:event', receive);
};
contextBridge.exposeInMainWorld('workbench', api);
