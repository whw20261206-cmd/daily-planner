'use strict';

/* ================= 常量与工具 ================= */
const STORAGE_KEY = 'dailyPlanner.v1';
const DEFAULT_SETTINGS = { startTime: '09:00', endTime: '22:00', autoBreak: true, breakMinutes: 10 };

const QUADRANT_META = {
  q1: { label: '重要且紧急', color: '#e5484d', tip: '马上执行' },
  q2: { label: '重要不紧急', color: '#f76b15', tip: '定好时间执行' },
  q3: { label: '紧急不重要', color: '#1688c7', tip: '尽快处理 / 委托他人' },
  q4: { label: '不紧急不重要', color: '#8a94a6', tip: '尽量少做' },
};
const IMP_LABELS = { 1: '低', 2: '中', 3: '高', 4: '很高' };
const URG_LABELS = { 1: '不急', 2: '一般', 3: '急', 4: '非常急' };

const pad = n => String(n).padStart(2, '0');
const toMin = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };
const fromMin = m => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = loadState();
let currentDate = todayStr();
let matrixFilter = null;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      return { days: s.days || {}, settings: Object.assign({}, DEFAULT_SETTINGS, s.settings || {}) };
    }
  } catch (e) { /* 数据损坏时重置 */ }
  return { days: {}, settings: Object.assign({}, DEFAULT_SETTINGS) };
}
function saveState() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
function dayTasks() { if (!state.days[currentDate]) state.days[currentDate] = []; return state.days[currentDate]; }

/* ================= 自然语言解析 ================= */
function extractDeadline(text) {
  let m = text.match(/(?:截止|完成)?\s*(\d{1,2})[:：](\d{2})(?:\s*(?:前|之前|完成))?/);
  if (m) return { hhmm: `${pad(+m[1] % 24)}:${m[2]}`, text: m[0] };
  m = text.match(/(?:截止|完成)?\s*(凌晨|早上|上午|中午|下午|晚上|夜)?\s*(\d{1,2})\s*点(?:\s*(半|一刻|三刻|30|15|45))?(?:\s*(?:前|之前|完成))?/);
  if (m) {
    let h = +m[2];
    const p = m[1] || '';
    if (p === '下午' || p === '晚上') { if (h < 12) h += 12; }
    else if (p === '中午') { if (h < 11) h += 12; }
    else if (p === '凌晨' || p === '早上') { if (h === 12) h = 0; }
    else if (h < 6) h += 12; // 裸“4点”通常指下午
    let min = 0;
    if (m[3] === '半' || m[3] === '30') min = 30;
    else if (m[3] === '一刻' || m[3] === '15') min = 15;
    else if (m[3] === '三刻' || m[3] === '45') min = 45;
    return { hhmm: `${pad(h % 24)}:${pad(min)}`, text: m[0] };
  }
  return null;
}

function parseLine(line) {
  let text = line.trim();
  const t = { id: uid(), title: text, minutes: 60, deadline: null, importance: 2, urgency: 2, done: false, note: '' };

  const dur = text.match(/(\d+(?:\.\d+)?)\s*(个?小时|小時|小时|分钟|分鐘|min|mins|h|hr|hrs|分)/i);
  if (dur) {
    const n = parseFloat(dur[1]);
    const u = dur[2].toLowerCase();
    t.minutes = (u.includes('h') || u.includes('小时') || u.includes('小時')) ? Math.round(n * 60) : Math.round(n);
    t.minutes = Math.max(5, t.minutes);
    text = text.replace(dur[0], '').trim();
  }

  const dl = extractDeadline(text);
  if (dl) {
    t.deadline = dl.hhmm;
    text = text.replace(dl.text, '').replace(/\s*(?:前|之前|完成)\s*$/, '').trim();
  }

  t.title = text.replace(/^[,，、;；:：\-—\s]+|[,，、;；:：\-—\s]+$/g, '').replace(/\s{2,}/g, ' ') || line.trim();

  if (/重要|必须|关键|重点|核心|优先|汇报|客户|领导|老板|面试|考试|正式|deadline/i.test(text)) t.importance = Math.max(t.importance, 3);
  if (/不重要|次要|随便|琐事|娱乐|刷剧|游戏|放松/i.test(text)) t.importance = 1;
  if (/紧急|急|尽快|马上|立刻|截止|现在|催|加急|asap/i.test(text)) t.urgency = Math.max(t.urgency, 3);
  if (/不急|有空再说|慢慢|改天|以后|闲了/i.test(text)) t.urgency = 1;
  if (t.deadline) {
    const diff = toMin(t.deadline) - nowMin();
    if (diff <= 60) t.urgency = Math.max(t.urgency, 4);
    else if (diff <= 180) t.urgency = Math.max(t.urgency, 3);
  }
  return t;
}

/* ================= 优先级 ================= */
function score(t) {
  let s = t.importance * 3 + t.urgency * 2;
  if (t.deadline) {
    const diff = toMin(t.deadline) - nowMin();
    if (diff >= 0 && diff <= 120) s += 3;
    else if (diff >= 0 && diff <= 360) s += 1;
  }
  return s;
}
function quadrantOf(t) { return t.importance >= 3 ? (t.urgency >= 3 ? 'q1' : 'q2') : (t.urgency >= 3 ? 'q3' : 'q4'); }

/* ================= 自动排程 ================= */
function splitFree(free, from, to) {
  const next = [];
  for (const f of free) {
    if (to <= f.start || from >= f.end) { next.push(f); continue; }
    if (from > f.start) next.push({ start: f.start, end: from });
    if (to < f.end) next.push({ start: to, end: f.end });
  }
  return next;
}

function generateSchedule(tasks, settings) {
  const start = toMin(settings.startTime);
  const end = toMin(settings.endTime);
  const breakMins = settings.autoBreak ? Math.max(0, settings.breakMinutes) : 0;
  const todo = tasks.filter(t => !t.done).sort((a, b) =>
    score(b) - score(a) ||
    (a.deadline || '99:99').localeCompare(b.deadline || '99:99') ||
    a.minutes - b.minutes
  );

  let free = [{ start, end }];
  const blocks = [];
  const overflow = [];

  todo.forEach((task, i) => {
    const isLast = i === todo.length - 1;
    let need = task.minutes + (breakMins && !isLast ? breakMins : 0);
    const dl = task.deadline ? Math.min(toMin(task.deadline), end) : end;
    let placed = null;
    for (const f of free) {
      if (f.end - f.start >= need && f.start + need <= dl) { placed = { start: f.start, end: f.start + need }; break; }
    }
    if (!placed && breakMins && !isLast) {
      need = task.minutes;
      for (const f of free) {
        if (f.end - f.start >= need && f.start + need <= dl) { placed = { start: f.start, end: f.start + need }; break; }
      }
    }
    if (!placed) { overflow.push(task); return; }

    const taskStart = placed.start;
    const taskEnd = taskStart + task.minutes;
    blocks.push({ type: 'task', task, start: taskStart, end: taskEnd });
    const hasBreak = breakMins && !isLast && placed.end > taskEnd;
    if (hasBreak) blocks.push({ type: 'break', start: taskEnd, end: placed.end });
    free = splitFree(free, placed.start, placed.end);
  });

  while (blocks.length && blocks[blocks.length - 1].type === 'break') blocks.pop();
  blocks.sort((a, b) => a.start - b.start || (a.type === 'task' ? 0 : 1) - (b.type === 'task' ? 0 : 1));
  return { blocks, overflow };
}

/* ================= 渲染 ================= */
function renderBlock(b) {
  if (b.type === 'break') {
    return `<div class="tl-block break"><div class="tl-time">${fromMin(b.start)} – ${fromMin(b.end)}</div><div class="tl-body"><div class="tl-title">☕ 休息一下</div><div class="tl-meta"><span>${b.end - b.start} 分钟</span></div></div></div>`;
  }
  const q = quadrantOf(b.task);
  const meta = QUADRANT_META[q];
  return `<div class="tl-block q-${q}">
    <div class="tl-time">${fromMin(b.start)} – ${fromMin(b.end)}</div>
    <div class="tl-body">
      <div class="tl-title">${esc(b.task.title)}</div>
      <div class="tl-meta">
        <span class="badge" style="background:${meta.color}1a;color:${meta.color}">${meta.label}</span>
        <span>${b.task.minutes} 分钟</span>
        ${b.task.deadline ? `<span>⏳ 截止 ${esc(b.task.deadline)}</span>` : ''}
      </div>
    </div>
    <input type="checkbox" class="tl-check" data-id="${b.task.id}" title="标记完成">
  </div>`;
}

function renderMatrix() {
  const tasks = dayTasks();
  const buckets = { q1: [], q2: [], q3: [], q4: [] };
  tasks.forEach(t => buckets[quadrantOf(t)].push(t));
  $('#matrixGrid').innerHTML = Object.keys(QUADRANT_META).map(q => {
    const meta = QUADRANT_META[q];
    const list = buckets[q].slice(0, 3);
    const more = buckets[q].length - list.length;
    return `<div class="quad${matrixFilter === q ? ' active' : ''}" data-q="${q}" style="--c:${meta.color}">
      <div class="quad-head"><span class="quad-name">${meta.label}</span><span class="quad-count">${buckets[q].length}</span></div>
      <div class="quad-tip">${meta.tip}</div>
      <ul class="quad-list">
        ${list.map(t => `<li>${esc(t.title)}${t.done ? ' <span class="done-mark">✓</span>' : ''}</li>`).join('') || '<li class="empty">暂无</li>'}
        ${more ? `<li class="more">还有 ${more} 项…</li>` : ''}
      </ul>
    </div>`;
  }).join('');
}

function renderTable() {
  const tasks = [...dayTasks()].sort((a, b) => score(b) - score(a));
  const tbody = $('#taskBody');
  $('#taskCount').textContent = tasks.length;
  if (!tasks.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-row">还没有待办，先在上方添加几项吧～</td></tr>';
    return;
  }
  tbody.innerHTML = tasks.map(t => {
    if (matrixFilter && quadrantOf(t) !== matrixFilter) return '';
    const q = quadrantOf(t);
    const meta = QUADRANT_META[q];
    return `<tr class="row-${q}${t.done ? ' row-done' : ''}">
      <td><input type="checkbox" class="done-toggle" data-id="${t.id}"${t.done ? ' checked' : ''}></td>
      <td class="title-cell">${esc(t.title)}</td>
      <td>${t.minutes} 分钟</td>
      <td>${t.deadline ? esc(t.deadline) : '—'}</td>
      <td><select data-id="${t.id}" data-field="importance">${[1, 2, 3, 4].map(v => `<option value="${v}"${v === t.importance ? ' selected' : ''}>${IMP_LABELS[v]}</option>`).join('')}</select></td>
      <td><select data-id="${t.id}" data-field="urgency">${[1, 2, 3, 4].map(v => `<option value="${v}"${v === t.urgency ? ' selected' : ''}>${URG_LABELS[v]}</option>`).join('')}</select></td>
      <td><span class="badge" style="background:${meta.color}1a;color:${meta.color}">${meta.label}</span></td>
      <td><button class="icon-btn del-btn" data-id="${t.id}" title="删除">🗑</button></td>
    </tr>`;
  }).join('');
}

function renderPlan() {
  const tasks = dayTasks();
  if (!tasks.length) {
    $('#timeline').innerHTML = '<div class="empty-state">添加待办后，这里会自动生成今日时间表。</div>';
    $('#planStats').innerHTML = '';
    return;
  }
  const { blocks, overflow } = generateSchedule(tasks, state.settings);
  const html = blocks.map(renderBlock).join('');
  const overflowHtml = overflow.length
    ? `<div class="overflow-box"><div class="overflow-title">⚠️ 今日排不下的 ${overflow.length} 项（建议挪到明天）</div>${overflow.map(t => `<span class="chip">${esc(t.title)}（${t.minutes} 分钟）</span>`).join('')}</div>`
    : '';
  $('#timeline').innerHTML = (html || '<div class="empty-state">今天没有待安排的任务，都完成啦 🎉</div>') + overflowHtml;

  const pending = tasks.filter(t => !t.done);
  const totalMin = pending.reduce((s, t) => s + t.minutes, 0);
  const lastEnd = blocks.filter(b => b.type === 'task').reduce((mx, b) => Math.max(mx, b.end), 0);
  $('#planStats').innerHTML = [
    `<span>待安排 <b>${pending.length}</b> 项</span>`,
    `<span>共 <b>${totalMin}</b> 分钟</span>`,
    lastEnd ? `<span>预计 <b>${fromMin(lastEnd)}</b> 完成</span>` : '',
  ].join('');
}

function renderProgress() {
  const tasks = dayTasks();
  const total = tasks.reduce((s, t) => s + t.minutes, 0);
  const done = tasks.filter(t => t.done).reduce((s, t) => s + t.minutes, 0);
  const pct = total ? Math.round(done / total * 100) : 0;
  $('#progressBar').style.width = pct + '%';
  $('#progressText').textContent = total ? `已完成 ${done} / ${total} 分钟（${pct}%），共 ${tasks.length} 项` : '今天还没有任务';
  $('#doneCount').textContent = tasks.filter(t => t.done).length + '/' + tasks.length;
}

function renderAll() { renderMatrix(); renderTable(); renderPlan(); renderProgress(); }

/* ================= 操作 ================= */
function addQuick() {
  const text = $('#quickText').value.trim();
  if (!text) { toast('请先输入待办内容'); return; }
  const tasks = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(parseLine);
  dayTasks().push(...tasks);
  saveState();
  $('#quickText').value = '';
  renderAll();
  toast(`已添加 ${tasks.length} 项待办`);
}

function addDetail() {
  const title = $('#dTitle').value.trim();
  if (!title) { toast('请填写任务名称'); return; }
  const t = {
    id: uid(),
    title,
    minutes: Math.max(5, parseInt($('#dMinutes').value, 10) || 30),
    deadline: $('#dDeadline').value || null,
    importance: +$('#dImportance').value,
    urgency: +$('#dUrgency').value,
    done: false,
    note: $('#dNote').value.trim(),
  };
  dayTasks().push(t);
  saveState();
  $('#dTitle').value = '';
  $('#dDeadline').value = '';
  $('#dNote').value = '';
  $('#dImportance').value = '2';
  $('#dUrgency').value = '2';
  renderAll();
  toast('已添加到清单');
}

function loadSample() {
  const samples = [
    '写季度工作总结 2小时 下午5点前 重要',
    '回复客户邮件 30分钟 紧急',
    '准备明天演示文稿 1.5小时 重要',
    '健身锻炼 1小时',
    '买菜 20分钟',
    '刷短视频 30分钟 不重要',
  ];
  dayTasks().push(...samples.map(parseLine));
  saveState();
  renderAll();
  toast('已填入示例待办');
}

function toggleDone(id, done) {
  const t = dayTasks().find(x => x.id === id);
  if (!t) return;
  t.done = done;
  saveState();
  renderAll();
}
function updateTask(id, field, val) {
  const t = dayTasks().find(x => x.id === id);
  if (!t) return;
  t[field] = val;
  saveState();
  renderAll();
}
function deleteTask(id) {
  state.days[currentDate] = dayTasks().filter(x => x.id !== id);
  saveState();
  renderAll();
  toast('已删除');
}

function exportMarkdown() {
  const tasks = [...dayTasks()].sort((a, b) => score(b) - score(a));
  const { blocks } = generateSchedule(tasks, state.settings);
  const lines = [`# 今日计划 ${currentDate}`, '', '## 待办清单', '', '| 归类 | 任务 | 时长 | 截止 | 状态 |', '| --- | --- | --- | --- | --- |'];
  tasks.forEach(t => {
    lines.push(`| ${QUADRANT_META[quadrantOf(t)].label} | ${t.title} | ${t.minutes} 分钟 | ${t.deadline || '-'} | ${t.done ? '已完成' : '待办'} |`);
  });
  lines.push('', '## 时间表', '');
  if (blocks.length) {
    blocks.forEach(b => {
      if (b.type === 'break') lines.push(`- ${fromMin(b.start)} - ${fromMin(b.end)}：休息`);
      else lines.push(`- ${fromMin(b.start)} - ${fromMin(b.end)}：${b.task.title}（${b.task.minutes} 分钟）`);
    });
  } else {
    lines.push('（暂无安排）');
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `今日计划-${currentDate}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(a.href);
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

/* ================= 事件绑定与初始化 ================= */
function init() {
  $('#planDate').value = currentDate;
  $('#startTime').value = state.settings.startTime;
  $('#endTime').value = state.settings.endTime;
  $('#breakMinutes').value = state.settings.breakMinutes;
  $('#autoBreak').checked = state.settings.autoBreak;

  $('#addQuickBtn').addEventListener('click', addQuick);
  $('#quickText').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) addQuick(); });
  $('#addDetailBtn').addEventListener('click', addDetail);
  $('#sampleBtn').addEventListener('click', loadSample);

  $('#planDate').addEventListener('change', e => { currentDate = e.target.value || todayStr(); matrixFilter = null; renderAll(); });
  $('#todayBtn').addEventListener('click', () => { currentDate = todayStr(); $('#planDate').value = currentDate; matrixFilter = null; renderAll(); toast('已回到今天'); });
  $('#generateBtn').addEventListener('click', () => { renderPlan(); toast('时间表已重新生成'); });
  $('#exportBtn').addEventListener('click', exportMarkdown);
  $('#clearDoneBtn').addEventListener('click', () => {
    state.days[currentDate] = dayTasks().filter(t => !t.done);
    saveState();
    renderAll();
    toast('已清空已完成项');
  });
  $('#clearAllBtn').addEventListener('click', () => {
    if (confirm(`确定清空 ${currentDate} 的全部待办吗？`)) {
      state.days[currentDate] = [];
      saveState();
      renderAll();
      toast('已清空当日待办');
    }
  });

  $('#matrixGrid').addEventListener('click', e => {
    const q = e.target.closest('.quad');
    if (!q) return;
    matrixFilter = matrixFilter === q.dataset.q ? null : q.dataset.q;
    renderMatrix();
    renderTable();
  });

  $('#taskBody').addEventListener('click', e => {
    const del = e.target.closest('.del-btn');
    if (del) { deleteTask(del.dataset.id); return; }
  });
  $('#taskBody').addEventListener('change', e => {
    const toggle = e.target.closest('.done-toggle');
    if (toggle) { toggleDone(toggle.dataset.id, toggle.checked); return; }
    const sel = e.target.closest('select[data-field]');
    if (sel) updateTask(sel.dataset.id, sel.dataset.field, +sel.value);
  });
  $('#timeline').addEventListener('change', e => {
    const c = e.target.closest('.tl-check');
    if (c) toggleDone(c.dataset.id, c.checked);
  });

  ['startTime', 'endTime', 'breakMinutes'].forEach(id => {
    $('#' + id).addEventListener('change', () => {
      const el = $('#' + id);
      state.settings[id] = id === 'breakMinutes' ? Math.max(0, parseInt(el.value, 10) || 0) : el.value;
      saveState();
      renderPlan();
    });
  });
  $('#autoBreak').addEventListener('change', e => { state.settings.autoBreak = e.target.checked; saveState(); renderPlan(); });

  renderAll();
}
init();