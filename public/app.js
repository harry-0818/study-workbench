/* 学习工作台 — 前端逻辑
 * 数据全部存在 localStorage：任务 / 打卡 / 专注时长 / 错题本 / 对话记录
 */
(() => {
  'use strict';

  const STORE_KEY = 'study-workbench-v1';
  const TOKEN_KEY = 'study-workbench-token';

  (function takeTokenFromUrl() {
    try {
      const params = new URLSearchParams(location.search);
      const incoming = params.get('token');
      if (!incoming) return;
      localStorage.setItem(TOKEN_KEY, incoming);
      params.delete('token');
      const qs = params.toString();
      history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`);
    } catch { /* ignore */ }
  })();

  const authHeaders = () => {
    const token = localStorage.getItem(TOKEN_KEY);
    return token ? { 'X-Token': token } : {};
  };

  let syncReady = false;
  let serverRev = 0;
  let pushing = false;
  let pushTimer = null;
  const DEFAULT_SETTINGS = { apiKey: '', model: 'deepseek-flash', remindHour: 18, webSearch: true, webSearchDepth: 'fast' };
  const VISION_MODELS = new Set(['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']);
  const MODEL_ALIAS = { 'deepseek-chat': 'deepseek-flash', 'deepseek-reasoner': 'deepseek-v4-pro' };
  const SUBJECTS = [
    { id: 'chinese', name: '语文', fg: '#8a5a2b', bg: '#f7ecdd', hint: '可以贴原文、题干、作文材料，或者你写的答案。',
      exampleLabel: '语文 · 文言虚词', example: '《赤壁赋》里「而」的用法怎么系统梳理？' },
    { id: 'math', name: '数学', fg: '#3c5aa6', bg: '#e8eefb', hint: '公式可以用 $...$ 写，卡住的那一步也贴给我。',
      exampleLabel: '数学 · 导数最值', example: '已知 f(x)=x³-3x²+2，求 [0,3] 上的最值，我求导后卡住了。' },
    { id: 'english', name: '英语', fg: '#a44a4a', bg: '#fdeaea', hint: '阅读题干、选项、长难句，或者语法点都行。',
      exampleLabel: '英语 · 主旨题', example: '阅读主旨题两个选项都对，怎么快速排除？' },
    { id: 'physics', name: '物理', fg: '#2f6b4f', bg: '#e6f0e9', hint: '把已知条件、受力情况或运动过程写清楚。',
      exampleLabel: '物理 · 受力分析', example: '滑块沿斜面下滑，摩擦力方向怎么判断？' },
    { id: 'chemistry', name: '化学', fg: '#7a4f9e', bg: '#f1e9f8', hint: '方程式、实验现象、计算过程都可以贴。',
      exampleLabel: '化学 · 方程式配平', example: '配平 FeS2 + O2 → Fe2O3 + SO2，并说明反应条件。' },
    { id: 'biology', name: '生物', fg: '#4a7a2f', bg: '#ecf4e4', hint: '概念、遗传图谱、实验设计都可以问。',
      exampleLabel: '生物 · 遗传比例', example: '两对等位基因自由交配，后代表现型比例怎么算？' },
    { id: 'politics', name: '政治', fg: '#9a5a1e', bg: '#fbeedf', hint: '把材料和题目一起贴来，我帮你搭答题框架。',
      exampleLabel: '政治 · 哲学原理', example: '「矛盾普遍性与特殊性」怎么用在材料题里？' },
    { id: 'history', name: '历史', fg: '#7a5a3a', bg: '#f3ebdf', hint: '史料、时间点、要比较的对象都可以贴。',
      exampleLabel: '历史 · 材料题', example: '分析 19 世纪中后期中国社会结构变化，怎么分层作答？' },
    { id: 'geography', name: '地理', fg: '#2b6f7a', bg: '#e3f1f2', hint: '图表题把图例和坐标说清楚，我帮你读图。',
      exampleLabel: '地理 · 等高线', example: '等高线地形图怎么判断河流流向和流速？' },
  ];
  const SUBJECT_MAP = Object.fromEntries(SUBJECTS.map((s) => [s.id, s]));
  const SUBJECT_LABEL = Object.fromEntries(SUBJECTS.map((s) => [s.id, s.name]));
  const subjectOf = (id) => SUBJECT_MAP[id] || SUBJECTS[1];
  const blankChats = () => Object.fromEntries(SUBJECTS.map((s) => [s.id, []]));

  const DEFAULT_TASKS = [
    { subject: 'math', text: '完成 1 组限时练习（20 分钟）' },
    { subject: 'english', text: '背 40 个单词（早晚各一遍）' },
    { subject: 'chinese', text: '读 1 篇时评，摘 3 个论点' },
    { subject: 'physics', text: '复盘 3 道错题，写清错因' },
  ];

  const SHARED_RULES =
    '中文回答，语气清楚、不啰嗦；公式一律用 $...$ 行内 LaTeX 或 $$...$$ 独立公式。' +
    '如果学生发来图片，先用一句话复述你识别到的题目，识别不清的地方直接说明并请他补拍。' +
    '如果题目信息不全，先指出缺什么再给可做的部分。如果学生明确说只要提示，就不要给完整答案。' +
    '如果联网查到了资料，回答里要注明来源；没查到就直接说没查到，不要编造链接。';

  const SUBJECT_FOCUS = {
    chinese: '文言文先断句、再逐句落实重点实词与句式；现代文阅读先判断题型，再给可套用的答题思路；诗歌鉴赏按「意象—手法—情感」三层展开；作文先审题立意、再列提纲。',
    math: '先点明考点，再讲突破口，然后分步推导，关键变形不跳步，最后总结易错点与可迁移结论。',
    english: '先给结论（答案 / 正确选项 / 句子主干），再拆依据：语法结构、词汇辨析、上下文逻辑；指出干扰项错在哪，最后给可迁移表达。',
    physics: '先明确研究对象与过程（受力分析、运动分段或电路化简），再写公式和适用条件，代入时统一单位，最后检查数量级与方向。',
    chemistry: '方程式先配平并注明反应条件；实验题按「操作—现象—结论」组织；计算题写清物质的量与守恒关系。',
    biology: '概念题回到教材表述；遗传题写清基因型推导与概率计算；实验题明确自变量、因变量与对照。',
    politics: '先定位教材模块（经济 / 政治 / 文化 / 哲学），再给答题框架与术语，结合材料分点作答，避免空喊口号。',
    history: '先定时空与阶段特征，再做史料分层（背景—内容—影响），分点作答并写明史实依据。',
    geography: '自然地理抓要素与过程，人文地理抓区位因素；图表题先读图例与坐标，再描述分布特征并解释成因。',
  };

  const SYSTEM_PROMPTS = Object.fromEntries(
    SUBJECTS.map((s) => [
      s.id,
      `你是一位有 20 年经验的中国高中${s.name}老师，正在辅导一名高中生。` +
        '请按这个顺序讲：1) 一句话点明这道题考什么；2) 讲突破口和思路（为什么想到这一步）；' +
        '3) 拆成清晰步骤，依据写明白；4) 总结易错点和可迁移的结论。' +
        SUBJECT_FOCUS[s.id] + SHARED_RULES,
    ]),
  );

  /* ---------- 状态 ---------- */
  const blank = () => ({ settings: { ...DEFAULT_SETTINGS }, days: {}, mistakes: [], chats: blankChats(), lastReminder: '' });
  let state = loadState();
  let currentSubject = (() => {
    try {
      const saved = localStorage.getItem('study-workbench-subject');
      return SUBJECT_MAP[saved] ? saved : 'math';
    } catch {
      return 'math';
    }
  })();
  let sending = false;
  let pendingImage = null; // { dataUrl, thumb, name }
  let webSwitchWarned = false;

  function normalizeState(parsed) {
    if (!parsed || typeof parsed !== 'object') return blank();
    const settings = { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) };
    if (MODEL_ALIAS[settings.model]) settings.model = MODEL_ALIAS[settings.model];
    return {
      ...blank(),
      ...parsed,
      settings,
      chats: { ...blankChats(), ...(parsed.chats || {}) },
      mistakes: Array.isArray(parsed.mistakes) ? parsed.mistakes : [],
      days: parsed.days && typeof parsed.days === 'object' ? parsed.days : {},
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return blank();
      return normalizeState(JSON.parse(raw));
    } catch {
      return blank();
    }
  }

  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* 配额满时忽略 */ }
    schedulePush();
  }

  function schedulePush() {
    if (!syncReady) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(pushState, 600);
  }

  async function pushState() {
    if (!syncReady || pushing) return;
    pushing = true;
    try {
      const res = await fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ state, rev: serverRev }),
      });
      if (res.status === 401) { showPairGate(); return; }
      if (res.ok) {
        const data = await res.json();
        if (typeof data.rev === 'number') serverRev = data.rev;
      }
    } catch { /* 离线时等下一轮 */ } finally {
      pushing = false;
    }
  }

  async function pullState() {
    if (!syncReady || pushing || sending || document.hidden) return;
    try {
      const res = await fetch('/api/state', { headers: authHeaders() });
      if (res.status === 401) { showPairGate(); return; }
      if (!res.ok) return;
      const data = await res.json();
      if (!data.state) return;
      if (typeof data.rev === 'number' && data.rev > serverRev) {
        const countMsgs = (snap) => Object.values(snap.chats || {}).reduce((n, arr) => n + (arr?.length || 0), 0);
        const beforeMsgs = countMsgs(state);
        serverRev = data.rev;
        state = normalizeState(data.state);
        const afterMsgs = countMsgs(state);
        if (afterMsgs > beforeMsgs) toast('手机同步来新内容');
        try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
        renderAll();
      }
    } catch { /* ignore */ }
  }

  async function initSync() {
    try {
      const res = await fetch('/api/state', { headers: authHeaders() });
      if (res.status === 401) { showPairGate(); return; }
      if (!res.ok) return;
      const data = await res.json();
      if (data.state) {
        state = normalizeState(data.state);
        serverRev = typeof data.rev === 'number' ? data.rev : 0;
        try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
        renderAll();
      } else {
        syncReady = true;
        await pushState();
        return;
      }
    } catch { /* 离线：只用本地 */ } finally {
      syncReady = true;
    }
  }

  const pad = (n) => String(n).padStart(2, '0');
  const dateKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const todayKey = () => dateKey();
  const uid = () => Math.random().toString(36).slice(2, 9);

  function today() {
    const key = todayKey();
    if (!state.days[key]) {
      state.days[key] = {
        tasks: DEFAULT_TASKS.map((t) => ({ id: uid(), ...t, done: false })),
        checkin: false,
        focusMin: 0,
      };
      save();
    }
    return state.days[key];
  }

  const $ = (sel) => document.querySelector(sel);
  const el = {
    todayLabel: $('#todayLabel'), streakBadge: $('#streakBadge'),
    ringFg: $('#ringFg'), pctText: $('#pctText'), heroTitle: $('#heroTitle'), heroSub: $('#heroSub'),
    statTasks: $('#statTasks'), statFocus: $('#statFocus'), statMistakes: $('#statMistakes'),
    taskList: $('#taskList'), addTaskForm: $('#addTaskForm'), newTaskText: $('#newTaskText'),
    newTaskSubject: $('#newTaskSubject'), btnAddTask: $('#btnAddTask'),
    timerDisplay: $('#timerDisplay'), timerMode: $('#timerMode'), btnTimer: $('#btnTimer'), btnTimerReset: $('#btnTimerReset'), timerHint: $('#timerHint'),
    btnCheckin: $('#btnCheckin'),
    chat: $('#chat'), questionInput: $('#questionInput'), btnSend: $('#btnSend'), btnNewChat: $('#btnNewChat'),
    subjectSwitch: $('#subjectSwitch'), apiStatus: $('#apiStatus'),
    mistakesList: $('#mistakesList'), mistakeCount: $('#mistakeCount'), btnExport: $('#btnExport'),
    reminderBanner: $('#reminderBanner'), bannerSub: $('#bannerSub'), bannerGo: $('#bannerGo'), bannerClose: $('#bannerClose'),
    modal: $('#settingsModal'), apiKeyInput: $('#apiKeyInput'), modelInput: $('#modelInput'),
    remindHourInput: $('#remindHourInput'), btnNotify: $('#btnNotify'), notifyState: $('#notifyState'),
    btnSettings: $('#btnSettings'), btnSaveSettings: $('#btnSaveSettings'), btnCloseSettings: $('#btnCloseSettings'),
    btnCancelSettings: $('#btnCancelSettings'), btnClearData: $('#btnClearData'),
    btnPair: $('#btnPair'), pairModal: $('#pairModal'), qrWrap: $('#qrWrap'), pairUrls: $('#pairUrls'),
    btnCopyLink: $('#btnCopyLink'), btnClosePair: $('#btnClosePair'), btnClosePair2: $('#btnClosePair2'),
    pairGate: $('#pairGate'), pairLinkInput: $('#pairLinkInput'), btnPairLink: $('#btnPairLink'),
    composer: $('#composer'), attachRow: $('#attachRow'), attachThumb: $('#attachThumb'), attachName: $('#attachName'),
    attachMeta: $('#attachMeta'), attachRemove: $('#attachRemove'), btnPhoto: $('#btnPhoto'), fileInput: $('#fileInput'),
    dropHint: $('#dropHint'), btnNet: $('#btnNet'), webSearchDepthInput: $('#webSearchDepthInput'),
    cameraModal: $('#cameraModal'), cameraVideo: $('#cameraVideo'),
    btnCameraCancel: $('#btnCameraCancel'), btnCameraFile: $('#btnCameraFile'), btnShutter: $('#btnShutter'),
    toast: null,
  };

  /* ---------- 渲染 ---------- */
  function renderHeader() {
    const now = new Date();
    el.todayLabel.textContent = `${now.getMonth() + 1} 月 ${now.getDate()} 日 · ${WEEK[now.getDay()]}`;
    const streak = calcStreak();
    el.streakBadge.textContent = `🔥 ${streak} 天`;
    el.streakBadge.classList.toggle('hot', streak > 0);
  }

  function calcStreak() {
    const day = 86400000;
    let cursor = new Date();
    if (!state.days[dateKey(cursor)]?.checkin) cursor = new Date(cursor.getTime() - day);
    let n = 0;
    while (state.days[dateKey(cursor)]?.checkin) {
      n += 1;
      cursor = new Date(cursor.getTime() - day);
    }
    return n;
  }

  function renderHero() {
    const d = today();
    const total = d.tasks.length;
    const done = d.tasks.filter((t) => t.done).length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const C = 2 * Math.PI * 52;
    el.ringFg.style.strokeDasharray = `${C}`;
    el.ringFg.style.strokeDashoffset = `${C * (1 - pct / 100)}`;
    el.pctText.textContent = `${pct}%`;
    el.statTasks.textContent = `${done}/${total}`;
    el.statFocus.textContent = `${d.focusMin || 0} 分钟`;
    el.statMistakes.textContent = `${state.mistakes.length} 道`;
    if (d.checkin) {
      el.heroTitle.textContent = '今天已打卡 ✓';
      el.heroSub.textContent = pct === 100 ? '任务全清，去错题本扫一眼再收工。' : '打卡完成，剩下的任务明天继续也行。';
    } else if (total === 0) {
      el.heroTitle.textContent = '今天还没有任务';
      el.heroSub.textContent = '点「添加」列一条今天要完成的事。';
    } else if (pct === 0) {
      el.heroTitle.textContent = '今天还没有开始';
      el.heroSub.textContent = '先挑最没把握的一科，做 25 分钟。';
    } else if (pct === 100) {
      el.heroTitle.textContent = '任务全部完成 🎉';
      el.heroSub.textContent = '记得打卡，把连续天数接上。';
    } else {
      el.heroTitle.textContent = `已完成 ${done} 项`;
      el.heroSub.textContent = `还剩 ${total - done} 项，按顺序清掉就好。`;
    }
    const btn = el.btnCheckin;
    btn.classList.toggle('done', Boolean(d.checkin));
    btn.textContent = d.checkin ? `已打卡 · 连续 ${calcStreak()} 天` : '完成今日打卡';
  }

  function renderTasks() {
    const d = today();
    el.taskList.innerHTML = '';
    for (const task of d.tasks) {
      const li = document.createElement('li');
      li.className = 'task' + (task.done ? ' done' : '');
      li.dataset.id = task.id;

      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = task.done;
      box.addEventListener('change', () => {
        task.done = box.checked;
        save(); renderTasks(); renderHero();
      });
      const text = document.createElement('span');
      text.className = 'task-text';
      text.textContent = task.text;
      const tag = document.createElement('em');
      const meta = subjectOf(task.subject);
      tag.className = 'tag';
      tag.style.background = meta.bg;
      tag.style.color = meta.fg;
      tag.textContent = meta.name;
      label.append(box, text, tag);

      const del = document.createElement('button');
      del.className = 'task-del';
      del.textContent = '×';
      del.title = '删除这条任务';
      del.addEventListener('click', () => {
        const day = state.days[todayKey()];
        day.tasks = day.tasks.filter((t) => t.id !== task.id);
        save(); renderTasks(); renderHero();
      });
      li.append(label, del);
      el.taskList.append(li);
    }
    if (d.tasks.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'task-empty';
      empty.textContent = '还没有任务，点右上角「添加」。';
      el.taskList.append(empty);
    }
  }

  function renderChat() {
    const msgs = state.chats[currentSubject];
    el.chat.innerHTML = '';
    if (msgs.length === 0) {
      const box = document.createElement('div');
      box.className = 'empty-chat';
      const meta = subjectOf(currentSubject);
      box.innerHTML = `
        <div class="empty-icon">✎</div>
        <h3>把卡住的${esc(meta.name)}题发给我</h3>
        <p>支持拍照上传、直接粘贴题目，或者只写你卡住的那一步。</p>
        <div class="examples">
          <button data-fill="${esc(meta.example)}">${esc(meta.exampleLabel)}</button>
        </div>`;
      box.querySelectorAll('[data-fill]').forEach((b) =>
        b.addEventListener('click', () => {
          el.questionInput.value = b.dataset.fill;
          el.questionInput.focus();
        }),
      );
      el.chat.append(box);
      return;
    }
    for (const m of msgs) {
      el.chat.append(buildBubble(m));
    }
    scrollChat();
  }

  function buildBubble(m) {
    const wrap = document.createElement('div');
    wrap.className = `msg ${m.role}`;
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = m.role === 'user' ? '我' : '老师';
    const body = document.createElement('div');
    body.className = 'bubble';
    if (m.role === 'assistant') {
      body.classList.add('md');
      const contentEl = document.createElement('div');
      contentEl.className = 'md-content';
      body.append(contentEl);
      if (m.error) body.classList.add('error');
      if (Array.isArray(m.sources) && m.sources.length && !m.error) body.append(buildSources(m.sources));
      if (m.content && !m.error) {
        const actions = document.createElement('div');
        actions.className = 'msg-actions';
        const btn = document.createElement('button');
        btn.className = 'ghost-btn tiny';
        btn.textContent = '存入错题本';
        btn.addEventListener('click', () => saveMistake(m));
        actions.append(btn);
        body.append(actions);
      }
      renderInto(contentEl, m.content);
    } else {
      if (m.image) {
        const img = document.createElement('img');
        img.className = 'msg-img';
        img.src = m.image;
        img.alt = '题目照片';
        img.loading = 'lazy';
        body.append(img);
      }
      const textNode = document.createElement('span');
      textNode.textContent = m.display != null ? m.display : m.content;
      if (textNode.textContent) body.append(textNode);
    }
    wrap.append(who, body);
    return wrap;
  }

  function dedupeSources(list) {
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (!item || !item.url || seen.has(item.url)) continue;
      seen.add(item.url);
      out.push(item);
    }
    return out;
  }

  function buildSources(list) {
    const wrap = document.createElement('div');
    wrap.className = 'sources';
    const label = document.createElement('span');
    label.className = 'sources-label';
    label.textContent = '参考来源';
    wrap.append(label);
    list.slice(0, 6).forEach((item) => {
      const a = document.createElement('a');
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noreferrer';
      let host = item.url;
      try { host = new URL(item.url).hostname.replace(/^www\./, ''); } catch { /* 保留原串 */ }
      a.textContent = item.title ? item.title : host;
      a.title = item.url;
      wrap.append(a);
    });
    return wrap;
  }

  function scrollChat() {
    el.chat.scrollTop = el.chat.scrollHeight;
  }

  /* 轻量 Markdown 渲染；公式交给 KaTeX auto-render */
  function renderInto(node, text) {
    node.innerHTML = markdown(text);
    if (window.renderMathInElement) {
      try {
        window.renderMathInElement(node, {
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '$', right: '$', display: false },
          ],
          throwOnError: false,
          ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code'],
        });
      } catch { /* 公式渲染失败就保留原文 */ }
    }
  }

  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function inline(s) {
    const codes = [];
    let out = esc(s).replace(/`([^`]+)`/g, (_, c) => {
      codes.push(`<code>${c}</code>`);
      return `\u0000${codes.length - 1}\u0000`;
    });
    out = out
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
    return out.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
  }

  function markdown(src) {
    const text = String(src || '').replace(/\r\n/g, '\n');
    const blocks = [];
    let rest = text;

    // 先把代码块抽出来
    rest = rest.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      blocks.push(`<pre class="code"><code>${esc(code.replace(/\n$/, ''))}</code></pre>`);
      return `\u0001${blocks.length - 1}\u0001`;
    });
    // 独立公式块（同时兼容行内嵌在文字里的 $$...$$）
    rest = rest.replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => {
      blocks.push(`<span class="math-block">$$${m}$$</span>`);
      return `\u0001${blocks.length - 1}\u0001`;
    });

    const out = [];
    for (const chunk of rest.split(/\n{2,}/)) {
      const t = chunk.trim();
      if (!t) continue;
      const ph = t.match(/^\u0001(\d+)\u0001$/);
      if (ph) { out.push(blocks[Number(ph[1])]); continue; }

      if (/^#{1,4}\s/.test(t)) {
        const level = Math.min(4, (t.match(/^#+/) || ['#'])[0].length);
        out.push(`<h${level}>${inline(t.replace(/^#+\s*/, ''))}</h${level}>`);
        continue;
      }
      if (/^>\s/.test(t)) {
        out.push(`<blockquote>${inline(t.replace(/^>\s?/gm, '').replace(/\n/g, '<br>'))}</blockquote>`);
        continue;
      }
      const lines = t.split('\n');
      if (lines.every((l) => /^\s*[-*+]\s+/.test(l))) {
        out.push(`<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*+]\s+/, ''))}</li>`).join('')}</ul>`);
        continue;
      }
      if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
        out.push(`<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)]\s+/, ''))}</li>`).join('')}</ol>`);
        continue;
      }
      out.push(`<p>${inline(t).replace(/\n/g, '<br>')}</p>`);
    }
    return out.join('').replace(/\u0001(\d+)\u0001/g, (_, i) => blocks[Number(i)] || '');
  }

  /* ---------- 讲题 ---------- */
  function modelSupportsVision(model) {
    return VISION_MODELS.has(model);
  }

  function readAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = src;
    });
  }

  /* 压缩到适合模型阅读的尺寸；不支持 canvas 时退回原图 */
  async function downscale(file, maxDim, quality) {
    const original = await readAsDataURL(file);
    try {
      const img = await loadImage(original);
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      if (scale >= 1 && original.length < 700 * 1024) return original;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return original;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', quality);
    } catch {
      return original;
    }
  }

  async function attachFile(file) {
    if (!file || !file.type.startsWith('image/')) { toast('请选择图片文件'); return; }
    if (file.size > 25 * 1024 * 1024) { toast('图片太大（>25MB），截图或压缩后再传'); return; }
    toast('正在处理图片…');
    const dataUrl = await downscale(file, 1400, 0.86);
    if (!/^data:image\/(jpeg|png|webp|gif)/.test(dataUrl)) {
      toast('这个图片格式不支持，截图或用 JPG / PNG 再传');
      return;
    }
    const thumb = await downscale(file, 640, 0.72);
    pendingImage = { dataUrl, thumb, name: file.name || '题目照片', url: '', uploading: true };
    el.attachThumb.src = thumb;
    el.attachName.textContent = file.name || '题目照片';
    el.attachMeta.textContent = '上传中…';
    el.attachRow.classList.remove('hidden');
    el.attachRow.querySelector('.attach-chip').classList.add('uploading');
    el.questionInput.focus();

    // 先传到本机服务：手机拍的照片会立刻出现在电脑上
    const started = performance.now();
    try {
      const res = await fetch('/api/images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ data: dataUrl }),
      });
      if (!res.ok) throw new Error('上传失败');
      const info = await res.json();
      pendingImage.url = info.url;
      pendingImage.uploading = false;
      const ms = Math.round(performance.now() - started);
      el.attachMeta.textContent = `已就绪 · ${ms} ms${modelSupportsVision(state.settings.model) ? ' · 模型直接读图' : ' · 发送前 OCR'}`;
      if (navigator.vibrate) navigator.vibrate(8);
    } catch {
      pendingImage.uploading = false;
      el.attachMeta.textContent = '上传失败，发送时会重试';
    } finally {
      el.attachRow.querySelector('.attach-chip').classList.remove('uploading');
    }
  }

  function clearAttach() {
    pendingImage = null;
    el.attachRow.classList.add('hidden');
    el.attachThumb.removeAttribute('src');
  }


  let cameraStream = null;

  async function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      el.fileInput.click();
      return;
    }
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
        audio: false,
      });
      el.cameraVideo.srcObject = cameraStream;
      await el.cameraVideo.play().catch(() => {});
      el.cameraModal.classList.remove('hidden');
    } catch {
      toast('打不开摄像头，改用文件选择');
      el.fileInput.click();
    }
  }

  function closeCamera() {
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    el.cameraVideo.srcObject = null;
    el.cameraModal.classList.add('hidden');
  }

  async function shootPhoto() {
    const video = el.cameraVideo;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) { toast('摄像头还没准备好，稍等一下'); return; }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) { toast('拍照失败，请用「从文件选」'); return; }
    ctx.drawImage(video, 0, 0, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    closeCamera();
    if (!blob) { toast('拍照失败，请重试'); return; }
    await attachFile(new File([blob], `拍照-${Date.now()}.jpg`, { type: 'image/jpeg' }));
  }

  async function urlToDataURL(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('图片读取失败');
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('图片读取失败'));
      reader.readAsDataURL(blob);
    });
  }

  /* 照片从输入框飞进对话的动画 */
  function flyImage(fromRect, targetEl, src) {
    if (!fromRect || !fromRect.width || !src) return;
    const to = targetEl ? targetEl.getBoundingClientRect() : el.chat.getBoundingClientRect();
    if (!to.width) return;
    const ghost = document.createElement('img');
    ghost.src = src;
    ghost.className = 'fly-ghost';
    ghost.style.left = `${fromRect.left}px`;
    ghost.style.top = `${fromRect.top}px`;
    ghost.style.width = `${fromRect.width}px`;
    ghost.style.height = `${fromRect.height}px`;
    document.body.append(ghost);
    if (targetEl) targetEl.style.opacity = '0';
    const dx = to.left + to.width / 2 - (fromRect.left + fromRect.width / 2);
    const dy = to.top + to.height / 2 - (fromRect.top + fromRect.height / 2);
    const scale = Math.max(0.25, Math.min(1.6, to.width / fromRect.width));
    requestAnimationFrame(() => {
      ghost.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
      ghost.style.opacity = '0.9';
    });
    setTimeout(() => {
      ghost.remove();
      if (targetEl) {
        targetEl.style.transition = 'opacity .22s ease';
        targetEl.style.opacity = '1';
      }
    }, 430);
  }

  /* ---------- 手机配对 ---------- */
  let pairUrl = '';

  async function openPairing() {
    el.pairModal.classList.remove('hidden');
    el.qrWrap.innerHTML = '正在生成…';
    el.pairUrls.innerHTML = '';
    try {
      const res = await fetch('/api/pair', { headers: authHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '无法获取配对信息');
      const urls = data.urls || [];
      pairUrl = urls[0] ? urls[0].url : '';
      if (!urls.length) {
        el.qrWrap.innerHTML = '<p class="qr-fallback">没检测到局域网地址，请确认电脑连着 Wi-Fi。</p>';
        return;
      }
      renderQR(pairUrl);
      el.pairUrls.innerHTML = urls.map((u) => `<code>${esc(u.url)}</code>`).join('');
    } catch (err) {
      el.qrWrap.innerHTML = `<p class="qr-fallback">${esc(err.message)}</p>`;
    }
  }

  function renderQR(url) {
    el.qrWrap.innerHTML = '';
    if (!url) return;
    if (typeof window.qrcode !== 'function') {
      el.qrWrap.innerHTML = `<p class="qr-fallback">二维码组件没加载出来，把这条链接发到手机打开：</p><code>${esc(url)}</code>`;
      return;
    }
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      el.qrWrap.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2 });
    } catch {
      el.qrWrap.innerHTML = `<p class="qr-fallback">二维码生成失败，手动打开：</p><code>${esc(url)}</code>`;
    }
  }

  function closePairing() { el.pairModal.classList.add('hidden'); }

  function showPairGate() { el.pairGate.classList.remove('hidden'); }

  function connectWithLink() {
    const raw = el.pairLinkInput.value.trim();
    if (!raw) return;
    try {
      const url = new URL(raw);
      const token = url.searchParams.get('token');
      if (!token) throw new Error('缺少 token');
      localStorage.setItem(TOKEN_KEY, token);
      location.reload();
    } catch {
      toast('链接不对，请复制完整的配对链接');
    }
  }

  async function copyPairLink() {
    if (!pairUrl) return;
    try {
      await navigator.clipboard.writeText(pairUrl);
      toast('配对链接已复制');
    } catch {
      // 老浏览器兜底
      window.prompt('复制这条链接发到手机：', pairUrl);
    }
  }

  async function ocrImage(dataUrl) {
    const res = await fetch('/api/ocr', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ image: dataUrl }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data.needPair) showPairGate();
      throw new Error(data.error || `识别失败（${res.status}）`);
    }
    return data;
  }

  async function sendMessage(rawText, opts = {}) {
    const typed = (rawText ?? el.questionInput.value).trim();
    const imageUrl = opts.imageUrl || pendingImage?.url || '';
    let image = opts.dataUrl || pendingImage?.dataUrl || '';
    const thumb = opts.thumb || pendingImage?.thumb || '';
    if (!typed && !imageUrl && !image) { el.questionInput.focus(); return; }
    if (sending) return;
    if (imageUrl && !image) {
      try {
        image = await urlToDataURL(imageUrl);
      } catch {
        toast('图片读取失败，请重新拍一张');
        return;
      }
    }
    if (!state.settings.apiKey && !window.__envKey) {
      openSettings();
      toast('先填一下 DeepSeek API Key');
      return;
    }

    const msgs = state.chats[currentSubject];
    const wantWeb = state.settings.webSearch !== false;
    const effectiveModel = wantWeb && state.settings.model !== 'deepseek-flash' ? 'deepseek-flash' : state.settings.model;
    const vision = modelSupportsVision(effectiveModel);
    if (wantWeb && effectiveModel !== state.settings.model && !webSwitchWarned) {
      webSwitchWarned = true;
      toast('联网搜索需要 deepseek-flash，本次自动切换');
    }
    let content = typed;
    let display = typed;
    let note = '';

    // 不支持看图的模型：先用本机 OCR 把照片转成文字
    if (image && !vision) {
      sending = true;
      el.btnSend.disabled = true;
      el.btnSend.textContent = '识别中…';
      try {
        const data = await ocrImage(image);
        content = `${data.text}${typed ? `\n\n我的补充：${typed}` : ''}`;
        display = typed || '（图片中的题目）';
        note = '已用本机 OCR 转成文字，公式请核对';
      } catch (err) {
        sending = false;
        el.btnSend.disabled = false;
        el.btnSend.textContent = '讲解';
        toast(`识别失败：${err.message}`);
        return;
      }
    }

    const flyFrom = thumb ? el.attachThumb.getBoundingClientRect() : null;
    msgs.push({
      role: 'user', content: content || '请识别照片里的题目并讲解。', display,
      image: imageUrl || thumb, ts: Date.now(), subject: currentSubject,
    });
    el.questionInput.value = '';
    clearAttach();
    save();
    renderChat();
    if (flyFrom) {
      const target = [...el.chat.querySelectorAll('.msg.user .msg-img')].pop();
      flyImage(flyFrom, target, thumb);
    }
    if (navigator.vibrate) navigator.vibrate(12);

    sending = true;
    el.btnSend.disabled = true;
    el.btnSend.textContent = '讲解中…';
    if (note) toast(note);

    const holder = { role: 'assistant', content: '', ts: Date.now(), subject: currentSubject };
    const bubble = buildBubble(holder);
    el.chat.querySelector('.empty-chat')?.remove();
    el.chat.append(bubble);
    scrollChat();
    const body = bubble.querySelector('.bubble');

    const apiMessages = msgs.slice(-14).map((m) => ({ role: m.role, content: m.content }));
    if (image && vision) {
      apiMessages[apiMessages.length - 1] = {
        role: 'user',
        content: [
          { type: 'text', text: content || '请识别照片里的题目并讲解。' },
          { type: 'image_url', image_url: { url: image, detail: 'high' } },
        ],
      };
    }

    const payload = {
      model: effectiveModel,
      messages: [{ role: 'system', content: SYSTEM_PROMPTS[currentSubject] }, ...apiMessages],
    };
    if (wantWeb) {
      payload.tools = [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }];
      payload.thinking = { type: state.settings.webSearchDepth === 'deep' ? 'enabled' : 'disabled' };
    }

    const contentEl = bubble.querySelector('.md-content');
    let statusEl = null;
    let sources = [];
    if (wantWeb) {
      statusEl = document.createElement('div');
      statusEl.className = 'search-status';
      statusEl.textContent = state.settings.webSearchDepth === 'deep' ? '正在深度检索…' : '联网搜索中…';
      body.insertBefore(statusEl, contentEl);
    }
    const setStatus = (text) => { if (statusEl) statusEl.textContent = text; };
    const hideStatus = () => { if (statusEl) { statusEl.remove(); statusEl = null; } };

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders(), 'X-API-Key': state.settings.apiKey || '' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        let detail = `请求失败（${res.status}）`;
        let needPair = false;
        try {
          const data = await res.json();
          detail = data.error || detail;
          needPair = Boolean(data.needPair);
        } catch { /* ignore */ }
        if (needPair) {
          showPairGate();
          throw new Error('这台设备还没配对。在电脑上点右上角 📱 重新扫码，或把配对链接粘到弹窗里。');
        }
        throw new Error(detail);
      }
      await readStream(res, (json) => {
        if (json && json.error) throw new Error(json.error.message || '模型返回了错误');
        const choice = json && json.choices && json.choices[0];
        if (!choice) return;

        const evt = choice.server_tool_event;
        if (evt) {
          const call = evt.call || {};
          if (evt.type === 'call_started' && call.action && call.action.type === 'search') {
            const qs = (call.action.action && call.action.action.queries) || call.action.queries || [];
            setStatus(qs.length ? `正在搜索：${qs.slice(0, 2).join(' / ')}` : '正在联网搜索…');
          } else if (evt.type === 'call_completed') {
            const found = Array.isArray(call.sources) ? call.sources.length : 0;
            for (const src of call.sources || []) {
              if (src && src.url) sources.push({ url: src.url, title: src.title || src.site_name || '' });
            }
            if (call.status === 'completed') setStatus(found ? `找到 ${found} 条资料，正在整理…` : '没搜到可用资料，继续作答…');
          }
        }

        const delta = choice.delta || {};
        if (delta.content) {
          hideStatus();
          holder.content += delta.content;
          contentEl.textContent = holder.content;
          scrollChat();
        }
        if (Array.isArray(delta.annotations)) {
          for (const item of delta.annotations) {
            const cite = item && item.url_citation;
            if (cite && cite.url) sources.push({ url: cite.url, title: cite.title || '' });
          }
        }
        if (Array.isArray(delta.server_tool_calls)) {
          for (const step of delta.server_tool_calls) {
            for (const call of (step && step.calls) || []) {
              for (const src of call.sources || []) {
                if (src && src.url) sources.push({ url: src.url, title: src.title || src.site_name || '' });
              }
            }
          }
        }
      });
      hideStatus();
      if (!holder.content.trim()) throw new Error('模型没有返回内容，换个模型再试一次。');
      sources = dedupeSources(sources);
      if (sources.length) holder.sources = sources;
      msgs.push(holder);
    } catch (err) {
      hideStatus();
      holder.error = true;
      holder.content = `⚠️ ${err.message}\n\n检查：设置里是否填了 DeepSeek API Key、本机网络是否可用、当前模型是否支持图片。`;
      body.classList.add('error');
      contentEl.textContent = holder.content;
      msgs.push(holder);
    } finally {
      save();
      sending = false;
      el.btnSend.disabled = false;
      el.btnSend.textContent = '讲解';
      renderChat();
      scrollChat();
    }
  }

  async function readStream(res, onChunk) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      const events = buffer.split('\n\n');
      buffer = events.pop() || '';
      for (const evt of events) {
        for (const line of evt.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let json;
          try {
            json = JSON.parse(data);
          } catch {
            continue;
          }
          onChunk(json);
        }
      }
    }
  }

  function saveMistake(msg) {
    const subject = msg.subject || currentSubject;
    const msgs = state.chats[subject] || [];
    const idx = msgs.indexOf(msg);
    let question = '';
    let image = '';
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (msgs[i].role === 'user') {
        question = msgs[i].display || msgs[i].content;
        image = msgs[i].image || '';
        break;
      }
    }
    if (!question && !image) return;
    const dup = state.mistakes.some((m) => m.question === question && m.subject === subject);
    if (dup) { toast('这道题已经在错题本里了'); return; }
    state.mistakes.unshift({
      id: uid(), subject, question, answer: msg.content, image,
      createdAt: new Date().toISOString(),
    });
    save();
    renderMistakes();
    renderHero();
    toast('已存入错题本');
  }

  function renderMistakes() {
    el.mistakeCount.textContent = String(state.mistakes.length);
    el.mistakesList.innerHTML = '';
    if (state.mistakes.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-chat';
      empty.innerHTML = `<div class="empty-icon">✂</div><h3>错题本还是空的</h3><p>讲完一道题后点「存入错题本」，考前就靠它。</p>`;
      el.mistakesList.append(empty);
      return;
    }
    for (const m of state.mistakes) {
      const card = document.createElement('details');
      card.className = 'mistake';
      const date = new Date(m.createdAt);
      const summary = document.createElement('summary');
      const meta = subjectOf(m.subject);
      summary.innerHTML = `<span class="tag" style="background:${meta.bg};color:${meta.fg}">${meta.name}</span>
        <span class="m-q">${esc(m.question.slice(0, 60))}${m.question.length > 60 ? '…' : ''}</span>
        <span class="m-date">${date.getMonth() + 1}/${date.getDate()}</span>`;
      const inner = document.createElement('div');
      inner.className = 'm-body';

      const q = document.createElement('div');
      q.className = 'm-block';
      q.innerHTML = `<h4>题目</h4><p>${esc(m.question || '（图片题目）').replace(/\n/g, '<br>')}</p>`;
      if (m.image) {
        const pic = document.createElement('img');
        pic.className = 'm-img';
        pic.src = m.image;
        pic.alt = '题目照片';
        q.append(pic);
      }

      const a = document.createElement('div');
      a.className = 'm-block md';
      a.innerHTML = '<h4>讲解</h4>';
      const aBody = document.createElement('div');
      renderInto(aBody, m.answer);
      a.append(aBody);

      const tools = document.createElement('div');
      tools.className = 'm-tools';
      const again = document.createElement('button');
      again.className = 'ghost-btn tiny';
      again.textContent = '再讲一遍';
      again.addEventListener('click', () => {
        currentSubject = m.subject;
        syncSubjectUI();
        switchTab('tutor');
        sendMessage(`再讲一遍这道题，这次侧重我容易错的地方：\n\n${m.question}`, { imageUrl: m.image, thumb: m.image });
      });
      const del = document.createElement('button');
      del.className = 'ghost-btn tiny danger-text';
      del.textContent = '删除';
      del.addEventListener('click', () => {
        state.mistakes = state.mistakes.filter((x) => x.id !== m.id);
        save(); renderMistakes(); renderHero();
      });
      tools.append(again, del);
      inner.append(q, a, tools);
      card.append(summary, inner);
      el.mistakesList.append(card);
    }
  }

  function exportMistakes() {
    if (state.mistakes.length === 0) { toast('错题本还是空的'); return; }
    const lines = [`# 错题本（导出 ${new Date().toLocaleDateString('zh-CN')}）`, ''];
    state.mistakes.forEach((m, i) => {
      lines.push(`## ${i + 1}. [${SUBJECT_LABEL[m.subject]}] ${new Date(m.createdAt).toLocaleDateString('zh-CN')}`);
      lines.push('', '**题目**', '', m.question, '', '**讲解**', '', m.answer, '', '---', '');
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `错题本-${todayKey()}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }

  /* ---------- 计时器 ---------- */
  const timer = { total: 25 * 60, left: 25 * 60, running: false, handle: null };

  function paintTimer() {
    const m = Math.floor(timer.left / 60);
    const s = timer.left % 60;
    el.timerDisplay.textContent = `${pad(m)}:${pad(s)}`;
    el.timerDisplay.classList.toggle('running', timer.running);
    el.btnTimer.textContent = timer.running ? '暂停' : timer.left === timer.total ? '开始' : '继续';
  }

  function tick() {
    timer.left -= 1;
    if (timer.left <= 0) {
      clearInterval(timer.handle);
      timer.handle = null;
      timer.running = false;
      const mins = Math.round(timer.total / 60);
      const d = today();
      d.focusMin = (d.focusMin || 0) + mins;
      save();
      renderHero();
      timer.left = timer.total;
      paintTimer();
      el.timerHint.textContent = `完成 ${mins} 分钟专注，已记入今天。`;
      toast(`专注 ${mins} 分钟完成 ✓`);
      notify('专注完成', `已记入今天的 ${mins} 分钟。`);
      return;
    }
    paintTimer();
  }

  function toggleTimer() {
    if (timer.running) {
      clearInterval(timer.handle);
      timer.handle = null;
      timer.running = false;
    } else {
      timer.running = true;
      timer.handle = setInterval(tick, 1000);
      el.timerHint.textContent = '专注中，别切走…';
    }
    paintTimer();
  }

  function resetTimer() {
    clearInterval(timer.handle);
    timer.handle = null;
    timer.running = false;
    timer.left = timer.total;
    paintTimer();
    el.timerHint.textContent = '完成一段专注会自动记入今天的专注时长。';
  }

  /* ---------- 提醒 ---------- */
  function notify(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try { new Notification(title, { body, tag: 'study-reminder' }); } catch { /* ignore */ }
  }

  function checkReminder() {
    const now = new Date();
    const key = todayKey();
    if (state.lastReminder === key) return;
    if (now.getHours() < state.settings.remindHour) return;
    state.lastReminder = key;
    save();
    showBanner();
    notify('该学习啦', '18:00 到，先挑最弱的一科做 25 分钟，再复盘今天的错题。');
  }

  function showBanner() {
    const h = state.settings.remindHour;
    el.bannerSub.textContent = '先挑最弱的一科做 25 分钟，再复盘今天的错题；哪个知识点没懂就拍照发我。';
    el.reminderBanner.querySelector('strong').textContent = `${pad(h)}:00 学习时间到`;
    el.reminderBanner.classList.remove('hidden');
  }

  /* ---------- 设置 ---------- */
  function openSettings() {
    el.apiKeyInput.value = state.settings.apiKey || '';
    el.modelInput.value = state.settings.model;
    el.webSearchDepthInput.value = state.settings.webSearchDepth === 'deep' ? 'deep' : 'fast';
    el.remindHourInput.value = String(state.settings.remindHour);
    paintNotifyState();
    el.modal.classList.remove('hidden');
  }
  function closeSettings() { el.modal.classList.add('hidden'); }

  function paintNotifyState() {
    if (!('Notification' in window)) { el.notifyState.textContent = '当前浏览器不支持'; return; }
    const map = { granted: '已开启', denied: '已被浏览器拒绝，需在地址栏设置里放行', default: '未开启' };
    el.notifyState.textContent = map[Notification.permission] || '未开启';
  }

  async function askNotify() {
    if (!('Notification' in window)) { toast('这个浏览器不支持桌面通知'); return; }
    const p = await Notification.requestPermission();
    paintNotifyState();
    if (p === 'granted') { toast('桌面通知已开启'); notify('通知已开启', '每天到点我会在这儿提醒你。'); }
  }

  function fillSubjectSelect() {
    el.newTaskSubject.innerHTML = SUBJECTS.map((m) => `<option value="${m.id}">${m.name}</option>`).join('');
    el.newTaskSubject.value = currentSubject;
  }

  function fillHourSelect() {
    for (let h = 0; h < 24; h += 1) {
      const opt = document.createElement('option');
      opt.value = String(h);
      opt.textContent = `${pad(h)}:00${h < 6 ? '（凌晨）' : h < 12 ? '（上午）' : h < 18 ? '（下午）' : '（晚上）'}`;
      el.remindHourInput.append(opt);
    }
  }

  /* ---------- 通用 ---------- */
  function toast(msg) {
    let node = document.querySelector('.toast');
    if (!node) {
      node = document.createElement('div');
      node.className = 'toast';
      document.body.append(node);
    }
    node.textContent = msg;
    node.classList.add('show');
    clearTimeout(node._t);
    node._t = setTimeout(() => node.classList.remove('show'), 2200);
  }

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${name}`));
  }

  function renderSubjectSwitch() {
    el.subjectSwitch.innerHTML = '';
    for (const meta of SUBJECTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'subj-btn' + (meta.id === currentSubject ? ' active' : '');
      btn.dataset.subject = meta.id;
      btn.textContent = meta.name;
      btn.style.setProperty('--subj-fg', meta.fg);
      btn.style.setProperty('--subj-bg', meta.bg);
      el.subjectSwitch.append(btn);
    }
    const active = el.subjectSwitch.querySelector('.subj-btn.active');
    if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  function syncSubjectUI() {
    const meta = subjectOf(currentSubject);
    renderSubjectSwitch();
    el.questionInput.placeholder = `把不会的${meta.name}题贴进来：${meta.hint}`;
    renderChat();
  }

  /* ---------- 事件 ---------- */
  function bind() {
    el.btnAddTask.addEventListener('click', () => {
      el.newTaskSubject.value = currentSubject;
      el.addTaskForm.classList.toggle('hidden');
      if (!el.addTaskForm.classList.contains('hidden')) el.newTaskText.focus();
    });
    el.addTaskForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = el.newTaskText.value.trim();
      if (!text) return;
      today().tasks.push({ id: uid(), subject: el.newTaskSubject.value || currentSubject, text, done: false });
      el.newTaskText.value = '';
      el.addTaskForm.classList.add('hidden');
      save(); renderTasks(); renderHero();
    });

    el.btnTimer.addEventListener('click', toggleTimer);
    el.btnTimerReset.addEventListener('click', resetTimer);

    el.btnCheckin.addEventListener('click', () => {
      const d = today();
      if (d.checkin) return;
      d.checkin = true;
      save(); renderHero(); renderHeader();
      toast(`打卡成功，连续 ${calcStreak()} 天`);
    });

    el.btnSend.addEventListener('click', () => sendMessage());
    el.btnPhoto.addEventListener('click', () => {
      // 手机上用系统相机界面：最快，且 iPad/iPhone/Android 都支持
      if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
        el.fileInput.click();
        return;
      }
      openCamera();
    });
    el.btnCameraCancel.addEventListener('click', closeCamera);
    el.btnCameraFile.addEventListener('click', () => { closeCamera(); el.fileInput.click(); });
    el.btnShutter.addEventListener('click', shootPhoto);
    el.cameraModal.addEventListener('click', (e) => { if (e.target === el.cameraModal) closeCamera(); });
    el.fileInput.addEventListener('change', async () => {
      const file = el.fileInput.files && el.fileInput.files[0];
      el.fileInput.value = '';
      if (file) await attachFile(file);
    });
    el.attachRemove.addEventListener('click', clearAttach);

    el.composer.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.composer.classList.add('dragging');
      el.dropHint.classList.remove('hidden');
    });
    el.composer.addEventListener('dragleave', (e) => {
      if (!el.composer.contains(e.relatedTarget)) {
        el.composer.classList.remove('dragging');
        el.dropHint.classList.add('hidden');
      }
    });
    el.composer.addEventListener('drop', async (e) => {
      e.preventDefault();
      el.composer.classList.remove('dragging');
      el.dropHint.classList.add('hidden');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) await attachFile(file);
    });
    document.addEventListener('paste', async (e) => {
      const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
      const item = items.find((i) => i.type && i.type.startsWith('image/'));
      if (!item) return;
      e.preventDefault();
      const file = item.getAsFile();
      if (file) await attachFile(file);
    });
    el.questionInput.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); sendMessage(); }
    });
    el.questionInput.addEventListener('input', () => {
      el.questionInput.style.height = 'auto';
      el.questionInput.style.height = `${Math.min(el.questionInput.scrollHeight, 180)}px`;
    });

    el.subjectSwitch.addEventListener('click', (e) => {
      const btn = e.target.closest('.subj-btn');
      if (!btn) return;
      currentSubject = btn.dataset.subject;
      try { localStorage.setItem('study-workbench-subject', currentSubject); } catch { /* ignore */ }
      syncSubjectUI();
    });

    el.btnNewChat.addEventListener('click', () => {
      if (state.chats[currentSubject].length === 0) return;
      if (!confirm(`清空「${SUBJECT_LABEL[currentSubject]}」的当前对话？错题本不受影响。`)) return;
      state.chats[currentSubject] = [];
      save(); renderChat();
    });

    document.querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const prompt = chip.dataset.prompt;
        const msgs = state.chats[currentSubject];
        if (!el.questionInput.value.trim() && msgs.length > 0) {
          sendMessage(prompt);
        } else {
          el.questionInput.value = el.questionInput.value.trim()
            ? `${el.questionInput.value.trim()}\n\n${prompt}`
            : prompt;
          el.questionInput.focus();
        }
      });
    });

    document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));
    el.btnExport.addEventListener('click', exportMistakes);

    el.btnNet.addEventListener('click', () => {
      state.settings.webSearch = state.settings.webSearch === false;
      save();
      paintNetChip();
      toast(state.settings.webSearch ? '已开启联网搜索' : '已关闭联网，改为纯模型回答');
    });

    el.btnPair.addEventListener('click', openPairing);
    el.btnClosePair.addEventListener('click', closePairing);
    el.btnClosePair2.addEventListener('click', closePairing);
    el.btnCopyLink.addEventListener('click', copyPairLink);
    el.btnPairLink.addEventListener('click', connectWithLink);
    el.pairModal.addEventListener('click', (e) => { if (e.target === el.pairModal) closePairing(); });
    el.btnSettings.addEventListener('click', openSettings);
    el.btnCloseSettings.addEventListener('click', closeSettings);
    el.btnCancelSettings.addEventListener('click', closeSettings);
    el.modal.addEventListener('click', (e) => { if (e.target === el.modal) closeSettings(); });
    el.btnSaveSettings.addEventListener('click', () => {
      state.settings.apiKey = el.apiKeyInput.value.trim();
      state.settings.model = el.modelInput.value;
      state.settings.remindHour = Number(el.remindHourInput.value);
      state.settings.webSearchDepth = el.webSearchDepthInput.value === 'deep' ? 'deep' : 'fast';
      save(); closeSettings(); paintApiStatus();
      if (pendingImage) {
        el.attachMeta.textContent = modelSupportsVision(state.settings.model)
          ? '发送后由模型直接读图讲解'
          : '当前模型不支持看图，发送前会用本机 OCR 转文字';
      }
      toast('设置已保存');
    });
    el.btnNotify.addEventListener('click', askNotify);
    el.btnClearData.addEventListener('click', () => {
      if (!confirm('清空任务、打卡、错题本和对话记录？此操作不可恢复。')) return;
      localStorage.removeItem(STORE_KEY);
      state = blank();
      closeSettings();
      renderAll();
      toast('本地数据已清空');
    });

    el.bannerClose.addEventListener('click', () => el.reminderBanner.classList.add('hidden'));
    el.bannerGo.addEventListener('click', () => {
      el.reminderBanner.classList.add('hidden');
      switchTab('tutor');
      el.questionInput.focus();
    });

    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSettings(); closeCamera(); closePairing(); } });
  }

  function paintNetChip() {
    const on = state.settings.webSearch !== false;
    el.btnNet.classList.toggle('active', on);
    el.btnNet.setAttribute('aria-pressed', String(on));
    el.btnNet.title = on
      ? `联网搜索已开启（${state.settings.webSearchDepth === 'deep' ? '深度检索' : '快速检索'}），点一下关闭`
      : '联网搜索已关闭，点一下开启';
  }

  function paintApiStatus() {
    const hasKey = Boolean(state.settings.apiKey) || window.__envKey;
    el.apiStatus.classList.toggle('on', hasKey);
    el.apiStatus.title = hasKey ? 'API 已配置' : '还没配置 API Key，点右上角设置';
  }

  async function probeServer() {
    try {
      const res = await fetch('/api/status');
      const data = await res.json();
      window.__envKey = Boolean(data.hasEnvKey);
    } catch { window.__envKey = false; }
    paintApiStatus();
  }

  function renderAll() {
    today();
    renderHeader();
    renderHero();
    renderTasks();
    renderMistakes();
    renderChat();
  }

  /* ---------- 启动 ---------- */
  fillSubjectSelect();
  fillHourSelect();
  renderAll();
  bind();
  paintTimer();
  paintNetChip();
  syncSubjectUI();
  switchTab('tutor');
  probeServer();
  checkReminder();
  setInterval(checkReminder, 30000);
  setInterval(renderHeader, 60000);
  initSync();
  setInterval(pullState, 2500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pullState(); });
})();
