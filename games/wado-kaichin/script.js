// =========================================
// 1. 爽快感重視のWeb Audio API SE
// =========================================
let audioCtx = null;
let isMuted = false;

function ensureAudio() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
}

function playTone(freq, dur, type = 'triangle', delay = 0, gainVal = 0.16, endFreq = null) {
    if (isMuted) return;
    ensureAudio();
    const t = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(gainVal, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.03);
}

function playSnapSound() {
    // 確定ボタンのキレのあるスナップ音
    playTone(520, 0.07, 'sine', 0, 0.12, 980);
}

function playMissSound() {
    playTone(240, 0.14, 'sawtooth', 0, 0.07, 150);
}

function playCorrectSound() {
    // 爽快な和音アルペジオ＋きらめき
    const chord = [523.25, 659.25, 783.99, 1046.5, 1567.98];
    chord.forEach((f, i) => playTone(f, 0.28, 'triangle', i * 0.045, 0.16));
    playTone(2093.0, 0.35, 'sine', 0.18, 0.09);
}

function playAllClearSound() {
    const fanfare = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98, 2093.0];
    fanfare.forEach((f, i) => playTone(f, 0.5, 'triangle', i * 0.065, 0.17));
}

function playStartSound() {
    playTone(440, 0.1, 'triangle', 0, 0.12, 660);
    playTone(880, 0.2, 'sine', 0.07, 0.12);
}

// =========================================
// 2. 熟語データ読み込み & 和同開珎生成
// =========================================
let twoCharJukugo = [];
let byFirst = new Map();
let bySecond = new Map();

async function loadJukugoCSV() {
    const statusEl = document.getElementById('loading-status');
    const startBtn = document.getElementById('start-btn');
    try {
        const res = await fetch('../../data/jukugo.csv');
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const text = await res.text();
        parseJukugo(text);
        statusEl.textContent = `2字熟語 ${twoCharJukugo.length.toLocaleString()} 語を読み込み完了`;
        startBtn.disabled = false;
    } catch (err) {
        statusEl.textContent = 'data/jukugo.csv の読み込みに失敗: ' + err.message;
    }
}

function parseJukugo(csvText) {
    const lines = csvText.replace(/\r/g, '').split('\n');
    const seen = new Set();
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const commaIdx = line.indexOf(',');
        const word = (commaIdx === -1 ? line : line.slice(0, commaIdx)).replace(/^"|"$/g, '').trim();
        const chars = Array.from(word);
        if (chars.length !== 2 || seen.has(word)) continue;
        seen.add(word);

        const item = { word, first: chars[0], second: chars[1] };
        twoCharJukugo.push(item);

        if (!byFirst.has(item.first)) byFirst.set(item.first, []);
        byFirst.get(item.first).push(item);

        if (!bySecond.has(item.second)) bySecond.set(item.second, []);
        bySecond.get(item.second).push(item);
    }
}

function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function pickPatternType() {
    const r = Math.random();
    if (r < 0.5) return 1;
    if (r < 0.8) return 2;
    return 3;
}

function generateOnePuzzle(excludeAnswers = new Set()) {
    for (let attempt = 0; attempt < 5000; attempt++) {
        const type = pickPatternType();
        const seed = twoCharJukugo[Math.floor(Math.random() * twoCharJukugo.length)];

        let center;
        if (type === 2) center = seed.second;
        else if (type === 3) center = seed.first;
        else center = Math.random() < 0.5 ? seed.first : seed.second;
        if (excludeAnswers.has(center)) continue;

        const endsWith = (bySecond.get(center) || []).filter(j => j.first !== center);
        const startsWith = (byFirst.get(center) || []).filter(j => j.second !== center);

        if (type === 1) {
            const seedIsEnd = seed.second === center;
            let pickedEnd, pickedStart;
            if (seedIsEnd) {
                const otherEnd = shuffle(endsWith.filter(j => j.word !== seed.word && j.first !== seed.first));
                if (otherEnd.length < 1) continue;
                pickedEnd = [seed, otherEnd[0]];
                const used = new Set([center, pickedEnd[0].first, pickedEnd[1].first]);
                const candStart = shuffle(startsWith.filter(j => !used.has(j.second)));
                if (candStart.length < 2) continue;
                const s1 = candStart[0];
                const s2 = candStart.find(j => j.second !== s1.second);
                if (!s2) continue;
                pickedStart = [s1, s2];
            } else {
                const otherStart = shuffle(startsWith.filter(j => j.word !== seed.word && j.second !== seed.second));
                if (otherStart.length < 1) continue;
                pickedStart = [seed, otherStart[0]];
                const used = new Set([center, pickedStart[0].second, pickedStart[1].second]);
                const candEnd = shuffle(endsWith.filter(j => !used.has(j.first)));
                if (candEnd.length < 2) continue;
                const e1 = candEnd[0];
                const e2 = candEnd.find(j => j.first !== e1.first);
                if (!e2) continue;
                pickedEnd = [e1, e2];
            }
            return {
                type, answer: center,
                top: pickedEnd[0].first, left: pickedEnd[1].first,
                right: pickedStart[0].second, bottom: pickedStart[1].second,
                arrows: { top: '↓', left: '→', right: '→', bottom: '↓' },
                solved: false, solvedImg: null
            };
        } else if (type === 2) {
            const others = shuffle(endsWith.filter(j => j.word !== seed.word && j.first !== seed.first));
            const unique = [seed];
            const used = new Set([center, seed.first]);
            for (const o of others) {
                if (!used.has(o.first)) { unique.push(o); used.add(o.first); if (unique.length === 4) break; }
            }
            if (unique.length < 4) continue;
            const s = shuffle(unique);
            return {
                type, answer: center,
                top: s[0].first, left: s[1].first, right: s[2].first, bottom: s[3].first,
                arrows: { top: '↓', left: '→', right: '←', bottom: '↑' },
                solved: false, solvedImg: null
            };
        } else {
            const others = shuffle(startsWith.filter(j => j.word !== seed.word && j.second !== seed.second));
            const unique = [seed];
            const used = new Set([center, seed.second]);
            for (const o of others) {
                if (!used.has(o.second)) { unique.push(o); used.add(o.second); if (unique.length === 4) break; }
            }
            if (unique.length < 4) continue;
            const s = shuffle(unique);
            return {
                type, answer: center,
                top: s[0].second, left: s[1].second, right: s[2].second, bottom: s[3].second,
                arrows: { top: '↑', left: '←', right: '→', bottom: '↓' },
                solved: false, solvedImg: null
            };
        }
    }
    throw new Error('和同開珎の生成に失敗しました');
}

// =========================================
// 3. ゲーム進行・タイマー・クリア画面
// =========================================
let puzzles = [];
let anyClearMode = false;
let timerStart = 0;
let timerId = null;
let isBusy = false;

function formatTime(ms) {
    const totalSec = ms / 1000;
    const min = Math.floor(totalSec / 60);
    const sec = Math.floor(totalSec % 60);
    const tenth = Math.floor((ms % 1000) / 100);
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${tenth}`;
}

function startTimer() {
    timerStart = performance.now();
    if (timerId) clearInterval(timerId);
    timerId = setInterval(() => {
        document.getElementById('timer').textContent = formatTime(performance.now() - timerStart);
    }, 60);
}

function stopTimer() {
    if (timerId) { clearInterval(timerId); timerId = null; }
    return performance.now() - timerStart;
}

function buildGridHTML(p, centerContent) {
    return `
        <div class="wado-grid">
            <div></div><div></div><div class="kanji-cell">${p.top}</div><div></div><div></div>
            <div></div><div></div><div class="arrow-cell">${p.arrows.top}</div><div></div><div></div>
            <div class="kanji-cell">${p.left}</div>
            <div class="arrow-cell">${p.arrows.left}</div>
            <div class="center-cell">${centerContent}</div>
            <div class="arrow-cell">${p.arrows.right}</div>
            <div class="kanji-cell">${p.right}</div>
            <div></div><div></div><div class="arrow-cell">${p.arrows.bottom}</div><div></div><div></div>
            <div></div><div></div><div class="kanji-cell">${p.bottom}</div><div></div><div></div>
        </div>
    `;
}

function renderPuzzles() {
    const area = document.getElementById('puzzles-area');
    area.innerHTML = '';
    puzzles.forEach((p, idx) => {
        const card = document.createElement('div');
        card.className = 'puzzle-card' + (p.solved ? ' solved' : '');
        card.id = `puzzle-card-${idx}`;
        const center = p.solvedImg ? `<img src="${p.solvedImg}" alt="${p.answer}">` : '';
        card.innerHTML = buildGridHTML(p, center).replace(
            `class="center-cell"`,
            `class="center-cell" id="center-cell-${idx}"`
        );
        area.appendChild(card);
    });
    updateProgress();
}

function updateProgress() {
    const solvedCount = puzzles.filter(p => p.solved).length;
    document.getElementById('progress').textContent = anyClearMode
        ? (solvedCount > 0 ? '達成' : `0 / ${puzzles.length}`)
        : `${solvedCount} / ${puzzles.length}`;
}

function startGame() {
    const countInput = document.getElementById('question-count');
    const n = Math.max(1, Math.min(6, parseInt(countInput.value, 10) || 3));
    countInput.value = n;
    anyClearMode = document.getElementById('any-clear-toggle').checked;

    ensureAudio();
    playStartSound();

    puzzles = [];
    const used = new Set();
    for (let i = 0; i < n; i++) {
        const p = generateOnePuzzle(used);
        used.add(p.answer);
        puzzles.push(p);
    }

    renderPuzzles();
    clearCanvas();
    isBusy = false;
    document.getElementById('start-screen').classList.add('hidden');
    document.getElementById('clear-screen').classList.add('hidden');
    startTimer();
}

function showClearScreen(elapsedMs) {
    document.getElementById('clear-badge').textContent = anyClearMode ? '1問正解 CLEAR!' : '全問正解 CLEAR!';
    document.getElementById('clear-time').textContent = formatTime(elapsedMs);

    // 出題された全ての問題に答えを当てはめて表示
    const grid = document.getElementById('clear-puzzles');
    grid.innerHTML = puzzles.map((p) => {
        const center = p.solvedImg
            ? `<img src="${p.solvedImg}" alt="${p.answer}">`
            : `<span>${p.answer}</span>`;
        return `<div class="puzzle-card solved">${buildGridHTML(p, center)}</div>`;
    }).join('');

    document.getElementById('clear-screen').classList.remove('hidden');
}

// =========================================
// 4. 演出（完了をPromiseで待機）
// =========================================
function spawnParticles(cx, cy) {
    const fxLayer = document.getElementById('fx-layer');
    const colors = ['#ffe28a', '#7ee29a', '#ffffff', '#74e8ff'];
    for (let i = 0; i < 24; i++) {
        const dot = document.createElement('div');
        dot.className = 'particle';
        const angle = (Math.PI * 2 * i) / 24 + (Math.random() - 0.5) * 0.25;
        const dist = 42 + Math.random() * 72;
        dot.style.left = `${cx - 4.5}px`;
        dot.style.top = `${cy - 4.5}px`;
        dot.style.background = colors[i % colors.length];
        dot.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
        dot.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
        fxLayer.appendChild(dot);
        setTimeout(() => dot.remove(), 750);
    }
}

function animateHandwritingToCell(puzzleIdx, dataUrl) {
    return new Promise((resolve) => {
        const canvas = document.getElementById('hw-canvas');
        const targetCell = document.getElementById(`center-cell-${puzzleIdx}`);
        const card = document.getElementById(`puzzle-card-${puzzleIdx}`);
        if (!targetCell || !card) return resolve();

        const fromRect = canvas.getBoundingClientRect();
        const toRect = targetCell.getBoundingClientRect();

        const flying = document.createElement('img');
        flying.src = dataUrl;
        flying.className = 'flying-kanji';
        flying.style.left = `${fromRect.left}px`;
        flying.style.top = `${fromRect.top}px`;
        flying.style.width = `${fromRect.width}px`;
        flying.style.height = `${fromRect.height}px`;
        document.getElementById('fx-layer').appendChild(flying);

        requestAnimationFrame(() => {
            flying.style.left = `${toRect.left}px`;
            flying.style.top = `${toRect.top}px`;
            flying.style.width = `${toRect.width}px`;
            flying.style.height = `${toRect.height}px`;
        });

        setTimeout(() => {
            flying.remove();
            targetCell.innerHTML = `<img src="${dataUrl}" alt="${puzzles[puzzleIdx].answer}">`;
            card.classList.add('solved');
            spawnParticles(toRect.left + toRect.width / 2, toRect.top + toRect.height / 2);
            setTimeout(resolve, 520);
        }, 560);
    });
}

// =========================================
// 5. 手書きキャンバス & 確定ボタン認識
// =========================================
const canvas = document.getElementById('hw-canvas');
const ctx = canvas.getContext('2d');
let strokes = [];
let currentStroke = null;
let isDrawing = false;

function setupCanvas() {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#1a1410';
    ctx.lineWidth = 14;
}

function redraw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of strokes) {
        if (s.x.length < 1) continue;
        ctx.beginPath();
        ctx.moveTo(s.x[0], s.y[0]);
        for (let i = 1; i < s.x.length; i++) ctx.lineTo(s.x[i], s.y[i]);
        ctx.stroke();
    }
}

function clearCanvas() {
    strokes = [];
    currentStroke = null;
    redraw();
    document.getElementById('candidates').innerHTML = '';
    document.getElementById('status-msg').textContent = '';
}

function getPos(e) {
    const rect = canvas.getBoundingClientRect();
    return {
        x: (e.clientX - rect.left) * (canvas.width / rect.width),
        y: (e.clientY - rect.top) * (canvas.height / rect.height)
    };
}

canvas.addEventListener('pointerdown', (e) => {
    if (isBusy) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const { x, y } = getPos(e);
    isDrawing = true;
    currentStroke = { x: [x], y: [y], t: [Date.now()] };
    strokes.push(currentStroke);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.1, y + 0.1);
    ctx.stroke();
});

canvas.addEventListener('pointermove', (e) => {
    if (!isDrawing || !currentStroke) return;
    e.preventDefault();
    const { x, y } = getPos(e);
    currentStroke.x.push(x);
    currentStroke.y.push(y);
    currentStroke.t.push(Date.now());
    redraw();
});

canvas.addEventListener('pointerup', () => {
    if (!isDrawing) return;
    isDrawing = false;
    currentStroke = null;
});

async function fetchLang(lang, ink) {
    const url = 'https://www.google.com.tw/inputtools/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8';
    const body = {
        options: { enable_pre_space: true },
        requests: [{
            writing_guide: { writing_area_width: canvas.width, writing_area_height: canvas.height },
            ink,
            language: lang,
            max_num_results: 20
        }]
    };
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    const data = await res.json();
    if (data[0] !== 'SUCCESS' || !data[1]?.[0]?.[1]) return [];
    return data[1][0][1].filter(s => Array.from(s).length === 1);
}

function mergeCandidates(results) {
    const weights = { ja: 10, 'zh-Hant': 8, 'zh-Hans': 2 };
    const map = new Map();

    for (const [lang, list] of Object.entries(results)) {
        list.forEach((ch, idx) => {
            const rank = idx + 1;
            if (!map.has(ch)) map.set(ch, { ch, score: 0, ranks: {} });
            const entry = map.get(ch);
            if (!(lang in entry.ranks)) {
                entry.ranks[lang] = rank;
                entry.score += weights[lang] / rank;
            }
        });
    }

    for (const entry of map.values()) {
        const rJa = entry.ranks['ja'];
        const rHant = entry.ranks['zh-Hant'];
        const rHans = entry.ranks['zh-Hans'];
        const jaOnlyTop3 = rJa && rJa <= 3 && !rHant && !rHans;
        const zhOnlyTop3 = rHant && rHant <= 3 && rHans && rHans <= 3 && !rJa;
        if (jaOnlyTop3 || zhOnlyTop3) entry.score *= 2;
    }

    return Array.from(map.values()).sort((a, b) => b.score - a.score);
}

async function confirmHandwriting() {
    if (isBusy || strokes.length === 0) return;
    isBusy = true;
    const confirmBtn = document.getElementById('confirm-btn');
    const statusEl = document.getElementById('status-msg');
    confirmBtn.disabled = true;
    statusEl.textContent = '判定中...';
    playSnapSound();

    const ink = strokes.map(s => [s.x, s.y, s.t]);
    const langs = ['ja', 'zh-Hant', 'zh-Hans'];
    const settled = await Promise.allSettled(langs.map(l => fetchLang(l, ink)));

    const results = {};
    langs.forEach((l, i) => {
        results[l] = settled[i].status === 'fulfilled' ? settled[i].value : [];
    });

    const top4 = mergeCandidates(results).slice(0, 4).map(m => m.ch);
    const hitIdx = puzzles.findIndex(p => !p.solved && top4.includes(p.answer));
    const hitChar = hitIdx !== -1 ? puzzles[hitIdx].answer : null;

    document.getElementById('candidates').innerHTML = top4
        .map(ch => `<div class="cand-chip${ch === hitChar ? ' hit' : ''}">${ch}</div>`)
        .join('');

    if (hitIdx !== -1) {
        statusEl.textContent = '';
        const dataUrl = canvas.toDataURL('image/png');
        puzzles[hitIdx].solved = true;
        puzzles[hitIdx].solvedImg = dataUrl;
        updateProgress();
        playCorrectSound();

        await animateHandwritingToCell(hitIdx, dataUrl);

        const isCleared = anyClearMode ? true : puzzles.every(p => p.solved);
        if (isCleared) {
            const elapsed = stopTimer();
            playAllClearSound();
            await new Promise(r => setTimeout(r, 320));
            showClearScreen(elapsed);
            confirmBtn.disabled = false;
            isBusy = false;
            return;
        }
        clearCanvas();
    } else {
        playMissSound();
        statusEl.textContent = '不一致（再挑戦）';
    }

    confirmBtn.disabled = false;
    isBusy = false;
}

document.getElementById('confirm-btn').addEventListener('click', confirmHandwriting);
document.getElementById('start-btn').addEventListener('click', startGame);
document.getElementById('retry-btn').addEventListener('click', () => {
    document.getElementById('clear-screen').classList.add('hidden');
    document.getElementById('start-screen').classList.remove('hidden');
});
document.getElementById('clear-btn').addEventListener('click', clearCanvas);
document.getElementById('undo-btn').addEventListener('click', () => {
    if (isBusy || strokes.length === 0) return;
    strokes.pop();
    redraw();
});
document.getElementById('mute-btn').addEventListener('click', (e) => {
    isMuted = !isMuted;
    e.currentTarget.textContent = isMuted ? '🔇' : '🔊';
});

setupCanvas();
loadJukugoCSV();
