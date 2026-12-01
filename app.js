'use strict';

const byId = id => document.getElementById(id);
const bridge = window.CloudShelf;
const accounts = new Map();
let active;
let busy = false;
let operation;
let previewFile;
let previewRequest;
let locationView = 'drive';
const viewPaths = {drive:'folders', shared:'sharedFolders', trash:'trashFolders'};
const viewLabels = {drive:'My files', shared:'Shared with me', trash:'Trash'};
const viewButtons = {drive:'myDrive', shared:'sharedDrive', trash:'trashDrive'};

function sharedRoot(storage) {
  const folders = storage.incomingShares.flatMap(({id, owner}) => {
    const file = storage.files[id];
    if (!file) return [];
    file.sharedBy = storage.shareContacts[owner] || 'MEGA member';
    return [file];
  });
  return {name:'Shared with me', children:folders};
}

function browsingPath() {
  return active[viewPaths[locationView]];
}

function navigate(path) {
  active[viewPaths[locationView]] = path;
  byId('search').value = '';
  selected.clear();
  renderFolder();
}

function openLocation(location) {
  locationView = location;
  selecting = false;
  navigate(browsingPath());
}

for (const [view, id] of Object.entries(viewButtons)) byId(id).onclick = () => openLocation(view);

let previewUrl;
let settings = {rule:'space', priority:[], last:null, view:'list', server:'', apiKey:'', uploadPath:'direct'};
try { Object.assign(settings, JSON.parse(bridge.loadSettings())); } catch {}
let selected = new Set();
let selecting = false;
let visible = [];
let shareFile;
let shareValue;

function showStatus(message) {
  byId('status').textContent = message;
}

function setBusy(value) {
  busy = value;
  document.querySelectorAll('button, select, #search').forEach(element => {
    if (!element.closest('dialog')) element.disabled = value;
  });
  byId('up').disabled = value || !active || browsingPath().length < 2;
  if (!value) byId('progress').hidden = true;
}

function progress(done, total) {
  const bar = byId('progress');
  bar.hidden = false;
  if (total > 0) {
    bar.max = total;
    bar.value = done;
  } else {
    bar.removeAttribute('value');
  }
}

function errorMessage(error) {
  return String(error?.message || '').replace(/[\r\n]/g, ' ').slice(0, 130);
}

function formatSize(size) {
  if (size < 1024) return size + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(size) / Math.log(1024)) - 1, 3);
  return (size / 1024 ** (index + 1)).toFixed(1) + ' ' + units[index];
}

function videoFile(name) {
  return /\.(mp4|m4v|webm|mkv|3gp|mov|ts|ogv|avi|mpg|mpeg|m2ts)$/i.test(name);
}

function fileKind(name) {
  if (videoFile(name) || /\.(mp3|m4a|aac|flac|wav|ogg|opus)$/i.test(name)) return 'media';
  if (/\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(name)) return 'image';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.(txt|log|csv|tsv|srt|vtt|json|md|xml|yaml|yml|ini|html|css|js)$/i.test(name)) return 'text';
  return '';
}

function button(label, action, className) {
  const element = document.createElement('button');
  element.textContent = label;
  element.onclick = action;
  if (className) element.className = className;
  return element;
}

function renderAccounts() {
  const select = byId('account');
  select.replaceChildren(...Array.from(accounts.keys(), email => new Option(email, email)));
  if (active) select.value = active.email;
  byId('accounts').hidden = accounts.size === 0;
}

function download(file) {
  if (busy || !file.key) return;
  operation = {file};
  setBusy(true);
  bridge.pickDownload(file.name || 'Unnamed file', file.size);
}

function renderFolder() {
  const path = active && browsingPath();
  const folder = path?.at(-1);
  const shared = locationView === 'shared';
  const trashView = locationView === 'trash';
  const ownDrive = locationView === 'drive';
  bridge.resetThumbnails();
  byId('trashDrive').hidden = !active?.storage?.trash;
  byId('trashHint').hidden = !trashView;
  byId('locations').hidden = !active?.storage;
  for (const [view, id] of Object.entries(viewButtons)) byId(id).setAttribute('aria-pressed', String(locationView === view));
  byId('drive').hidden = !folder;
  if (!folder) return;
  byId('locationTitle').textContent = viewLabels[locationView];
  byId('sharedHint').hidden = !shared || path.length > 1;
  for (const id of ['folder', 'upload', 'selectFiles']) byId(id).hidden = !ownDrive;
  byId('path').replaceChildren(...path.map((node, index) => {
    const crumb = button(index === 0 && ownDrive ? 'Cloud Drive' : node.name || 'Encrypted folder',
      () => navigate(path.slice(0, index + 1)), 'crumb');
    if (index === path.length - 1) crumb.setAttribute('aria-current', 'location');
    return crumb;
  }));
  const files = byId('files');
  files.replaceChildren();
  const query = byId('search').value.trim().toLowerCase();
  const scope = query ? descendants(path[0]) : (folder.children || []);
  const entries = [...scope].filter(node => !query || (node.name || '').toLowerCase().includes(query)).sort((a, b) =>
    Number(b.directory) - Number(a.directory) || (a.name || '').localeCompare(b.name || ''));
  visible = entries;
  files.classList.toggle('grid', settings.view === 'grid');
  byId('view').textContent = settings.view === 'grid' ? 'List view' : 'Grid view';
  byId('bulk').hidden = !ownDrive || !selecting;
  byId('selectFiles').textContent = selecting ? 'Done' : 'Select';
  byId('fileCount').textContent = entries.length + (entries.length === 1 ? ' item' : ' items');
  if (!entries.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = query ? 'No matching files or folders.' :
      shared && path.length === 1 ? 'No incoming folders. Ask a MEGA member to share a folder with this account, accept any pending invitation in MEGA, then refresh.' : trashView && path.length === 1 ? 'Trash is empty.' : 'This folder is empty.';
    files.append(empty);
  }
  for (const file of entries) {
    const name = file.name || (file.directory ? 'Encrypted folder' : 'Encrypted file');
    const row = document.createElement('li');
    const actions = document.createElement('div');
    actions.className = 'actions';
    const kind = fileKind(name);
    const detail = document.createElement('div');
    detail.className = 'file-detail';
    const icon = document.createElement('span');
    icon.className = 'file-icon ' + (file.directory ? 'directory' : kind || 'generic');
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = file.directory ? '▰' : ({media:'▶', image:'▧', pdf:'PDF', text:'≡'}[kind] || '▤');
    row.append(icon);
    if (!file.directory && file.key && videoFile(name)) bridge.observeThumbnail(icon, file);
    const open = file.directory ? () => navigate(folderPath(file, path[0])) : () => preview(file, kind);
    detail.append(button(name, open, 'file-name'));
    const meta = document.createElement('small');
    const parent = query && file.parent && file.parent !== path[0] ? file.parent.name : '';
    meta.textContent = [file.directory ? 'Folder' : formatSize(file.size),
      shared && file.sharedBy ? 'From ' + file.sharedBy : '', parent].filter(Boolean).join(' · ');
    detail.append(meta);
    row.append(detail);
    if (selecting && ownDrive) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.setAttribute('aria-label', 'Select ' + name);
      checkbox.checked = selected.has(file);
      checkbox.onchange = () => checkbox.checked ? selected.add(file) : selected.delete(file);
      row.prepend(checkbox);
    }
    if (!file.directory && file.key) {
      if (kind) actions.append(button('Preview', () => preview(file, kind)));
      actions.append(button('Download', () => download(file)));
    }
    if (ownDrive) actions.append(button('Manage', () => manage(file)), button('Share', () => openShare(file)));
    if (trashView) {
      actions.append(button('Restore', () => mutation(() => file.moveTo(active.storage.root), 'Restored to Cloud Drive.')),
        button('Delete permanently', () => deletePermanently(file), 'danger'));
    }
    if (actions.children.length) row.append(actions);
    files.append(row);
  }
  setBusy(busy);
}

function sessionData(storage) {
  const {sid, key, name, user} = storage.toJSON();
  return {sid, key, name, user, options: {keepalive:false, forceHttps:true}};
}

function saveAccounts() {
  return bridge.saveSessions(JSON.stringify(Array.from(accounts.values(),
    ({email, session}) => ({email, session}))));
}

function attach(storage) {
  storage.on('error', () => {});
  return storage;
}

async function restore(account) {
  const storage = attach(mega.Storage.fromJSON(JSON.parse(JSON.stringify(account.session))));
  try {
    await storage.restoreShareKeys();
    await storage.reload(true);
    if (!storage.root) throw new Error('Cloud Drive unavailable.');
    account.storage?.api.close();
    account.storage = storage;
    account.folders = [storage.root];
    account.sharedFolders = [sharedRoot(storage)];
    account.trashFolders = storage.trash ? [storage.trash] : [];
  } catch (error) {
    storage.api.close();
    throw error;
  }
}

async function activate(account) {
  if (busy || !account) return;
  active = account;
  if (locationView === 'trash') locationView = 'drive';
  selected.clear();
  byId('search').value = '';
  renderAccounts();
  renderFolder();
  byId('login').hidden = true;
  if (account.storage) {
    showStatus('');
    return;
  }
  setBusy(true);
  showStatus('Opening ' + account.email + '…');
  try {
    account.restoring ||= restore(account).finally(() => { account.restoring = null; });
    await account.restoring;
    showStatus('');
  } catch (error) {
    byId('email').value = account.email;
    byId('login').hidden = false;
    showStatus('Could not open this account. Check your connection or sign in again. ' + errorMessage(error));
  } finally {
    setBusy(false);
    renderFolder();
  }
}

byId('add').onclick = () => {
  byId('login').hidden = false;
  byId('email').value = '';
  byId('email').focus();
};
byId('closeLogin').onclick = () => {
  byId('login').hidden = true;
  byId('password').value = '';
  byId('mfa').value = '';
};
byId('account').onchange = () => activate(accounts.get(byId('account').value));
byId('login').onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  const email = byId('email').value.trim().toLowerCase();
  const password = byId('password').value;
  const secondFactorCode = byId('mfa').value.trim();
  byId('password').value = '';
  byId('mfa').value = '';
  setBusy(true);
  showStatus('Connecting to MEGA…');
  let storage;
  try {
    storage = attach(new mega.Storage({email, password, secondFactorCode, keepalive:false, forceHttps:true}));
    await storage.ready;
    if (!storage.root) throw new Error('Cloud Drive unavailable.');
    delete storage.options.password;
    delete storage.options.secondFactorCode;
    const session = sessionData(storage);
    accounts.get(email)?.storage?.api.close();
    active = {email, session, storage, folders:[storage.root], sharedFolders:[sharedRoot(storage)],
      trashFolders:storage.trash ? [storage.trash] : []};
    locationView = 'drive';
    accounts.set(email, active);
    byId('login').hidden = true;
    renderAccounts();
    renderFolder();
    refreshQuotas();
    showStatus(saveAccounts() ? 'Account linked.' : 'Account linked for this run. The encrypted session could not be saved.');
  } catch (error) {
    storage?.api.close();
    showStatus('Sign-in failed. Check your email, password, and two-factor code. ' + errorMessage(error));
  } finally {
    setBusy(false);
  }
};

byId('unlink').onclick = async () => {
  if (!active || busy || !confirm('Unlink ' + active.email + ' from CloudShelf?')) return;
  const account = active;
  accounts.delete(account.email);
  if (!saveAccounts()) {
    accounts.set(account.email, account);
    renderAccounts();
    showStatus('Could not remove the saved session. Please try again.');
    return;
  }
  account.storage?.api.close();
  renderQuota();
  active = null;
  renderAccounts();
  renderFolder();
  const next = accounts.values().next().value;
  if (next) await activate(next);
  else showStatus('Account unlinked. Link a MEGA account to continue.');
};

byId('up').onclick = () => navigate(browsingPath().slice(0, -1));

async function reloadFolder(account) {
  const paths = Object.values(viewPaths).map(property => account[property]);
  await restore(account);
  Object.values(viewPaths).map(property => account[property]).forEach((path, index) => {
    if (!path.length) return;
    for (const previous of paths[index].slice(1)) {
      const folder = path.at(-1).children?.find(node => node.nodeId === previous.nodeId && node.directory);
      if (!folder) break;
      path.push(folder);
    }
  });
  selected.clear();
}
byId('refresh').onclick = async () => {
  setBusy(true);
  try {
    await reloadFolder(active);
    showStatus(viewLabels[locationView] + ' refreshed.');
  } catch (error) {
    showStatus('Refresh failed. ' + errorMessage(error));
  } finally {
    setBusy(false);
    renderFolder();
  }
};
byId('upload').onclick = () => {
  operation = {account:active, folder:active.folders.at(-1)};
  setBusy(true);
  bridge.pickUpload();
};

function decode(value) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

window.destination = async (result, detail) => {
  const file = operation?.file;
  operation = null;
  if (!file || result !== 'ready') {
    setBusy(false);
    if (result === 'error') showStatus(detail || 'Could not open the selected destination.');
    return;
  }
  showStatus('Downloading ' + file.name + '…');
  progress(0, file.size);
  let stream;
  try {
    let done = 0;
    stream = file.download({maxConnections:2, forceHttps:true});
    await new Promise((resolve, reject) => {
      stream.on('error', reject);
      let writing = Promise.resolve();
      stream.on('data', bytes => {
        stream.pause();
        writing = writing.then(async () => {
          for (let offset = 0; offset < bytes.length; offset += 65536) {
            if (!await bridge.writeDownload(bytes.subarray(offset, offset + 65536))) {
              throw new Error('Could not write the destination file.');
            }
          }
          done += bytes.length;
          progress(done, file.size);
          stream.resume();
        }).catch(error => { reject(error); stream.destroy(); });
      });
      stream.on('end', () => writing.then(resolve, reject));
    });
    if (done !== file.size) throw new Error('MEGA sent an incomplete file.');
    const saved = await bridge.finishDownload(true);
    if (!saved) throw new Error('Could not save the downloaded file.');
    if (saved === true) showStatus('Saved ' + file.name + '.');
    else {
      showStatus('Download ready for ' + file.name + '. ');
      byId('status').append(saved);
    }
  } catch (error) {
    await bridge.finishDownload(false);
    showStatus('Download failed. ' + errorMessage(error));
  } finally {
    setBusy(false);
  }
};

window.uploadSelection = async item => {
  const target = operation;
  operation = null;
  if (!target || !item?.name) {
    setBusy(false);
    if (item?.error) showStatus(item.error);
    return;
  }
  if (settings.uploadPath === 'server') {
    showStatus('Uploading ' + item.name + ' through your companion server…');
    progress(0, item.size);
    bridge.serverUpload(settings.server, settings.apiKey, item.name, item.size);
    return;
  }
  showStatus('Checking account quotas…');
  progress(0, item.size);
  let stream;
  try {
    await refreshQuotas();
    const [choice] = CloudPool.candidates(quotaEntries(), item.size, settings.rule, settings.priority, settings.last);
    if (!choice) throw new Error('No reachable MEGA account has enough free space.');
    const recipient = accounts.get(choice.id);
    const folder = recipient === target.account ? target.folder : recipient.storage.root;
    if (recipient !== target.account) recipient.folders = [recipient.storage.root];
    showStatus('Uploading ' + item.name + ' to ' + recipient.email + '…');
    await new Promise((resolve, reject) => {
      stream = folder.upload({name:item.name, size:item.size, forceHttps:true}, (error, file) => {
        if (error) reject(error);
        else resolve(file);
      });
      stream.on('error', reject);
      stream.on('progress', event => progress(event.bytesLoaded, item.size));
      if (item.size === 0) return;
      let remaining = item.size;
      async function pump() {
        try {
          while (remaining > 0) {
            const value = await bridge.readUpload();
            if (!value) throw new Error('The selected file ended before its reported size.');
            const bytes = decode(value);
            remaining -= bytes.length;
            if (remaining < 0) throw new Error('The selected file changed during upload.');
            if (!stream.write(bytes)) {
              stream.once('drain', pump);
              return;
            }
          }
          stream.end();
        } catch (error) {
          stream.destroy();
          reject(error);
        }
      }
      pump();
    });
    if (recipient.quota) recipient.quota.used += item.size;
    settings.last = recipient.email;
    bridge.saveSettings(JSON.stringify(settings));
    showStatus('Uploaded ' + item.name + ' to ' + recipient.email + (recipient === target.account ? '.' : ' / Cloud Drive.'));
    refreshQuotas();
    renderFolder();
  } catch (error) {
    showStatus('Upload failed. ' + errorMessage(error));
  } finally {
    bridge.finishUpload();
    setBusy(false);
  }
};

function clearPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  previewFile = null;
  previewRequest = null;
  byId('previewBody').replaceChildren();
}
byId('preview').onclose = clearPreview;
byId('closePreview').onclick = () => byId('preview').close();
byId('previewDownload').onclick = () => {
  const file = previewFile;
  byId('preview').close();
  download(file);
};

async function preview(file, kind) {
  if (busy) return;
  const dialog = byId('preview');
  const body = byId('previewBody');
  previewFile = file;
  const request = previewRequest = {};
  byId('previewTitle').textContent = file.name || 'Encrypted file';
  byId('previewDownload').hidden = !file.key;
  dialog.showModal();
  if (!file.key || !file.name) {
    body.textContent = 'MEGA did not return a readable encryption key for this file.';
    return;
  }
  if (!kind) {
    body.textContent = 'Preview is unavailable for this file type. Download the file to open it.';
    return;
  }
  if (kind === 'media') {
    bridge.play(file);
    return;
  }
  const limit = (kind === 'text' ? 1 : 20) * 1024 ** 2;
  if (file.size > limit) {
    body.textContent = 'This file is too large to preview. Download it to open it.';
    return;
  }
  body.textContent = 'Loading preview…';
  try {
    const bytes = await file.downloadBuffer({forceHttps:true});
    if (previewRequest !== request || !dialog.open) return;
    let content;
    if (kind === 'text') {
      content = document.createElement('pre');
      content.textContent = new TextDecoder().decode(bytes);
    } else if (kind === 'pdf') {
      content = document.createElement('iframe');
      content.title = 'PDF preview';
      previewUrl = URL.createObjectURL(new Blob([bytes], {type:'application/pdf'}));
      content.src = previewUrl;
    } else {
      content = document.createElement('img');
      const extension = file.name.split('.').pop().toLowerCase();
      previewUrl = URL.createObjectURL(new Blob([bytes], {type:'image/' + (extension === 'jpg' ? 'jpeg' : extension)}));
      content.src = previewUrl;
      content.alt = file.name;
      content.onerror = () => { body.textContent = 'This image could not be displayed. Download it to open it.'; };
    }
    body.replaceChildren(content);
  } catch (error) {
    if (previewRequest === request && dialog.open) body.textContent = 'Preview failed. ' + errorMessage(error);
  }
}

window.serverUploadProgress = (done, total) => progress(done, total);
window.serverUploadResult = async result => {
  try {
    if (result?.account) {
      showStatus('Uploaded ' + result.name + ' to server pool account ' + result.account + '.');
      if (active) {
        try { await reloadFolder(active); renderFolder(); } catch {}
      }
      refreshQuotas();
    } else showStatus('Server upload failed. ' + (result?.error || 'Check your server settings and connection.'));
  } finally { setBusy(false); }
};

window.appBack = () => {
  if (byId('sharing').open) { if (!byId('createShare').disabled) byId('sharing').close(); }
  else if (byId('config').open) byId('config').close();
  else if (byId('preview').open) byId('preview').close();
  else if (document.querySelector('dialog[open]')) document.querySelector('dialog[open]').close();
  else if (!busy && !byId('login').hidden) byId('closeLogin').click();
  else if (!busy && active && browsingPath().length > 1) byId('up').click();
  else return false;
  return true;
};

function descendants(folder) {
  const result = [];
  const pending = [...(folder.children || [])];
  while (pending.length) {
    const node = pending.pop();
    result.push(node);
    for (const child of node.children || []) pending.push(child);
  }
  return result;
}

function folderPath(file, root = active.folders[0]) {
  const path = [file];
  while (path[0] !== root && !root.children?.includes(path[0]) && path[0].parent) {
    path.unshift(path[0].parent);
  }
  if (path[0] !== root) path.unshift(root);
  return path;
}

byId('search').oninput = () => { selected.clear(); renderFolder(); };
byId('view').onclick = () => {
  settings.view = settings.view === 'grid' ? 'list' : 'grid';
  bridge.saveSettings(JSON.stringify(settings));
  renderFolder();
};
byId('selectFiles').onclick = () => {
  selecting = !selecting;
  selected.clear();
  renderFolder();
};
byId('selectAll').onclick = () => {
  visible.forEach(file => selected.add(file));
  renderFolder();
};

async function mutation(action, message) {
  if (busy) return;
  setBusy(true);
  try {
    await action();
    await reloadFolder(active);
    showStatus(message);
  } catch (error) {
    try { await reloadFolder(active); } catch {}
    showStatus('Could not complete the operation. ' + errorMessage(error));
  } finally {
    setBusy(false);
    renderFolder();
  }
}

byId('folder').onclick = () => {
  const name = prompt('New folder name')?.trim();
  if (name) mutation(() => active.folders.at(-1).mkdir(name), 'Folder created.');
};

function manage(file) {
  const menu = document.createElement('dialog');
  const title = document.createElement('h2');
  title.textContent = file.name || 'Manage item';
  const actions = document.createElement('div');
  actions.className = 'toolbar';
  function action(label, callback) {
    return button(label, () => { menu.close(); callback(); });
  }
  actions.append(action('Rename', () => {
    const name = prompt('New name', file.name)?.trim();
    if (name && name !== file.name) mutation(() => file.rename(name), 'Renamed.');
  }), action('Move', () => move([file])), action('Move to trash', () => trash([file])),
    button('Close', () => menu.close()));
  menu.append(title, actions);
  menu.onclose = () => menu.remove();
  document.body.append(menu);
  menu.showModal();
}

function move(items) {
  if (!items.length) return showStatus('Select at least one item.');
  const root = active.folders[0];
  const excluded = new Set(items.flatMap(file => [file, ...(file.directory ? descendants(file) : [])]));
  const folders = [root, ...descendants(root).filter(file => file.directory && !excluded.has(file))];
  const picker = document.createElement('dialog');
  const label = document.createElement('label');
  label.textContent = 'Move to a folder in this account';
  const select = document.createElement('select');
  select.append(...folders.map((file, index) => new Option(folderPath(file).map(node => node.name).join(' / '), index)));
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(select, button('Move', () => {
    const target = folders[+select.value];
    picker.close();
    mutation(async () => {
      for (const file of items) if (file.parent !== target) await file.moveTo(target);
    }, 'Selected items moved.');
  }), button('Cancel', () => picker.close()));
  picker.append(label, actions);
  picker.onclose = () => picker.remove();
  document.body.append(picker);
  picker.showModal();
}

function trash(items) {
  if (!items.length) return showStatus('Select at least one item.');
  if (!confirm('Move ' + items.length + ' selected item(s) to MEGA’s Rubbish Bin?')) return;
  const set = new Set(items);
  const roots = items.filter(file => !folderPath(file).slice(0, -1).some(parent => set.has(parent)));
  mutation(async () => { for (const file of roots) await file.delete(false); }, 'Moved to MEGA’s Rubbish Bin.');
}
function deletePermanently(file) {
  const trashRoot = active?.storage?.trash;
  if (locationView !== 'trash' || !trashRoot) return;
  const path = folderPath(file, trashRoot);
  if (!trashRoot.children.includes(path[1])) return;
  if (!confirm('Permanently delete “' + (file.name || 'this item') + '”? This cannot be undone.')) return;
  mutation(() => file.delete(true), 'Permanently deleted.');
}

byId('bulkMove').onclick = () => move([...selected]);
byId('bulkTrash').onclick = () => trash([...selected]);

function quotaEntries() {
  return [...accounts.values()].filter(account => account.quota).map(account => ({
    id:account.email, free:Math.max(0, account.quota.total - account.quota.used)
  }));
}
function renderQuota() {
  let used = 0, total = 0, known = 0;
  const rows = [];
  for (const account of accounts.values()) {
    const quota = account.quota;
    if (quota) {
      used += quota.used;
      total += quota.total;
      known++;
    }
    const row = document.createElement('li');
    row.textContent = account.email + ' · ' + (quota ? formatSize(Math.max(0, quota.total - quota.used)) + ' free' : 'Quota unavailable');
    rows.push(row);
  }
  byId('quotaAccounts').replaceChildren(...rows);
  byId('quota').textContent = accounts.size === 0 ? 'Link your accounts to see their combined storage.' :
    (known ? formatSize(used) + ' used of ' + formatSize(total) + ' across ' + known + ' of ' + accounts.size + ' account(s).' : 'No quota information available.');
}

let quotaUpdate;
function refreshQuotas() {
  if (quotaUpdate) return quotaUpdate;
  renderQuota();
  quotaUpdate = Promise.all([...accounts.values()].map(async account => {
    try {
      if (!account.storage) {
        account.restoring ||= restore(account).finally(() => { account.restoring = null; });
        await account.restoring;
      }
      const quota = await account.storage.api.request({a:'uq', strg:1});
      account.quota = Number.isFinite(quota.cstrg) && Number.isFinite(quota.mstrg)
        ? {used:quota.cstrg, total:quota.mstrg} : null;
    } catch { account.quota = null; }
  })).then(renderQuota).finally(() => { quotaUpdate = null; });
  return quotaUpdate;
}
byId('quotaRefresh').onclick = refreshQuotas;

let priorityDraft;
function renderPriority() {
  byId('priority').replaceChildren(...priorityDraft.map((email, index) => {
    const row = document.createElement('li');
    row.append(document.createTextNode(email + ' '));
    for (const [direction, offset] of [['Up', -1], ['Down', 1]]) {
      const destination = index + offset;
      if (!priorityDraft[destination]) continue;
      const control = button(direction, () => {
        [priorityDraft[index], priorityDraft[destination]] = [priorityDraft[destination], priorityDraft[index]];
        renderPriority();
      });
      row.append(control);
    }
    return row;
  }));
}
byId('settings').onclick = () => {
  byId('rule').value = settings.rule;
  byId('server').value = '';
  byId('apiKey').value = settings.apiKey;
  byId('uploadPath').value = settings.uploadPath;
  priorityDraft = [...new Set([...settings.priority.filter(email => accounts.has(email)), ...accounts.keys()])];
  renderPriority();
  byId('config').showModal();
};
byId('configClose').onclick = () => byId('config').close();
byId('settingsForm').onsubmit = event => {
  event.preventDefault();
  const server = byId('server').value.trim().replace(/\/+$/, '');
  if (bridge.web && server && server !== location.origin) return alert('Use this website’s own server URL.');
  if (server && !/^https:\/\/[^?#]+$/i.test(server) && !(bridge.web && server === location.origin)) return alert('Enter an HTTPS server URL.');
  const apiKey = byId('apiKey').value.trim();
  const uploadPath = byId('uploadPath').value;
  if (uploadPath === 'server' && (!server || !apiKey)) return alert('Enter the companion server URL and API key.');
  const updated = {...settings, server, apiKey, uploadPath,
    rule:byId('rule').value, priority:priorityDraft};
  if (!bridge.saveSettings(JSON.stringify(updated))) return alert('Could not save settings.');
  settings = updated;
  byId('config').close();
};

function openShare(file) {
  shareFile = file;
  shareValue = null;
  byId('shareTitle').textContent = 'Share ' + file.name;
  byId('shareType').value = 'mega';
  byId('inviteOptions').hidden = true;
  byId('shareActions').hidden = true;
  byId('shareStatus').textContent = '';
  byId('sharing').showModal();
}
byId('shareType').onchange = () => {
  byId('inviteOptions').hidden = byId('shareType').value !== 'invite';
  byId('shareActions').hidden = true;
  byId('shareStatus').textContent = '';
};
byId('closeShare').onclick = () => byId('sharing').close();
byId('copyShare').onclick = () => { if (shareValue) bridge.copy(shareValue); };
byId('sendShare').onclick = () => { if (shareValue) bridge.share(shareValue); };
window.shareResult = result => {
  const type = byId('shareType').value;
  for (const id of ['shareType', 'createShare', 'closeShare']) byId(id).disabled = false;
  shareValue = type === 'embed' ? result?.embed : result?.url;
  byId('shareActions').hidden = !shareValue;
  byId('shareStatus').textContent = shareValue ? 'Anyone with this link can view the shared content.' : 'Could not create a share link.';
};
byId('sharing').addEventListener('cancel', event => { if (byId('createShare').disabled) event.preventDefault(); });
byId('createShare').onclick = async () => {
  const type = byId('shareType').value;
  if (type !== 'mega' && (!settings.server || !settings.apiKey)) {
    byId('shareStatus').textContent = 'Add your companion server URL and API key in Settings.';
    return;
  }
  const hours = Number(byId('inviteHours').value);
  if (type === 'invite' && (!Number.isInteger(hours) || hours < 1 || hours > 168)) {
    byId('shareStatus').textContent = 'Enter an expiry from 1 to 168 hours.';
    return;
  }
  if (!confirm('Share this ' + (shareFile.directory ? 'folder' : 'file') + ' with anyone who gets the link?')) return;
  for (const id of ['shareType', 'createShare', 'closeShare']) byId(id).disabled = true;
  byId('shareActions').hidden = true;
  byId('shareStatus').textContent = 'Creating link…';
  try {
    const url = await shareFile.link();
    if (type === 'mega') shareResult({url});
    else bridge.publicLink(settings.server, settings.apiKey, JSON.stringify({url, hours:type === 'invite' ? hours : null}));
  } catch { shareResult(null); }
};


try {
  const saved = JSON.parse(bridge.loadSessions());
  for (const {email, session} of saved) accounts.set(email, {email, session, folders:[], sharedFolders:[], trashFolders:[]});
  if (accounts.size) activate(accounts.values().next().value).then(refreshQuotas);
} catch {
  showStatus('Saved accounts could not be opened. Link your MEGA account again.');
}
