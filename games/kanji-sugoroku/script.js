import { db, ref, set, get, onValue, push, remove } from '../../js/firebase-config.js';
import { onDisconnect } from "https://www.gstatic.com/firebasejs/10.7.0/firebase-database.js";
import { loadSugorokuData, pickQuestion, recognizeTop4Kanji, toHiragana, JIS_COLORS } from './engine.js';

const GAME_NAME = 'kanji-sugoroku';
const COLORS = ['#ff6b6b', '#4ecdc4', '#ffe66d', '#a78bfa', '#fb923c', '#34d399', '#f472b6', '#60a5fa'];
const DICE_ROT = {
    1: 'rotateX(0deg) rotateY(0deg)',
    2: 'rotateY(-90deg)',
    3: 'rotateY(180deg)',
    4: 'rotateY(90deg)',
    5: 'rotateX(-90deg)',
    6: 'rotateX(90deg)'
};

let dataset = null;
let roomId = null;
let unsub = null;
let roomState = null;
let players = {};
let tiles = [];
let turnOrder = [];
let pendingRoll = null; // { targetIdx, prevIdx, isNew, swapped }
let seenLogs = new Set();
let isMuted = false;
let diceAngleX = 0, diceAngleY = 0;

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
function beep(freq, dur = 0.14) {
    if (isMuted) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = freq;
    g.gain.value = 0.12;
    osc.connect(g); g.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + dur);
}
function appendLog(text) {
    const el = document.getElementById('feed-log');
    const div = document.createElement('div');
    div.textContent = text;
    el.prepend(div);
}

// 手書きキャンバス
const hwCanvas = document.getElementById('hw-canvas');
const hwCtx = hwCanvas.getContext('2d');
let strokes = [], curStroke = null, drawing = false;
hwCtx.lineWidth = 8; hwCtx.lineCap = 'round'; hwCtx.strokeStyle = '#1a1410';
hwCanvas.addEventListener('pointerdown', e => {
    hwCanvas.setPointerCapture(e.pointerId);
    const r = hwCanvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    drawing = true; curStroke = { x: [x], y: [y], t: [Date.now()] }; strokes.push(curStroke);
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

function buildBoardTiles(size, theme) {
    const arr = [];
    for (let i = 0; i < size; i++) {
        if (i === 0) {
            arr.push({ index: 0, label: 'START', jisLabel: '', revealed: true, solvedBy: [], question: null });
        } else {
            const q = pickQuestion(theme, dataset);
            arr.push({ index: i, label: '？', jisLabel: q.jisLabel, revealed: false, solvedBy: [], question: q });
        }
    }
    return arr;
}

function renderPlayers() {
    const bar = document.getElementById('players-bar');
    bar.innerHTML = Object.entries(players).map(([pid, p]) =>
        `<div class="player-chip" style="--c:${p.color || colorOf(pid)}"><span class="dot"></span>${p.name} (${p.pos ?? 0}マス / コイン${p.coins ?? 0})</div>`
    ).join('');
}

function renderBoard() {
    const board = document.getElementById('board');
    board.innerHTML = tiles.map((t, i) => {
        const jisColor = JIS_COLORS[t.jisLabel] || '#cbd5e0';
        const tokens = Object.entries(players)
            .filter(([, p]) => (p.pos ?? 0) === i)
            .map(([pid, p]) => `<span class="token" style="--c:${p.color || colorOf(pid)}" title="${p.name}"></span>`).join('');
        const text = i === 0 ? '起' : (t.revealed ? t.question.prompt : '？');
        const jisBadge = t.jisLabel ? `<span class="tile-jis" style="--jis-color:${jisColor}">${t.jisLabel}</span>` : '';
        return `<div class="tile ${i === tiles.length - 1 ? 'goal' : ''}">
            <span class="tile-num">${i === 0 ? 'START' : i}</span>${jisBadge}
            <div class="tile-kanji">${text}</div>
            <div class="tile-tokens">${tokens}</div>
        </div>`;
    }).join('');
}

function updateTurnUI() {
    const activeId = roomState?.turnPlayerId;
    const isMyTurn = activeId === myId();
    const me = players[myId()];
    document.getElementById('turn-badge').textContent = isMyTurn ? 'あなたの番' : `${players[activeId]?.name || '相手'}の番`;
    document.getElementById('roll-btn').disabled = !(isMyTurn && roomState?.phase === 'roll');
    const canAnswer = isMyTurn && roomState?.phase === 'answer';
    document.getElementById('answer-input').disabled = !canAnswer;
    document.getElementById('submit-ans-btn').disabled = !canAnswer;
    document.getElementById('swap-btn').disabled = !(canAnswer && (me?.coins ?? 0) >= 1 && !roomState?.swappedThisTurn);
}

async function createOrJoinRoom() {
    const input = document.getElementById('room-code');
    const code = (input.value.trim() || Math.random().toString(36).slice(2, 8)).toUpperCase();
    input.value = code;
    roomId = code;

    const uid = myId();
    const name = (document.getElementById('player-name').value || 'プレイヤー').trim();
    const stateRef = ref(db, `rooms/${GAME_NAME}/${roomId}/state`);
    const snap = await get(stateRef);

    if (!snap.exists()) {
        const size = Math.max(5, parseInt(document.getElementById('board-size').value, 10) || 30);
        const theme = document.getElementById('theme-select').value;
        await set(stateRef, { status: 'waiting', hostId: uid, boardSize: size, theme, phase: 'roll', turnPlayerId: uid });
        document.getElementById('room-status').textContent = `部屋「${roomId}」を作成しました`;
    } else {
        document.getElementById('room-status').textContent = `部屋「${roomId}」に参加しました`;
    }

    const pRef = ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}`);
    await set(pRef, { name, color: colorOf(uid), pos: 0, coins: 0, gaveUp: false });
    try { await onDisconnect(pRef).remove(); } catch (_) {}

    document.getElementById('start-screen').classList.add('hidden');
    document.getElementById('waiting-screen').classList.remove('hidden');
    subscribeRoom();
}

function subscribeRoom() {
    if (unsub) unsub();
    const uid = myId();
    unsub = onValue(ref(db, `rooms/${GAME_NAME}/${roomId}`), async (snap) => {
        const val = snap.val();
        if (!val) return;
        roomState = val.state || {};
        players = val.players || {};

        if (Object.keys(players).length === 0) {
            await remove(ref(db, `rooms/${GAME_NAME}/${roomId}`));
            return;
        }

        turnOrder = Object.keys(players);
        renderPlayers();

        document.getElementById('waiting-info').textContent = `合言葉: ${roomId} / ${roomState.boardSize}マス`;
        document.getElementById('waiting-players').innerHTML = Object.entries(players)
            .map(([pid, p]) => `<div class="waiting-item" style="--c:${p.color}">${p.name}${pid === roomState.hostId ? ' [HOST]' : ''}</div>`).join('');
        document.getElementById('host-start-btn').classList.toggle('hidden', roomState.hostId !== uid);

        if (val.tiles) tiles = val.tiles;
        renderBoard();

        if (val.logs) {
            for (const [k, v] of Object.entries(val.logs)) {
                if (!seenLogs.has(k)) { seenLogs.add(k); appendLog(v.text); }
            }
        }

        if (roomState.status === 'playing') {
            document.getElementById('waiting-screen').classList.add('hidden');
            document.getElementById('result-screen').classList.add('hidden');
            document.getElementById('giveup-btn').classList.remove('hidden');
            const targetTile = tiles[roomState.pendingTileIdx];
            document.getElementById('prompt-box').textContent = targetTile
                ? `${players[roomState.turnPlayerId]?.name} が ${roomState.pendingTileIdx}マス目に停止 → 「${targetTile.question.prompt}」`
                : 'サイコロを振ってください';
            updateTurnUI();
        } else if (roomState.status === 'finished') {
            document.getElementById('giveup-btn').classList.add('hidden');
            document.getElementById('result-title').textContent = roomState.resultTitle || '終了';
            document.getElementById('result-detail').textContent = roomState.resultDetail || '';
            document.getElementById('result-screen').classList.remove('hidden');
        }
    });
}

async function hostStartGame() {
    const size = Math.max(5, parseInt(document.getElementById('board-size').value, 10) || 30);
    const theme = document.getElementById('theme-select').value;
    const generated = buildBoardTiles(size, theme);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles`), generated);
    await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/logs`));
    const firstTurn = Object.keys(players)[0] || myId();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
        ...roomState, status: 'playing', boardSize: size, theme,
        phase: 'roll', turnPlayerId: firstTurn, pendingTileIdx: null, swappedThisTurn: false
    });
}

function animateDice(num) {
    diceAngleX += 360;
    diceAngleY += 360;
    const dice = document.getElementById('dice-3d');
    dice.style.transform = `rotateX(${diceAngleX}deg) rotateY(${diceAngleY}deg) ${DICE_ROT[num]}`;
}

async function handleRollDice() {
    const uid = myId();
    const num = Math.floor(Math.random() * 6) + 1;
    animateDice(num);
    beep(620);

    const me = players[uid];
    const maxIdx = tiles.length - 1;
    let nextIdx = (me.pos ?? 0) + num;
    if (nextIdx > maxIdx) nextIdx = maxIdx - (nextIdx - maxIdx); // 折り返し

    tiles[nextIdx].revealed = true;
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${nextIdx}/revealed`), true);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
        ...roomState, phase: 'answer', pendingTileIdx: nextIdx, swappedThisTurn: false
    });
    const logRef = push(ref(db, `rooms/${GAME_NAME}/${roomId}/logs`));
    await set(logRef, { text: `${me.name} が ${num} を出し、${nextIdx}マス目の「${tiles[nextIdx].question.prompt}」を開封` });
}

async function handleSubmitAnswer() {
    const uid = myId();
    const me = players[uid];
    const idx = roomState.pendingTileIdx;
    const tile = tiles[idx];
    if (!tile) return;

    let isCorrect = false;
    let answerLabel = document.getElementById('answer-input').value.trim();

    if (tile.question.isHandwriting) {
        const top4 = await recognizeTop4Kanji(strokes, hwCanvas.width, hwCanvas.height);
        answerLabel = `手書き[${top4.join(',')}]`;
        const kunSet = new Set();
        top4.forEach(ch => (dataset.kanjiMap.get(ch)?.kunNoOkuri || []).forEach(k => kunSet.add(k)));
        isCorrect = tile.question.answers.some(a => kunSet.has(a));
    } else {
        const norm = toHiragana(answerLabel);
        isCorrect = tile.question.answers.includes(norm);
    }

    const logRef = push(ref(db, `rooms/${GAME_NAME}/${roomId}/logs`));
    await set(logRef, { text: `${me.name} の解答「${answerLabel}」→ ${isCorrect ? '正解！' : '不正解'}` });

    const nextTurn = turnOrder[(turnOrder.indexOf(uid) + 1) % turnOrder.length];

    if (isCorrect) {
        beep(980, 0.22);
        const firstTime = !tile.solvedBy || tile.solvedBy.length === 0;
        const nextSolvedBy = Array.from(new Set([...(tile.solvedBy || []), uid]));
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${idx}/solvedBy`), nextSolvedBy);

        let coins = me.coins ?? 0;
        if (firstTime) coins += tile.question.coinReward || 0;
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), idx);
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/coins`), coins);

        if (idx === tiles.length - 1) {
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
                ...roomState, status: 'finished', resultTitle: `${me.name} の勝利！`, resultDetail: 'ゴール到達'
            });
            return;
        }
    } else {
        beep(220, 0.2);
        const wasSolvedBefore = tile.revealed && (tile.solvedBy || []).length > 0;
        if (wasSolvedBefore) {
            // 他のプレイヤーにコイン1枚
            for (const pid of Object.keys(players)) {
                if (pid !== uid) {
                    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${pid}/coins`), (players[pid].coins ?? 0) + 1);
                }
            }
        }
    }

    document.getElementById('answer-input').value = '';
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
        ...roomState, phase: 'roll', turnPlayerId: nextTurn, pendingTileIdx: null, swappedThisTurn: false
    });
}

async function handleSwapQuestion() {
    const uid = myId();
    const me = players[uid];
    const idx = roomState.pendingTileIdx;
    if ((me.coins ?? 0) < 1 || idx == null) return;

    const oldAns = tiles[idx].question.answers.join(' / ');
    const newQ = pickQuestion(roomState.theme, dataset);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/coins`), (me.coins ?? 0) - 1);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${idx}`), {
        ...tiles[idx], jisLabel: newQ.jisLabel, question: newQ
    });
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state/swappedThisTurn`), true);
    const logRef = push(ref(db, `rooms/${GAME_NAME}/${roomId}/logs`));
    await set(logRef, { text: `${me.name} がコインで入替！前の答えは「${oldAns}」→ 新「${newQ.prompt}」` });
}

document.getElementById('room-btn').addEventListener('click', createOrJoinRoom);
document.getElementById('host-start-btn').addEventListener('click', hostStartGame);
document.getElementById('roll-btn').addEventListener('click', handleRollDice);
document.getElementById('submit-ans-btn').addEventListener('click', handleSubmitAnswer);
document.getElementById('swap-btn').addEventListener('click', handleSwapQuestion);
document.getElementById('giveup-btn').addEventListener('click', async () => {
    const me = players[myId()];
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
        ...roomState, status: 'finished', resultTitle: 'ギブアップ', resultDetail: `${me?.name || ''} がギブアップしました`
    });
});
document.getElementById('rematch-btn').addEventListener('click', hostStartGame);
document.getElementById('lobby-btn').addEventListener('click', async () => {
    if (roomId) {
        await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${myId()}`));
        const snap = await get(ref(db, `rooms/${GAME_NAME}/${roomId}/players`));
        if (!snap.exists()) await remove(ref(db, `rooms/${GAME_NAME}/${roomId}`));
    }
    location.reload();
});
document.getElementById('leave-btn').addEventListener('click', () => location.reload());
document.getElementById('mute-btn').addEventListener('click', e => {
    isMuted = !isMuted;
    e.currentTarget.textContent = isMuted ? '🔇' : '🔊';
});

loadSugorokuData().then((d) => {
    dataset = d;
    document.getElementById('load-status').textContent = `漢字 ${d.kanjiMap.size} 字 / 熟語 ${d.jukugoList.length} 語 読込完了`;
    document.getElementById('roll-btn').disabled = false;
});
