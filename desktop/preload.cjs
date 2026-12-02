const { contextBridge, ipcRenderer, webUtils } = require('electron');

const methods = [
  'status', 'redetect', 'models', 'install', 'pick-cli', 'login', 'cancel-login', 'projects', 'demo',
  'create', 'reference', 'view', 'export', 'finalize', 'run', 'stop', 'provider', 'provider-site', 'verify', 'theme',
  'motion-list', 'motion-generate', 'motion-preview', 'motion-save', 'motion-remove', 'motion-export',
  'github', 'community-qr', 'update-check', 'update-open', 'cli-install-guide', 'project-folder', 'project-folder-pick', 'project-remove',
];
const api = Object.fromEntries(methods.map(name => [name, arg => ipcRenderer.invoke('workbench:' + name, arg)]));
api.dropReference = (id, file) => ipcRenderer.invoke('workbench:reference', { id, file: webUtils.getPathForFile(file) });
api.events = callback => {
  const receive = (_event, data) => callback(data);
  ipcRenderer.on('workbench:event', receive);
  return () => ipcRenderer.removeListener('workbench:event', receive);
};
contextBridge.exposeInMainWorld('workbench', api);
