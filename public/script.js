const fileInput = document.getElementById('fileInput');
const startBtn = document.getElementById('startBtn');
const progressText = document.getElementById('progressText');
const progressBarInner = document.getElementById('progressBarInner');
const resultList = document.getElementById('resultList');
const summary = document.getElementById('summary');
const csvPathSpan = document.getElementById('csvPath');
const csvDirInput = document.getElementById('csvDir');
const csvDirShownSpan = document.getElementById('csvDirShown');
const dropzone = document.getElementById('dropzone');
const browseBtn = document.getElementById('browseBtn');

// Directory modal elements
const dirModal = document.getElementById('dirModal');
const closeDirModal = document.getElementById('closeDirModal');
const cancelDir = document.getElementById('cancelDir');
const confirmDir = document.getElementById('confirmDir');
const directoryList = document.getElementById('directoryList');
const currentPathEl = document.getElementById('currentPath');
const goRoot = document.getElementById('goRoot');
const goParent = document.getElementById('goParent');

// Completion modal elements
const doneModal = document.getElementById('doneModal');
const closeDoneModal = document.getElementById('closeDoneModal');
const ackDone = document.getElementById('ackDone');
const doneCsvPath = document.getElementById('doneCsvPath');
const doneMsg = document.getElementById('doneMsg');

let selectedFiles = [];
let selectedDirPath = '';
let currentBrowsePath = '';

// Drag & Drop styling and behavior
['dragenter', 'dragover'].forEach(evt => {
  dropzone.addEventListener(evt, e => {
    e.preventDefault();
    dropzone.style.borderColor = '#5b8cff';
  });
});
['dragleave', 'drop'].forEach(evt => {
  dropzone.addEventListener(evt, e => {
    e.preventDefault();
    dropzone.style.borderColor = '#2b3a64';
  });
});
dropzone.addEventListener('drop', e => {
  const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/'));
  selectedFiles = files;
  renderList();
});

// File input selection
fileInput.addEventListener('change', (e) => {
  selectedFiles = Array.from(e.target.files).filter(f => f.type.startsWith('image/'));
  renderList();
});

function renderList(){
  resultList.innerHTML = '';
  selectedFiles.forEach((f, idx) => {
    const li = document.createElement('li');
    li.innerHTML = `<span>${idx+1}. ${f.name}</span><span class="status">等待</span>`;
    resultList.appendChild(li);
  });
}

function progress(done, total){
  const pct = total ? Math.round((done/total)*100) : 0;
  progressBarInner.style.width = pct + '%';
  progressText.textContent = total ? `已完成 ${done}/${total}` : '等待开始...';
}

// Directory Picker Logic
// Prefer native directory picker when available
async function pickDirectoryNative(){
  if ('showDirectoryPicker' in window) {
    try {
      const handle = await window.showDirectoryPicker();
      return handle; // FileSystemDirectoryHandle
    } catch (e) {
      throw e;
    }
  }
  return null;
}

// Fallback modal (legacy)
function openDirModal(initialPath = '/'){
  dirModal.style.display = 'block';
  loadDirectory(initialPath);
}

function closeDir(){
  dirModal.style.display = 'none';
}

async function loadDirectory(pathStr){
  try {
    const qs = pathStr ? `?path=${encodeURIComponent(pathStr)}` : '';
    const resp = await fetch(`/api/directories${qs}`);
    if (!resp.ok) throw new Error('目录读取失败');
    const data = await resp.json();
    currentBrowsePath = data.current || '/';
    currentPathEl.textContent = currentBrowsePath;
    directoryList.innerHTML = '';

    (data.directories || []).forEach(dir => {
      const item = document.createElement('div');
      item.className = 'directory-item';
      item.innerHTML = `<span class="directory-icon">📁</span><span>${dir.name}</span>`;
      item.addEventListener('click', () => loadDirectory(dir.path));
      item.addEventListener('dblclick', () => selectDirectory(dir.path));
      directoryList.appendChild(item);
    });

    goParent.disabled = !data.parent;
    goParent.onclick = () => data.parent && loadDirectory(data.parent);
    goRoot.onclick = () => loadDirectory('/');
  } catch (e) {
    alert(e.message || '无法读取目录');
  }
}

function selectDirectory(pathStr){
  selectedDirPath = pathStr;
  Array.from(directoryList.children).forEach(el => el.classList.remove('selected'));
}

browseBtn.addEventListener('click', async () => {
  // Try native directory picker first
  const native = await pickDirectoryNative().catch(() => null);
  if (native) {
    csvDirInput.value = '(通过浏览器授权的本地文件夹)';
    // Store handle for saving later
    window.__csvDirHandle = native;
    return;
  }
  // Fallback to in-app modal browsing
  openDirModal('/');
});

closeDirModal.addEventListener('click', closeDir);
cancelDir.addEventListener('click', closeDir);
confirmDir.addEventListener('click', () => {
  const finalPath = selectedDirPath || currentBrowsePath || '/';
  csvDirInput.value = finalPath;
  closeDir();
});

directoryList.addEventListener('click', (e) => {
  const item = e.target.closest('.directory-item');
  if (!item) return;
  Array.from(directoryList.children).forEach(el => el.classList.remove('selected'));
  item.classList.add('selected');
  const name = item.querySelector('span:nth-child(2)').textContent;
  selectedDirPath = (currentBrowsePath.endsWith('\\') || currentBrowsePath.endsWith('/'))
    ? currentBrowsePath + name
    : currentBrowsePath + (process.platform === 'win32' ? '\\' : '/') + name;
});

function showDoneModal(path){
  doneCsvPath.textContent = path || '';
  doneModal.style.display = 'block';
}

function closeDone(){
  doneModal.style.display = 'none';
}

closeDoneModal.addEventListener('click', closeDone);
ackDone.addEventListener('click', closeDone);

startBtn.addEventListener('click', async () => {
  if (!selectedFiles.length) {
    alert('请先选择图片');
    return;
  }
  startBtn.disabled = true;
  summary.style.display = 'none';
  
  // 显示进度相关元素
  progressText.style.display = 'block';
  document.querySelector('.progress-bar').style.display = 'block';
  
  progress(0, selectedFiles.length);
  progressText.textContent = '开始上传并识别...';

  // 逐张上传并更新 UI
  const csvDirValue = (csvDirInput && csvDirInput.value) ? csvDirInput.value.trim() : '';
  const results = [];
  let successCount = 0;
  let failCount = 0;
  for (let i = 0; i < selectedFiles.length; i++) {
    const f = selectedFiles[i];
    const li = resultList.children[i];
    try {
      const fd = new FormData();
      fd.append('image', f);
      if (csvDirValue) fd.append('csv_dir', csvDirValue);
      li && (li.querySelector('.status').textContent = '上传/识别中...');
      const resp = await fetch('/api/process-one', { method: 'POST', body: fd });
      const data = await resp.json().catch(() => ({}));
      results.push(data);
      if (data && !data.error) {
        li && (li.querySelector('.status').textContent = '完成');
        li && (li.style.borderColor = '#20c997');
        successCount++;
      } else {
        li && (li.querySelector('.status').textContent = '失败');
        li && (li.style.borderColor = '#ef4444');
        failCount++;
      }
    } catch (e) {
      results.push({ filename: f.name, error: e.message || String(e) });
      li && (li.querySelector('.status').textContent = '失败');
      li && (li.style.borderColor = '#ef4444');
      failCount++;
    }
    progress(i + 1, selectedFiles.length);
  }

  // 汇总保存 CSV
  try {
    const resp = await fetch('/api/save-csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ results, csv_dir: csvDirValue })
    });
    const data = await resp.json();
    csvPathSpan.textContent = data.csv_path || '';
    if (csvDirShownSpan) csvDirShownSpan.textContent = data.csv_dir || '';
    summary.style.display = 'block';
  } catch (e) {
    console.warn('保存 CSV 失败：', e);
  }

  progressText.textContent = failCount > 0 ? `完成（成功 ${successCount}，失败 ${failCount}）` : '全部完成';
  if (doneMsg) {
    doneMsg.textContent = failCount > 0 ? `已完成（成功 ${successCount}，失败 ${failCount}）` : '全部任务已完成！';
  }
  showDoneModal(csvPathSpan.textContent);
  startBtn.disabled = false;
});