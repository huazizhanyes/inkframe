const { contextBridge, ipcRenderer, webUtils } = require('electron');

const methods = [
  'status', 'redetect', 'models', 'install', 'pick-cli', 'login', 'cancel-login', 'projects', 'demo',
  'create', 'project-rename', 'reference', 'view', 'version-thumbnail', 'layer-preview', 'layer-save', 'export', 'finalize', 'run', 'stop', 'provider', 'provider-site', 'verify', 'theme',
  'continue', 'tasks', 'motion-list', 'motion-generate', 'motion-preview', 'motion-save', 'motion-remove', 'motion-export',
  'github', 'community-qr', 'update-check', 'update-download', 'update-install', 'update-open', 'update-open-github', 'update-open-feishu', 'cli-install-guide', 'project-folder', 'project-folder-pick', 'project-remove',
  'original-svg', 'drawing-history', 'history-preview', 'recovery-artwork', 'repair-export', 'trash-list', 'trash-restore', 'trash-delete',
];
const api = Object.fromEntries(methods.map(name => [name, arg => ipcRenderer.invoke('workbench:' + name, arg)]));
api.platform = process.platform;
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
