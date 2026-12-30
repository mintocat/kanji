import { db, ref, set, get, onValue, push, remove } from '../../js/firebase-config.js';
import { onDisconnect } from 'https://www.gstatic.com/firebasejs/10.7.0/firebase-database.js';
import {
    loadSugorokuData, pickQuestion, buildHappeningChoices, pickWeighted, randRangeInt,
    buildHintString, recognizeTop4Kanji, toHiragana,
    HAPPENING_BAD_EFFECTS, JIS_COLORS
} from './engine.js';

const GAME_NAME = 'kanji-sugoroku';
const COLORS = ['#c53030', '#2b6cb0', '#2f855a', '#6b46c1', '#dd6b20', '#b83280', '#2c7a7b', '#744210'];
const DICE_ROT = {
    1: 'rotateX(0deg) rotateY(0deg)', 2: 'rotateY(-90deg)', 3: 'rotateY(180deg)',
    4: 'rotateY(90deg)', 5: 'rotateX(-90deg)', 6: 'rotateX(90deg)'
};

let dataset = null, roomId = null, unsub = null, roomState = null, players = {}, tiles = [];
let isMuted = false, bgmTimer = null, diceAngleX = 0, diceAngleY = 0, announceTimer = null;
let myHintReveals = {};
let activeHapChoices = [];
let hapResolver = null;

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

// BGM & SE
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
function seKotsu() { playTone(780, 0.045, 'triangle', 0.11, 0); }
function seCorrect() { [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => playTone(f, 0.25, 'triangle', 0.15, i * 0.05)); }
function seWrong() { [280, 210].forEach((f, i) => playTone(f, 0.18, 'sawtooth', 0.09, i * 0.09)); }
function seCoin() { [987.77, 1318.5].forEach((f, i) => playTone(f, 0.14, 'sine', 0.12, i * 0.06)); }
function seGoal() { [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98].forEach((f, i) => playTone(f, 0.4, 'triangle', 0.16, i * 0.07)); }

function startBgm() {
    if (bgmTimer) return;
    const notes = [261.63, 329.63, 392.0, 329.63, 293.66, 392.0, 440.0, 392.0];
    let idx = 0;
    bgmTimer = setInterval(() => {
        if (isMuted) return;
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

function computeMoveCandidates(fromPos, diceNum) {
    const maxIdx = tiles.length - 1;
    const exactGoal = roomState?.exactGoal !== false;
    const raw = fromPos + diceNum;
    if (raw <= maxIdx) return [raw];
    if (!exactGoal) return [maxIdx];
    return [Math.max(0, maxIdx - (raw - maxIdx))];
}

function buildBoardTiles(size, theme, hapRate) {
    const used = new Set();
    const arr = [];
    for (let i = 0; i < size; i++) {
        const q = pickQuestion(theme, dataset, used);
        used.add(q.prompt);
        const isHappening = i > 0 && i < size - 1 && (Math.random() * 100 < hapRate);
        arr.push({
            index: i, isHappening, revealed: i === 0, solvedBy: [],
            question: q, history: [q.prompt]
        });
    }
    return arr;
}

function renderPlayers() {
    document.getElementById('players-bar').innerHTML = Object.entries(players).map(([pid, p]) =>
        `<div class="player-chip ${roomState?.turnPlayerId === pid ? 'active-turn' : ''}" style="--c:${p.color || colorOf(pid)}">
            <span class="dot"></span>${p.name} (${p.pos ?? 0}マス / コイン${p.coins ?? 0} / 札:${p.hintCards ?? 0}・替:${p.swapCards ?? 0}${p.stopMarker ? ` / 止${p.stopMarker}` : ''})
        </div>`
    ).join('');
}

function renderBoard() {
    const uid = myId();
    const me = players[uid];
    const planned = roomState?.plannedTarget;
    const isFinished = roomState?.status === 'finished';

    document.getElementById('board').innerHTML = tiles.map((t, i) => {
        const jisColor = JIS_COLORS[t.jisLabel] || '#666';
        const tokens = Object.entries(players)
            .filter(([, p]) => (p.pos ?? 0) === i)
            .map(([pid, p]) => `<span class="token ${pid === uid ? 'me' : ''}" style="--c:${p.color || colorOf(pid)}" title="${p.name}"></span>`).join('');
        const text = t.revealed || isFinished ? t.question.prompt : '？';
        const subAns = isFinished ? `<div class="tile-ans-sub">${(t.question.answers || []).join('、')}</div>` : '';
        const cls = [
            'tile',
            i === tiles.length - 1 ? 'goal' : '',
            t.isHappening ? 'happening' : '',
            planned === i ? 'planned-target' : '',
            (me?.pos ?? 0) === i ? 'my-pos' : ''
        ].filter(Boolean).join(' ');
        return `<div class="${cls}" data-idx="${i}">
            <span class="tile-num">${i === 0 ? '起' : i}${t.isHappening ? '★' : ''}</span>
            <span class="tile-jis" style="--jis-color:${jisColor}">${t.jisLabel}</span>
            <div class="tile-kanji">${text}</div>
            ${subAns}
            <div class="tile-tokens">${tokens}</div>
        </div>`;
    }).join('');
}

function updateHintDisplay(tileIdx) {
    const t = tiles[tileIdx];
    if (!t || !roomState?.hintEnabled) { document.getElementById('hint-box').textContent = ''; return; }
    const misses = roomState.missCounts?.[tileIdx] || 0;
    const ans = t.question.answers[0] || '';
    const autoRevealed = Math.floor(misses / 3);
    const manual = myHintReveals[`${tileIdx}_0`] || [];
    const indices = new Set(manual);
    for (let k = 0; k < Math.min(autoRevealed, ans.length); k++) indices.add(k);
    document.getElementById('hint-box').textContent = (misses >= 3 || manual.length)
        ? `ヒント: ${buildHintString(ans, Array.from(indices))}` : '';
}

function updateTurnUI() {
    const uid = myId();
    const me = players[uid] || {};
    const isMyTurn = roomState?.turnPlayerId === uid;
    document.getElementById('turn-badge').textContent = isMyTurn ? 'あなたの番' : `${players[roomState?.turnPlayerId]?.name || '相手'}の番`;
    document.getElementById('roll-btn').disabled = !(isMyTurn && roomState?.phase === 'roll');
    const canAnswer = isMyTurn && roomState?.phase === 'answer';
    document.getElementById('answer-input').disabled = !canAnswer;
    document.getElementById('submit-ans-btn').disabled = !canAnswer;
    document.getElementById('swap-btn').disabled = !(canAnswer && (me.coins ?? 0) >= 1);
    document.getElementById('hint-card-btn').disabled = !(canAnswer && (me.hintCards ?? 0) >= 1);
    document.getElementById('swap-card-btn').disabled = !(canAnswer && (me.swapCards ?? 0) >= 1);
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
        document.getElementById('room-status').textContent = `部屋「${roomId}」を作成`;
    } else {
        document.getElementById('room-status').textContent = `部屋「${roomId}」に参加`;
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
    unsub = onValue(ref(db, `rooms/${GAME_NAME}/${roomId}`), async (snap) => {
        const val = snap.val();
        if (!val) return;
        roomState = val.state || {};
        players = val.players || {};
        if (Object.keys(players).length === 0) { await remove(ref(db, `rooms/${GAME_NAME}/${roomId}`)); return; }

        renderPlayers();
        document.getElementById('waiting-info').textContent = `合言葉: ${roomId} / ${roomState.boardSize}マス / ハプニング${roomState.happeningRate}%`;
        document.getElementById('waiting-players').innerHTML = Object.entries(players)
            .map(([pid, p]) => `<div class="waiting-item" style="--c:${p.color}">${p.name}${pid === roomState.hostId ? ' [HOST]' : ''}</div>`).join('');
        document.getElementById('host-start-btn').classList.toggle('hidden', roomState.hostId !== uid);

        if (val.tiles) tiles = val.tiles;
        renderBoard();

        const typingEl = document.getElementById('live-typing');
        if (val.typing && val.typing.text) {
            typingEl.textContent = `${val.typing.name}: ${val.typing.text}`;
            typingEl.classList.remove('hidden');
        } else {
            typingEl.classList.add('hidden');
        }

        if (val.announce && val.announce.id !== roomState.lastAnnounceId) {
            showCenterAnnounce(val.announce.text, val.announce.kind || 'neutral', 2400);
        }

        if (roomState.status === 'playing') {
            document.getElementById('waiting-screen').classList.add('hidden');
            document.getElementById('result-screen').classList.add('hidden');
            document.getElementById('giveup-btn').classList.remove('hidden');
            startBgm();

            const me = players[uid];
            if (roomState.turnPlayerId === uid && roomState.phase === 'roll' && (me?.stopMarker || 0) > 0 && !roomState.stopChecked) {
                await handleStopMarkerCheck(me.stopMarker);
                return;
            }
            const idx = roomState.pendingTileIdx;
            if (idx != null && tiles[idx]) {
                document.getElementById('prompt-box').textContent = `${idx}マス目「${tiles[idx].question.prompt}」の読みを解答`;
                updateHintDisplay(idx);
            } else {
                document.getElementById('prompt-box').textContent = 'サイコロを振ってください';
                document.getElementById('hint-box').textContent = '';
            }
            updateTurnUI();
        } else if (roomState.status === 'finished') {
            document.getElementById('giveup-btn').classList.add('hidden');
            document.getElementById('result-title').textContent = roomState.resultTitle || '終了';
            document.getElementById('result-detail').textContent = roomState.resultDetail || '';
            renderResultHistory();
            document.getElementById('result-screen').classList.remove('hidden');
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

    for (const [pid, p] of Object.entries(players)) {
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${pid}`), {
            name: p.name, color: p.color, pos: 0, coins: 0, hintCards: 0, swapCards: 0, stopMarker: 0
        });
    }
    myHintReveals = {};
    const firstTurn = Object.keys(players)[0] || myId();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
        ...roomState, status: 'playing', boardSize: size, theme, exactGoal, hintEnabled, happeningRate,
        phase: 'roll', turnPlayerId: firstTurn, pendingTileIdx: null, plannedTarget: null, missCounts: {}, stopChecked: false
    });
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: 'ゲーム開始！', kind: 'neutral' });
}

async function handleStopMarkerCheck(k) {
    const ans = prompt(`足止めマーカー(残${k})解除チェック：${k}文字の漢字が出現！読みを入力（キャンセルで休み）`);
    const uid = myId();
    const order = Object.keys(players);
    const nextTurn = order[(order.indexOf(uid) + 1) % order.length];
    if (ans && toHiragana(ans).length === k) {
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/stopMarker`), 0);
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${players[uid].name} が足止め解除！`, kind: 'correct' });
    } else {
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'roll', turnPlayerId: nextTurn });
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${players[uid].name} は足止めで休み`, kind: 'wrong' });
    }
}

async function stepMoveAnimation(uid, fromPos, toPos) {
    const dir = toPos >= fromPos ? 1 : -1;
    for (let cur = fromPos; cur !== toPos; cur += dir) {
        const next = cur + dir;
        players[uid].pos = next;
        renderBoard();
        seKotsu();
        await sleep(165);
    }
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), toPos);
}

async function handleRollDice() {
    const uid = myId();
    const num = Math.floor(Math.random() * 6) + 1;
    playTone(440, 0.08, 'sine', 0.09, 0);
    diceAngleX += 360; diceAngleY += 360;
    document.getElementById('dice-3d').style.transform = `rotateX(${diceAngleX}deg) rotateY(${diceAngleY}deg) ${DICE_ROT[num]}`;

    const cands = computeMoveCandidates(players[uid].pos ?? 0, num);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'moving', plannedTarget: cands[0] });
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${players[uid].name} が ${num} ！`, kind: 'neutral' });
    await sleep(650);
    await stepMoveAnimation(uid, players[uid].pos ?? 0, cands[0]);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${cands[0]}/revealed`), true);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'answer', pendingTileIdx: cands[0], plannedTarget: null });
}

async function handleSubmitAnswer() {
    const uid = myId();
    const me = players[uid];
    const idx = roomState.pendingTileIdx;
    const tile = tiles[idx];
    if (!tile) return;

    const inputEl = document.getElementById('answer-input');
    let label = inputEl.value.trim();
    let isCorrect = false;
    if (tile.question.isHandwriting) {
        const top4 = await recognizeTop4Kanji(strokes, hwCanvas.width, hwCanvas.height);
        label = `手書き[${top4.join(',')}]`;
        const kunSet = new Set();
        top4.forEach(ch => (dataset.kanjiMap.get(ch)?.kunNoOkuri || []).forEach(k => kunSet.add(k)));
        isCorrect = tile.question.answers.some(a => kunSet.has(a));
    } else {
        isCorrect = tile.question.answers.includes(toHiragana(label));
    }

    await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/typing`));
    const order = Object.keys(players);
    const nextTurn = order[(order.indexOf(uid) + 1) % order.length];

    if (isCorrect) {
        seCorrect();
        const firstTime = (tile.solvedBy || []).length === 0;
        const nextSolved = Array.from(new Set([...(tile.solvedBy || []), uid]));
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${idx}/solvedBy`), nextSolved);
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), idx);
        if (firstTime && tile.question.coinReward) {
            seCoin();
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/coins`), (me.coins ?? 0) + tile.question.coinReward);
        }
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `正解！ ${me.name}「${label}」`, kind: 'correct' });

        if (idx === tiles.length - 1) {
            seGoal();
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, status: 'finished', resultTitle: `${me.name} の勝利！`, resultDetail: 'ゴール到達' });
            return;
        }
        if (tile.isHappening) {
            await triggerHappening();
            return;
        }
    } else {
        seWrong();
        const misses = { ...(roomState.missCounts || {}) };
        misses[idx] = (misses[idx] || 0) + 1;
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state/missCounts`), misses);

        if (tile.revealed && (tile.solvedBy || []).length > 0) {
            seCoin();
            for (const pid of order) {
                if (pid !== uid) await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${pid}/coins`), (players[pid].coins ?? 0) + 1);
            }
        }
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `不正解… ${me.name}「${label}」`, kind: 'wrong' });
    }

    inputEl.value = '';
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'roll', turnPlayerId: nextTurn, pendingTileIdx: null });
}

async function applyHappeningEffect(choice, uid, order) {
    const me = players[uid];
    const opp = order.find(id => id !== uid);
    const n = choice.n;

    if (choice.effectId === 'card_hint') {
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/hintCards`), (me.hintCards ?? 0) + 1);
    } else if (choice.effectId === 'card_swap') {
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/swapCards`), (me.swapCards ?? 0) + 1);
    } else if (choice.effectId === 're_q') {
        const targetIdx = tiles.findIndex((t, i) => i > 0 && t.revealed && (t.jisLabel === '1' || t.jisLabel === '2'));
        if (targetIdx !== -1) {
            const newQ = pickQuestion(roomState.theme, dataset, new Set(tiles.map(t => t.question.prompt)));
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${targetIdx}`), {
                ...tiles[targetIdx], revealed: false, jisLabel: newQ.jisLabel, question: newQ,
                history: [...(tiles[targetIdx].history || []), newQ.prompt]
            });
        }
    } else if (choice.effectId === 'adv_n') {
        const dest = Math.min(tiles.length - 1, (me.pos ?? 0) + n);
        const ans = prompt(`進んだ先「${tiles[dest].question.prompt}」の読みを入力（外すと取消）`);
        if (ans && tiles[dest].question.answers.includes(toHiragana(ans))) {
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), dest);
        }
    } else if (choice.effectId === 'back_n' && opp) {
        const dest = Math.max(0, (players[opp].pos ?? 0) - n);
        const ans = prompt(`戻す先「${tiles[dest].question.prompt}」の読みを入力（外すと取消）`);
        if (ans && tiles[dest].question.answers.includes(toHiragana(ans))) {
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${opp}/pos`), dest);
        }
    } else if (choice.effectId === 'back_2n' && opp) {
        const dest = Math.max(0, (players[opp].pos ?? 0) - 2 * n);
        const ans = prompt(`戻す先「${tiles[dest].question.prompt}」の読みを入力（外すと自分が2n戻る）`);
        if (ans && tiles[dest].question.answers.includes(toHiragana(ans))) {
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${opp}/pos`), dest);
        } else {
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), Math.max(0, (me.pos ?? 0) - 2 * n));
        }
    } else if (choice.effectId === 'reset_3' && opp) {
        const ans = prompt(`スタート「${tiles[0].question.prompt}」の読みを入力（外すと自分がスタートへ）`);
        if (ans && tiles[0].question.answers.includes(toHiragana(ans))) {
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${opp}/pos`), 0);
        } else {
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), 0);
        }
    } else if (choice.effectId === 'reset_4' && opp) {
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${opp}/pos`), 0);
    } else if (choice.effectId === 'swap_pos' && opp) {
        const myPos = me.pos ?? 0, oppPos = players[opp].pos ?? 0;
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), oppPos);
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${opp}/pos`), myPos);
    } else if (choice.effectId === 'stop_other' && opp) {
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${opp}/stopMarker`), Math.max(1, 5 - choice.jis));
    }
}

async function triggerHappening() {
    const uid = myId();
    const order = Object.keys(players);
    const nextTurn = order[(order.indexOf(uid) + 1) % order.length];
    activeHapChoices = buildHappeningChoices(dataset);

    const modal = document.getElementById('happening-modal');
    const kanjisEl = document.getElementById('hap-kanjis');
    document.getElementById('hap-answer-input').value = '';
    kanjisEl.innerHTML = activeHapChoices.map((c, i) =>
        `<div id="hap-card-${i}" class="hap-card">
            <span class="hap-jis" style="--c:${JIS_COLORS[String(c.jis)]}">${c.jis}</span>
            <div class="hap-kanji-char">${c.kanji}</div>
            <div class="hap-eff-text">${c.effectText}</div>
        </div>`
    ).join('');
    modal.classList.remove('hidden');

    const result = await new Promise((resolve) => { hapResolver = resolve; });
    modal.classList.add('hidden');
    hapResolver = null;

    if (result.matchedIndices.length > 0) {
        seCorrect();
        for (const i of result.matchedIndices) {
            await applyHappeningEffect(activeHapChoices[i], uid, order);
        }
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: 'ハプニング効果発動！', kind: 'correct' });
    } else {
        seWrong();
        const bad = pickWeighted(HAPPENING_BAD_EFFECTS);
        const n = randRangeInt(1, 4);
        const me = players[uid];
        if (bad.id === 'self_start') await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), 0);
        else if (bad.id === 'self_back_n') await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), Math.max(0, (me.pos ?? 0) - n));
        else if (bad.id === 'self_back_2n') await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/pos`), Math.max(0, (me.pos ?? 0) - 2 * n));
        else if (bad.id.startsWith('stop_self_')) {
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/stopMarker`), Number(bad.id.slice(-1)));
        }
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `悪い効果: ${bad.label}`, kind: 'wrong' });
    }

    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'roll', turnPlayerId: nextTurn, pendingTileIdx: null });
}

function submitHappeningAnswer() {
    if (!hapResolver) return;
    const norm = toHiragana(document.getElementById('hap-answer-input').value);
    const matched = [];
    activeHapChoices.forEach((c, i) => {
        if (norm && c.answers.includes(norm)) {
            matched.push(i);
            document.getElementById(`hap-card-${i}`)?.classList.add('matched');
        }
    });
    hapResolver({ matchedIndices: matched });
}

function renderResultHistory() {
    const hist = document.getElementById('result-history');
    hist.classList.remove('hidden');
    const rows = [];
    tiles.forEach((t) => {
        const ans = (t.question.answers || []).join('、');
        rows.push({ title: `${t.index === 0 ? '起' : t.index}マス: ${t.question.prompt}`, sub: ans, q: t.question });
        (t.history || []).slice(0, -1).forEach((oldPrompt, idx) => {
            rows.push({ title: `${t.index}マス(過去${idx + 1}): ${oldPrompt}`, sub: '変更前', q: t.question });
        });
    });
    hist.innerHTML = rows.map((r, i) =>
        `<div class="history-row" data-i="${i}"><strong>${r.title}</strong><div class="tile-ans-sub">${r.sub}</div></div>`
    ).join('');
    hist.querySelectorAll('.history-row').forEach(el => {
        el.addEventListener('click', () => {
            const q = rows[Number(el.dataset.i)].q;
            document.getElementById('detail-title').textContent = `${q.prompt}（JIS: ${q.jisLabel}）`;
            document.getElementById('detail-readings').textContent = `音読み: ${q.on || '-'} / 訓読み: ${q.kun || (q.answers || []).join('、')}`;
            document.getElementById('detail-meaning').textContent = `意味: ${q.meaning || '-'}`;
            document.getElementById('tile-detail-modal').classList.remove('hidden');
        });
    });
}

document.getElementById('answer-input').addEventListener('input', async (e) => {
    if (!roomId) return;
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/typing`), { name: players[myId()]?.name || '', text: e.target.value, at: Date.now() });
});
document.getElementById('answer-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && !document.getElementById('submit-ans-btn').disabled) handleSubmitAnswer();
});
document.getElementById('hap-submit-btn').addEventListener('click', submitHappeningAnswer);
document.getElementById('hap-answer-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) submitHappeningAnswer();
});
document.getElementById('hap-skip-btn').addEventListener('click', () => hapResolver && hapResolver({ matchedIndices: [] }));
document.getElementById('detail-close-btn').addEventListener('click', () => document.getElementById('tile-detail-modal').classList.add('hidden'));

document.getElementById('swap-btn').addEventListener('click', async () => {
    const uid = myId();
    const idx = roomState.pendingTileIdx;
    const newQ = pickQuestion(roomState.theme, dataset, new Set(tiles.map(t => t.question.prompt)));
    seCoin();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/coins`), (players[uid].coins ?? 0) - 1);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${idx}`), {
        ...tiles[idx], jisLabel: newQ.jisLabel, question: newQ, history: [...(tiles[idx].history || []), newQ.prompt]
    });
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${idx}マスの問題を入れ替え！`, kind: 'neutral' });
});

document.getElementById('hint-card-btn').addEventListener('click', async () => {
    const uid = myId();
    const idx = roomState.pendingTileIdx;
    const ans = tiles[idx].question.answers[0] || '';
    const key = `${idx}_0`;
    const cur = myHintReveals[key] || [];
    const nextIdx = Array.from({ length: ans.length }, (_, i) => i).find(i => !cur.includes(i));
    if (nextIdx !== undefined) myHintReveals[key] = [...cur, nextIdx];
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/hintCards`), Math.max(0, (players[uid].hintCards ?? 0) - 1));
    updateHintDisplay(idx);
    updateTurnUI();
});

document.getElementById('swap-card-btn').addEventListener('click', async () => {
    const uid = myId();
    const targetIdx = Number(prompt(`入れ替えるマス番号 (1〜${tiles.length - 1})`, String(roomState.pendingTileIdx)));
    if (!tiles[targetIdx] || targetIdx === 0) return;
    const newQ = pickQuestion(roomState.theme, dataset, new Set(tiles.map(t => t.question.prompt)));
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
document.getElementById('submit-ans-btn').addEventListener('click', handleSubmitAnswer);
document.getElementById('rematch-btn').addEventListener('click', hostStartGame);
document.getElementById('giveup-btn').addEventListener('click', async () => {
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, status: 'finished', resultTitle: 'ギブアップ', resultDetail: `${players[myId()]?.name} がギブアップ` });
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
document.getElementById('mute-btn').addEventListener('click', e => { isMuted = !isMuted; e.currentTarget.textContent = isMuted ? '🔇' : '🔊'; });

loadSugorokuData().then((d) => {
    dataset = d;
    document.getElementById('load-status').textContent = `漢字 ${d.kanjiMap.size} 字 / 熟語 ${d.jukugoList.length} 語 読込完了`;
});
