import { db, ref, set, get, onValue, remove } from '../../js/firebase-config.js';
import { onDisconnect } from 'https://www.gstatic.com/firebasejs/10.7.0/firebase-database.js';
import {
    loadSugorokuData, pickQuestion, normalizeJisLabel, buildMovePath,
    buildHintString, recognizeTop4Kanji, toHiragana, JIS_COLORS
} from './engine.js';
import {
    initSharedModals, renderSharedHappening, renderSharedStop,
    runStopCheck, runHappeningFlow
} from './happening.js';

const GAME_NAME = 'kanji-sugoroku';
const COLORS = ['#c53030', '#2b6cb0', '#2f855a', '#6b46c1', '#dd6b20', '#b83280', '#2c7a7b', '#744210'];
const DICE_ROT = {
    1: 'rotateX(0deg) rotateY(0deg)', 2: 'rotateY(-90deg)', 3: 'rotateY(180deg)',
    4: 'rotateY(90deg)', 5: 'rotateX(-90deg)', 6: 'rotateX(90deg)'
};

let dataset = null, roomId = null, unsub = null, roomState = null, players = {}, tiles = [];
let isMuted = false, bgmEnabled = true, bgmTimer = null;
let diceAngleX = 0, diceAngleY = 0, announceTimer = null;
let myHintReveals = {}, enterLockUntil = 0, busyGuard = false;

function myId() {
    let id = sessionStorage.getItem('myPlayerId');
    if (!id) { id = Math.random().toString(36).substring(7); sessionStorage.setItem('myPlayerId', id); }
    return id;
}
function colorOf(id) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return COLORS[h % COLORS.length];
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

let audioCtx = null;
function ensureAudio() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
}
function playTone(freq, dur, type = 'triangle', gainVal = 0.12, delay = 0) {
    if (isMuted) return;
    ensureAudio();
    const t = audioCtx.currentTime + delay;
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(gainVal, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(t); o.stop(t + dur + 0.03);
}
const sounds = {
    kotsu: () => playTone(780, 0.045, 'triangle', 0.11, 0),
    arrive: () => playTone(587.33, 0.18, 'sine', 0.13, 0),
    correct: () => [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => playTone(f, 0.25, 'triangle', 0.15, i * 0.05)),
    wrong: () => [280, 210].forEach((f, i) => playTone(f, 0.18, 'sawtooth', 0.09, i * 0.09)),
    coin: () => [987.77, 1318.5].forEach((f, i) => playTone(f, 0.14, 'sine', 0.13, i * 0.06)),
    goal: () => [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98].forEach((f, i) => playTone(f, 0.4, 'triangle', 0.16, i * 0.07))
};

function startBgm() {
    if (bgmTimer) return;
    const notes = [261.63, 329.63, 392.0, 329.63, 293.66, 392.0, 440.0, 392.0];
    let idx = 0;
    bgmTimer = setInterval(() => {
        if (isMuted || !bgmEnabled) return;
        playTone(notes[idx % notes.length], 0.55, 'sine', 0.03, 0);
        idx++;
    }, 650);
}

function showCenterAnnounce(text, kind = 'neutral', ms = 2200) {
    const el = document.getElementById('center-announce');
    el.textContent = text;
    el.className = `center-announce ${kind}`;
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

// 手書き
const hwCanvas = document.getElementById('hw-canvas');
const hwCtx = hwCanvas.getContext('2d');
let strokes = [], curStroke = null, drawing = false;
hwCtx.lineWidth = 8; hwCtx.lineCap = 'round'; hwCtx.strokeStyle = '#2b1d10';
hwCanvas.addEventListener('pointerdown', e => {
    hwCanvas.setPointerCapture(e.pointerId);
    const r = hwCanvas.getBoundingClientRect();
    drawing = true; curStroke = { x: [e.clientX - r.left], y: [e.clientY - r.top], t: [Date.now()] }; strokes.push(curStroke);
});
hwCanvas.addEventListener('pointermove', e => {
    if (!drawing || !curStroke) return;
    const r = hwCanvas.getBoundingClientRect();
    curStroke.x.push(e.clientX - r.left); curStroke.y.push(e.clientY - r.top); curStroke.t.push(Date.now());
    hwCtx.clearRect(0, 0, hwCanvas.width, hwCanvas.height);
    strokes.forEach(s => { hwCtx.beginPath(); s.x.forEach((px, i) => i ? hwCtx.lineTo(px, s.y[i]) : hwCtx.moveTo(px, s.y[i])); hwCtx.stroke(); });
});
hwCanvas.addEventListener('pointerup', () => { drawing = false; curStroke = null; });
document.getElementById('hw-clear-btn').addEventListener('click', () => { strokes = []; hwCtx.clearRect(0, 0, hwCanvas.width, hwCanvas.height); });

function buildBoardTiles(size, theme, hapRate) {
    const totalTiles = size + 1; // ロビー指定値 + 1
    const used = new Set();
    const arr = [];
    for (let i = 0; i < totalTiles; i++) {
        const q = pickQuestion(theme, dataset, used);
        used.add(q.prompt);
        const isHappening = i > 0 && i < totalTiles - 1 && (Math.random() * 100 < hapRate);
        arr.push({
            index: i, isHappening, revealed: i === 0, solvedBy: [],
            jisLabel: normalizeJisLabel(q.jisLabel, '外'),
            question: q, history: [q.prompt]
        });
    }
    return arr;
}

function getHintForTile(tileIdx) {
    const t = tiles[tileIdx];
    if (!t || !roomState?.hintEnabled) return '';
    const misses = roomState.missCounts?.[tileIdx] || 0;
    const ans = t.question?.answers?.[0] || '';
    const autoRevealed = Math.floor(misses / 3);
    const manual = myHintReveals[`${tileIdx}_0`] || [];
    const indices = new Set(manual);
    for (let k = 0; k < Math.min(autoRevealed, ans.length); k++) indices.add(k);
    return (misses >= 3 || manual.length) ? buildHintString(ans, Array.from(indices)) : '';
}

function renderPlayers() {
    document.getElementById('players-bar').innerHTML = Object.entries(players).map(([pid, p]) =>
        `<div class="player-chip ${roomState?.turnPlayerId === pid ? 'active-turn' : ''}" style="--c:${p.color || colorOf(pid)}">
            <span class="dot"></span>${p.name} (${p.pos ?? 0}マス / コイン${p.coins ?? 0} / 札:${p.hintCards ?? 0}・替:${p.swapCards ?? 0}${p.stopMarker ? ` / 止${p.stopMarker}` : ''})
        </div>`
    ).join('');
}

function openTileDetail(q) {
    document.getElementById('detail-title').textContent = `${q.prompt || ''}（JIS: ${normalizeJisLabel(q.jisLabel, '外')}）`;
    document.getElementById('detail-readings').textContent = `音読み: ${q.on || '-'} / 訓読み: ${q.kun || (q.answers || []).join('、')}`;
    document.getElementById('detail-meaning').textContent = `意味: ${q.meaning || '-'}`;
    document.getElementById('tile-detail-modal').classList.remove('hidden');
}

function renderBoard() {
    const uid = myId();
    const me = players[uid];
    const planned = roomState?.plannedTarget;
    const isFinished = roomState?.status === 'finished';

    const boardItems = [];
    tiles.forEach((t, i) => {
        boardItems.push({ kind: 'tile', tile: t, idx: i });
        if (isFinished && (t.history || []).length > 1) {
            t.history.slice(0, -1).forEach((oldPrompt, hIdx) => {
                boardItems.push({
                    kind: 'history', tile: t, idx: i,
                    oldPrompt, label: `${i}旧${hIdx + 1}`
                });
            });
        }
    });

    const boardEl = document.getElementById('board');
    boardEl.innerHTML = boardItems.map((item) => {
        if (item.kind === 'history') {
            const q = item.tile.question || {};
            const jis = normalizeJisLabel(q.jisLabel, '外');
            return `<div class="tile history-tile" data-hist-idx="${item.idx}">
                <span class="tile-num">${item.label}</span>
                <span class="tile-jis" style="--jis-color:${JIS_COLORS[jis] || '#666'}">${jis}</span>
                <div class="tile-kanji">${item.oldPrompt}</div>
                <div class="tile-ans-sub">${(q.answers || []).join('、') || '...'}</div>
            </div>`;
        }
        const t = item.tile, i = item.idx;
        const jisLabel = normalizeJisLabel(t.jisLabel ?? t.question?.jisLabel, '外');
        const jisColor = JIS_COLORS[jisLabel] || '#666';
        const tokens = Object.entries(players)
            .filter(([, p]) => (p.pos ?? 0) === i)
            .map(([pid, p]) => {
                const wave = roomState?.turnPlayerId === pid ? 'turn-wave' : '';
                return `<span class="token ${pid === uid ? 'me' : ''} ${wave}" style="--c:${p.color || colorOf(pid)}" title="${p.name}"></span>`;
            }).join('');
        const text = t.revealed || isFinished ? (t.question?.prompt || '？') : '？';
        const hintTop = t.revealed ? getHintForTile(i) : '';
        const subAns = isFinished ? `<div class="tile-ans-sub">${(t.question?.answers || []).join('、') || '...'}</div>` : '';
        const cls = [
            'tile',
            isFinished ? 'finished-clickable' : '',
            i === tiles.length - 1 ? 'goal' : '',
            t.isHappening ? 'happening' : '',
            planned === i ? 'planned-target' : '',
            (me?.pos ?? 0) === i ? 'my-pos' : ''
        ].filter(Boolean).join(' ');
        return `<div class="${cls}" data-idx="${i}">
            <span class="tile-num">${i === 0 ? '0' : i}${t.isHappening ? '★' : ''}</span>
            <span class="tile-jis" style="--jis-color:${jisColor}">${jisLabel}</span>
            <div class="tile-hint-top">${hintTop}</div>
            <div class="tile-kanji">${text}</div>
            ${subAns}
            <div class="tile-tokens">${tokens}</div>
        </div>`;
    }).join('');

    if (isFinished) {
        boardEl.querySelectorAll('.tile[data-idx]').forEach(el => {
            el.addEventListener('click', () => openTileDetail(tiles[Number(el.dataset.idx)].question || {}));
        });
        boardEl.querySelectorAll('.tile[data-hist-idx]').forEach(el => {
            el.addEventListener('click', () => openTileDetail(tiles[Number(el.dataset.histIdx)].question || {}));
        });
    }
}

function renderQuestionStage(typing) {
    const stage = document.getElementById('question-stage');
    const idx = roomState?.pendingTileIdx;
    if (roomState?.status !== 'playing' || roomState?.phase !== 'answer' || idx == null || !tiles[idx]) {
        stage.classList.add('hidden');
        return;
    }
    const t = tiles[idx];
    const q = t.question || {};
    const jis = normalizeJisLabel(t.jisLabel ?? q.jisLabel, '外');
    const modeNote = q.readingMode === 'kun' ? '（訓読み指定）' : '';
    document.getElementById('stage-meta').textContent = `${players[roomState.turnPlayerId]?.name || ''} / ${idx}マス目${modeNote}`;
    document.getElementById('stage-hint').textContent = getHintForTile(idx);
    const jisEl = document.getElementById('stage-jis');
    jisEl.textContent = jis;
    jisEl.style.setProperty('--c', JIS_COLORS[jis] || '#666');
    document.getElementById('stage-kanji').textContent = q.prompt || '？';
    const typingEl = document.getElementById('stage-typing');
    if (typing && typing.text) {
        typingEl.textContent = `${typing.name}：${typing.text}`;
        typingEl.classList.remove('hidden');
    } else typingEl.classList.add('hidden');
    stage.classList.remove('hidden');
}

function updateTurnUI() {
    const uid = myId();
    const me = players[uid] || {};
    const isMyTurn = roomState?.turnPlayerId === uid && roomState?.status === 'playing';
    document.getElementById('turn-badge').textContent = isMyTurn ? 'あなたの番' : `${players[roomState?.turnPlayerId]?.name || '相手'}の番`;
    document.getElementById('roll-btn').disabled = !(isMyTurn && roomState?.phase === 'roll');
    const canAnswer = isMyTurn && roomState?.phase === 'answer';
    document.getElementById('answer-input').disabled = !canAnswer;
    document.getElementById('submit-ans-btn').disabled = !canAnswer;
    document.getElementById('swap-btn').disabled = !(canAnswer && (me.coins ?? 0) >= 1);
    document.getElementById('hint-card-btn').disabled = !(canAnswer && (me.hintCards ?? 0) >= 1);
    document.getElementById('swap-card-btn').disabled = !(canAnswer && (me.swapCards ?? 0) >= 1);
}

async function animateMoveBroadcast(uid, fromPos, path) {
    let cur = fromPos;
    for (const next of path) {
        cur = next;
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), cur);
        await sleep(165);
    }
}

async function createOrJoinRoom() {
    const input = document.getElementById('room-code');
    const code = (input.value.trim() || Math.random().toString(36).slice(2, 8)).toUpperCase();
    input.value = code; roomId = code;

    const uid = myId();
    const name = (document.getElementById('player-name').value || 'プレイヤー').trim();
    const stateRef = ref(db, `rooms/${GAME_NAME}/${roomId}/state`);
    const snap = await get(stateRef);

    if (!snap.exists()) {
        await set(stateRef, {
            status: 'waiting', hostId: uid,
            boardSize: Math.max(5, parseInt(document.getElementById('board-size').value, 10) || 30),
            theme: document.getElementById('theme-select').value,
            exactGoal: document.getElementById('exact-goal-toggle').checked,
            hintEnabled: document.getElementById('hint-toggle').checked,
            happeningRate: Math.max(0, parseInt(document.getElementById('happening-rate').value, 10) || 20),
            phase: 'roll', turnPlayerId: uid, missCounts: {}
        });
    }

    const pRef = ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}`);
    await set(pRef, { name, color: colorOf(uid), pos: 0, coins: 0, hintCards: 0, swapCards: 0, stopMarker: 0 });
    try { await onDisconnect(pRef).remove(); } catch (_) {}

    document.getElementById('start-screen').classList.add('hidden');
    document.getElementById('waiting-screen').classList.remove('hidden');
    subscribeRoom();
}

function subscribeRoom() {
    if (unsub) unsub();
    const uid = myId();
    let prevPosMap = {};

    unsub = onValue(ref(db, `rooms/${GAME_NAME}/${roomId}`), async (snap) => {
        const val = snap.val();
        if (!val) return;
        roomState = val.state || {};
        const nextPlayers = val.players || {};
        if (Object.keys(nextPlayers).length === 0) { await remove(ref(db, `rooms/${GAME_NAME}/${roomId}`)); return; }

        // 他人の移動もコツッ音付きで反映
        for (const [pid, p] of Object.entries(nextPlayers)) {
            if (prevPosMap[pid] !== undefined && prevPosMap[pid] !== p.pos) sounds.kotsu();
            prevPosMap[pid] = p.pos ?? 0;
        }
        players = nextPlayers;

        renderPlayers();
        document.getElementById('waiting-info').textContent = `合言葉: ${roomId} / ${(roomState.boardSize || 30) + 1}マス / ハプニング${roomState.happeningRate}%`;
        document.getElementById('waiting-players').innerHTML = Object.entries(players)
            .map(([pid, p]) => `<div class="waiting-item" style="--c:${p.color}">${p.name}${pid === roomState.hostId ? ' [HOST]' : ''}</div>`).join('');
        document.getElementById('host-start-btn').classList.toggle('hidden', roomState.hostId !== uid);

        if (val.tiles) tiles = val.tiles;
        renderBoard();

        const typing = val.typing || null;
        renderQuestionStage(typing);
        const hapTypingEl = document.getElementById('hap-typing');
        const stopTypingEl = document.getElementById('stop-typing');
        const tText = typing && typing.text ? `${typing.name}：${typing.text}` : '';
        hapTypingEl.textContent = tText; hapTypingEl.classList.toggle('hidden', !tText);
        stopTypingEl.textContent = tText; stopTypingEl.classList.toggle('hidden', !tText);

        renderSharedHappening(val.happeningState, uid);
        renderSharedStop(val.stopState, uid);

        if (val.announce && val.announce.id !== roomState.lastAnnounceId) {
            showCenterAnnounce(val.announce.text, val.announce.kind || 'neutral', 2400);
        }

        if (roomState.status === 'playing') {
            document.getElementById('waiting-screen').classList.add('hidden');
            document.getElementById('end-actions-bar').classList.add('hidden');
            document.getElementById('control-panel').classList.remove('hidden');
            document.getElementById('giveup-btn').classList.remove('hidden');
            startBgm();

            const me = players[uid];
            if (roomState.turnPlayerId === uid && roomState.phase === 'roll' && (me?.stopMarker || 0) > 0 && !busyGuard) {
                busyGuard = true;
                try {
                    const skipped = await runStopCheck({
                        db, gameName: GAME_NAME, roomId, uid,
                        order: Object.keys(players), players, tiles, dataset, roomState, sounds,
                        animateMove: animateMoveBroadcast
                    });
                    if (!skipped) updateTurnUI();
                } finally { busyGuard = false; }
                return;
            }

            const idx = roomState.pendingTileIdx;
            if (idx != null && tiles[idx]) {
                const q = tiles[idx].question || {};
                const modeNote = q.readingMode === 'kun' ? '（訓読み指定）' : '';
                document.getElementById('prompt-box').textContent = `${idx}マス目「${q.prompt || ''}」${modeNote}の読みを解答`;
                document.getElementById('hint-box').textContent = getHintForTile(idx) ? `ヒント: ${getHintForTile(idx)}` : '';
            } else {
                document.getElementById('prompt-box').textContent = 'サイコロを振ってください';
                document.getElementById('hint-box').textContent = '';
            }
            updateTurnUI();
        } else if (roomState.status === 'finished') {
            document.getElementById('question-stage').classList.add('hidden');
            document.getElementById('giveup-btn').classList.add('hidden');
            document.getElementById('control-panel').classList.add('hidden');
            document.getElementById('result-title').textContent = roomState.resultTitle || '終了';
            document.getElementById('result-detail').textContent = roomState.resultDetail || '';
            document.getElementById('end-actions-bar').classList.remove('hidden');
            updateTurnUI();
        }
    });
}

async function hostStartGame() {
    const size = Math.max(5, parseInt(document.getElementById('board-size').value, 10) || 30);
    const theme = document.getElementById('theme-select').value;
    const exactGoal = document.getElementById('exact-goal-toggle').checked;
    const hintEnabled = document.getElementById('hint-toggle').checked;
    const happeningRate = Math.max(0, parseInt(document.getElementById('happening-rate').value, 10) || 20);

    const generated = buildBoardTiles(size, theme, happeningRate);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles`), generated);
    await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/typing`));
    await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/happeningState`));
    await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/stopState`));

    for (const [pid, p] of Object.entries(players)) {
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${pid}`), {
            name: p.name, color: p.color, pos: 0, coins: 0, hintCards: 0, swapCards: 0, stopMarker: 0
        });
    }
    myHintReveals = {};
    const firstTurn = Object.keys(players)[0] || myId();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
        ...roomState, status: 'playing', boardSize: size, theme, exactGoal, hintEnabled, happeningRate,
        phase: 'roll', turnPlayerId: firstTurn, pendingTileIdx: null, plannedTarget: null, turnStartPos: null, missCounts: {}
    });
    sounds.arrive();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: 'ゲーム開始！', kind: 'neutral' });
}

async function handleRollDice() {
    if (busyGuard) return;
    busyGuard = true;
    try {
        const uid = myId();
        const startPos = players[uid]?.pos ?? 0;
        const num = Math.floor(Math.random() * 6) + 1;
        playTone(440, 0.08, 'sine', 0.09, 0);
        diceAngleX += 360; diceAngleY += 360;
        document.getElementById('dice-3d').style.transform = `rotateX(${diceAngleX}deg) rotateY(${diceAngleY}deg) ${DICE_ROT[num]}`;

        const path = buildMovePath(startPos, num, tiles.length - 1, roomState?.exactGoal !== false);
        const dest = path[path.length - 1] ?? startPos;
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
            ...roomState, phase: 'moving', plannedTarget: dest, turnStartPos: startPos
        });
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${players[uid].name} が ${num} ！`, kind: 'neutral' });
        await sleep(650);
        await animateMoveBroadcast(uid, startPos, path);
        sounds.arrive();
        await sleep(320);
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${dest}/revealed`), true);
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
            ...roomState, phase: 'answer', pendingTileIdx: dest, plannedTarget: null, turnStartPos: startPos
        });
    } finally { busyGuard = false; }
}

async function handleSubmitAnswer() {
    if (busyGuard) return;
    busyGuard = true;
    try {
        const uid = myId();
        const me = players[uid];
        const idx = roomState.pendingTileIdx;
        const tile = tiles[idx];
        if (!tile) return;

        const inputEl = document.getElementById('answer-input');
        let label = inputEl.value.trim();
        let isCorrect = false;
        if (tile.question?.isHandwriting) {
            const top4 = await recognizeTop4Kanji(strokes, hwCanvas.width, hwCanvas.height);
            label = `手書き[${top4.join(',')}]`;
            const kunSet = new Set();
            top4.forEach(ch => (dataset.kanjiMap.get(ch)?.kunNoOkuri || []).forEach(k => kunSet.add(k)));
            isCorrect = (tile.question.answers || []).some(a => kunSet.has(a));
        } else {
            isCorrect = (tile.question?.answers || []).includes(toHiragana(label));
        }

        await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/typing`));
        const order = Object.keys(players);
        const nextTurn = order[(order.indexOf(uid) + 1) % order.length];
        inputEl.value = '';

        if (isCorrect) {
            sounds.correct();
            const firstTime = (tile.solvedBy || []).length === 0;
            const nextSolved = Array.from(new Set([...(tile.solvedBy || []), uid]));
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${idx}/solvedBy`), nextSolved);
            if (firstTime && tile.question?.coinReward) {
                sounds.coin();
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/coins`), (me.coins ?? 0) + tile.question.coinReward);
            }
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `正解！ ${me.name}「${label}」`, kind: 'correct' });

            if (idx === tiles.length - 1) {
                sounds.goal();
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
                    ...roomState, status: 'finished', phase: 'finished',
                    resultTitle: `${me.name} の勝利！`, resultDetail: 'ゴール到達'
                });
                return;
            }
            if (tile.isHappening) {
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'happening', pendingTileIdx: idx });
                await runHappeningFlow({
                    db, gameName: GAME_NAME, roomId, uid, order, players, tiles, dataset, roomState, sounds,
                    animateMove: animateMoveBroadcast
                });
                return;
            }
        } else {
            sounds.wrong();
            const revertPos = roomState.turnStartPos ?? 0;
            await animateMoveBroadcast(uid, me.pos ?? revertPos, revertPos < (me.pos ?? 0) ? Array.from({ length: (me.pos ?? 0) - revertPos }, (_, k) => (me.pos ?? 0) - k - 1) : [revertPos]);

            const misses = { ...(roomState.missCounts || {}) };
            misses[idx] = (misses[idx] || 0) + 1;
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state/missCounts`), misses);

            if (tile.revealed && (tile.solvedBy || []).length > 0) {
                sounds.coin();
                for (const pid of order) {
                    if (pid !== uid) await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${pid}/coins`), (players[pid].coins ?? 0) + 1);
                }
            }
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `不正解… ${me.name}「${label}」`, kind: 'wrong' });
        }

        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
            ...roomState, phase: 'roll', turnPlayerId: nextTurn, pendingTileIdx: null, turnStartPos: null
        });
    } finally { busyGuard = false; }
}

initSharedModals(db, GAME_NAME, () => roomId, () => players[myId()]?.name || '');

document.getElementById('answer-input').addEventListener('input', async (e) => {
    if (!roomId) return;
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/typing`), { name: players[myId()]?.name || '', text: e.target.value, at: Date.now() });
});
document.getElementById('answer-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && !document.getElementById('submit-ans-btn').disabled) {
        if (Date.now() < enterLockUntil) return;
        enterLockUntil = Date.now() + 1000;
        handleSubmitAnswer();
    }
});
document.getElementById('detail-close-btn').addEventListener('click', () => document.getElementById('tile-detail-modal').classList.add('hidden'));

document.getElementById('swap-btn').addEventListener('click', async () => {
    const uid = myId();
    const idx = roomState.pendingTileIdx;
    const newQ = pickQuestion(roomState.theme, dataset, new Set(tiles.map(t => t.question?.prompt)));
    sounds.coin();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/coins`), (players[uid].coins ?? 0) - 1);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${idx}`), {
        ...tiles[idx], jisLabel: newQ.jisLabel, question: newQ, history: [...(tiles[idx].history || []), newQ.prompt]
    });
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${idx}マスの問題を入れ替え！`, kind: 'neutral' });
});

document.getElementById('hint-card-btn').addEventListener('click', async () => {
    const uid = myId();
    const idx = roomState.pendingTileIdx;
    const ans = tiles[idx].question?.answers?.[0] || '';
    const key = `${idx}_0`;
    const cur = myHintReveals[key] || [];
    const nextIdx = Array.from({ length: ans.length }, (_, i) => i).find(i => !cur.includes(i));
    if (nextIdx !== undefined) myHintReveals[key] = [...cur, nextIdx];
    sounds.coin();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/hintCards`), Math.max(0, (players[uid].hintCards ?? 0) - 1));
    renderBoard(); renderQuestionStage(null); updateTurnUI();
});

document.getElementById('swap-card-btn').addEventListener('click', async () => {
    const uid = myId();
    const targetIdx = Number(prompt(`入れ替えるマス番号 (1〜${tiles.length - 1})`, String(roomState.pendingTileIdx)));
    if (!tiles[targetIdx] || targetIdx === 0) return;
    const newQ = pickQuestion(roomState.theme, dataset, new Set(tiles.map(t => t.question?.prompt)));
    sounds.coin();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/swapCards`), Math.max(0, (players[uid].swapCards ?? 0) - 1));
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${targetIdx}`), {
        ...tiles[targetIdx], jisLabel: newQ.jisLabel, question: newQ, history: [...(tiles[targetIdx].history || []), newQ.prompt]
    });
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${targetIdx}マス入替完了`, kind: 'neutral' });
    updateTurnUI();
});

document.getElementById('room-btn').addEventListener('click', createOrJoinRoom);
document.getElementById('host-start-btn').addEventListener('click', hostStartGame);
document.getElementById('roll-btn').addEventListener('click', handleRollDice);
document.getElementById('submit-ans-btn').addEventListener('click', () => {
    if (Date.now() < enterLockUntil) return;
    enterLockUntil = Date.now() + 1000;
    handleSubmitAnswer();
});
document.getElementById('rematch-btn').addEventListener('click', hostStartGame);
document.getElementById('giveup-btn').addEventListener('click', async () => {
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
        ...roomState, status: 'finished', phase: 'finished',
        resultTitle: 'ギブアップ', resultDetail: `${players[myId()]?.name} がギブアップ`
    });
});
document.getElementById('lobby-btn').addEventListener('click', async () => {
    if (roomId) {
        await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${myId()}`));
        const snap = await get(ref(db, `rooms/${GAME_NAME}/${roomId}/players`));
        if (!snap.exists()) await remove(ref(db, `rooms/${GAME_NAME}/${roomId}`));
    }
    location.reload();
});
document.getElementById('leave-btn').addEventListener('click', () => location.reload());
document.getElementById('bgm-btn').addEventListener('click', e => {
    bgmEnabled = !bgmEnabled;
    e.currentTarget.textContent = bgmEnabled ? '♪ON' : '♪OFF';
});
document.getElementById('mute-btn').addEventListener('click', e => {
    isMuted = !isMuted;
    e.currentTarget.textContent = isMuted ? '🔇' : '🔊';
});

loadSugorokuData().then((d) => {
    dataset = d;
    document.getElementById('load-status').textContent = `漢字 ${d.kanjiMap.size} 字 / 熟語 ${d.jukugoList.length} 語 読込完了`;
});
