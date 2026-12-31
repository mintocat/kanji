import { db, ref, set, get, onValue, remove } from '../../js/firebase-config.js';
import {
    loadSugorokuData, pickQuestion, normalizeJisLabel, buildMovePath,
    recognizeTop4Kanji, toHiragana, findOtherJukugoReadings, DEFAULT_JIS_RATES
} from './engine.js';
import { initHappeningModal, renderSharedHappening, runHappeningFlow } from './happening.js';
import { renderBoardView } from './board-ui.js';
import { initHandwritingCanvas, renderCenterStageView } from './stage-ui.js';

const GAME_NAME = 'kanji-sugoroku';
const NAME_STORAGE_KEY = 'kanji_sugoroku_player_name';
const COLORS = ['#c53030', '#2b6cb0', '#2f855a', '#6b46c1', '#dd6b20', '#b83280', '#2c7a7b', '#744210'];
const DICE_ROT = {
    1: 'rotateX(0deg) rotateY(0deg)', 2: 'rotateY(-90deg)', 3: 'rotateY(180deg)',
    4: 'rotateY(90deg)', 5: 'rotateX(-90deg)', 6: 'rotateX(90deg)'
};

let dataset = null, roomId = null, unsub = null, roomState = null, players = {}, tiles = [];
let isMuted = false, bgmEnabled = true, bgmTimer = null, diceAngleX = 0, diceAngleY = 0, announceTimer = null;
let myHintReveals = {}, myLengthSample = {}, enterLockUntil = 0, busyGuard = false, lastStopSetupTurn = null;
let latestTyping = null, latestStopState = null;

const hw = initHandwritingCanvas();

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
function pickUniqueColor(usedColors, fallbackId) {
    return COLORS.find(c => !usedColors.has(c)) || colorOf(fallbackId);
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

let audioCtx = null;
function playTone(freq, dur, type = 'triangle', gainVal = 0.12, delay = 0) {
    if (isMuted) return;
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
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
    altReading: () => {
        playTone(659.25, 0.12, 'triangle', 0.14, 0);
        playTone(523.25, 0.18, 'triangle', 0.14, 0.11);
    },
    coin: () => [987.77, 1318.5].forEach((f, i) => playTone(f, 0.14, 'sine', 0.13, i * 0.06)),
    goal: () => [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98].forEach((f, i) => playTone(f, 0.4, 'triangle', 0.16, i * 0.07))
};

function startBgm() {
    if (bgmTimer) return;
    const notes = [261.63, 329.63, 392.0, 329.63, 293.66, 392.0, 440.0, 392.0];
    let idx = 0;
    bgmTimer = setInterval(() => {
        if (!isMuted && bgmEnabled) playTone(notes[idx++ % notes.length], 0.55, 'sine', 0.03, 0);
    }, 650);
}

function showCenterAnnounce(text, kind = 'neutral', ms = 2200) {
    const el = document.getElementById('center-announce');
    el.textContent = text; el.className = `center-announce ${kind}`;
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function readJisRatesFromLobby() {
    const out = {};
    for (const k of ['1', '2', '3', '4', '外']) out[k] = Math.max(0, parseInt(document.getElementById(`jis-rate-${k}`).value, 10) || 0);
    return out;
}

function appendTileHistory(tile, prevQuestion) {
    const hist = Array.isArray(tile.history) ? [...tile.history] : [];
    if (prevQuestion) {
        const last = hist[hist.length - 1];
        const lastPrompt = typeof last === 'string' ? last : last?.prompt;
        if (lastPrompt !== prevQuestion.prompt) hist.push({ prompt: prevQuestion.prompt, question: prevQuestion });
    }
    return hist;
}

function renderPlayers() {
    document.getElementById('players-bar').innerHTML = Object.entries(players).map(([pid, p]) =>
        `<div class="player-chip ${roomState?.turnPlayerId === pid ? 'active-turn' : ''}" style="--c:${p.color || colorOf(pid)}">
            <span class="dot"></span>${p.name} (${p.pos ?? 0}マス / コイン${p.coins ?? 0} / 札:${p.hintCards ?? 0}・替:${p.swapCards ?? 0}${p.stopMarker ? ` / 止${p.stopMarker}` : ''})
        </div>`
    ).join('');
}

function updateTurnUI() {
    const uid = myId();
    const isMyTurn = roomState?.turnPlayerId === uid && roomState?.status === 'playing';
    document.getElementById('turn-badge').textContent = isMyTurn ? 'あなたの番' : `${players[roomState?.turnPlayerId]?.name || '相手'}の番`;
    document.getElementById('roll-btn').disabled = !(isMyTurn && roomState?.phase === 'roll');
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

    const name = (document.getElementById('player-name').value || 'プレイヤー').trim();
    localStorage.setItem(NAME_STORAGE_KEY, name);

    const currentUid = myId();
    const existingPlayers = (await get(ref(db, `rooms/${GAME_NAME}/${roomId}/players`))).val() || {};
    let targetUid = currentUid;
    const usedColors = new Set();

    for (const [pid, p] of Object.entries(existingPlayers)) {
        if (p?.color) usedColors.add(p.color);
        if (p?.name === name) {
            if (pid !== currentUid) {
                document.getElementById('room-status').textContent = `「${name}」は既にこの部屋に参加中のため入室できません。`;
                return;
            }
            targetUid = pid;
        }
    }

    const stateRef = ref(db, `rooms/${GAME_NAME}/${roomId}/state`);
    const snap = await get(stateRef);
    if (!snap.exists()) {
        await set(stateRef, {
            status: 'waiting', hostId: targetUid,
            boardSize: Math.max(5, parseInt(document.getElementById('board-size').value, 10) || 30),
            theme: document.getElementById('theme-select').value,
            exactGoal: document.getElementById('exact-goal-toggle').checked,
            hintEnabled: document.getElementById('hint-toggle').checked,
            showLength: document.getElementById('show-length-toggle').checked,
            happeningRate: Math.max(0, parseInt(document.getElementById('happening-rate').value, 10) || 20),
            jisRates: readJisRatesFromLobby(), phase: 'roll', turnPlayerId: targetUid, missCounts: {},
            happeningBanner: null
        });
    }

    const prevPlayer = existingPlayers[targetUid];
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${targetUid}`), {
        name, color: prevPlayer?.color || pickUniqueColor(usedColors, targetUid),
        pos: prevPlayer?.pos ?? 0, coins: prevPlayer?.coins ?? 0,
        hintCards: prevPlayer?.hintCards ?? 0, swapCards: prevPlayer?.swapCards ?? 0, stopMarker: prevPlayer?.stopMarker ?? 0
    });

    document.getElementById('start-screen').classList.add('hidden');
    document.getElementById('waiting-screen').classList.toggle('hidden', snap.exists() && snap.val()?.status === 'playing');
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
        if (!Object.keys(nextPlayers).length) { await remove(ref(db, `rooms/${GAME_NAME}/${roomId}`)); return; }

        for (const [pid, p] of Object.entries(nextPlayers)) {
            if (prevPosMap[pid] !== undefined && prevPosMap[pid] !== p.pos) sounds.kotsu();
            prevPosMap[pid] = p.pos ?? 0;
        }
        players = nextPlayers;
        if (val.tiles) tiles = val.tiles;
        latestTyping = val.typing || null;
        latestStopState = val.stopState || null;

        renderPlayers();
        document.getElementById('waiting-info').textContent = `合言葉: ${roomId} / ${(roomState.boardSize || 30) + 1}マス / ハプニング${roomState.happeningRate}%`;
        document.getElementById('waiting-players').innerHTML = Object.entries(players)
            .map(([pid, p]) => `<div class="waiting-item" style="--c:${p.color}">${p.name}${pid === roomState.hostId ? ' [HOST]' : ''}</div>`).join('');
        document.getElementById('host-start-btn').classList.toggle('hidden', roomState.hostId !== uid);

        renderBoardView({ tiles, players, roomState, uid, colorOf, myHintReveals, myLengthSample });
        document.getElementById('hap-typing').textContent = `${val.happeningState?.actorName || ''}：${latestTyping?.scope === 'happening' ? (latestTyping.text || '') : ''}`;
        renderSharedHappening(val.happeningState, uid);

        if (val.announce && val.announce.id !== roomState.lastAnnounceId) {
            showCenterAnnounce(val.announce.text, val.announce.kind || 'neutral', 2400);
        }

        if (roomState.status === 'playing') {
            document.getElementById('waiting-screen').classList.add('hidden');
            document.getElementById('end-actions-bar').classList.add('hidden');
            document.getElementById('giveup-btn').classList.remove('hidden');
            startBgm();

            const me = players[uid];
            const turnKey = `${roomState.turnPlayerId}_${roomState.phase}`;
            if (roomState.turnPlayerId === uid && roomState.phase === 'roll' && (me?.stopMarker || 0) > 0 && lastStopSetupTurn !== turnKey && !busyGuard) {
                lastStopSetupTurn = turnKey; busyGuard = true;
                try {
                    const k = me.stopMarker;
                    const pool = Array.from(dataset.kanjiMap.values()).filter(x => x.kunNoOkuri.length > 0);
                    const items = Array.from({ length: k }, () => {
                        const pick = pool[Math.floor(Math.random() * pool.length)] || { kanji: '木', jis: '1', kunNoOkuri: ['き'] };
                        return { kanji: pick.kanji, jis: pick.jis, answers: pick.kunNoOkuri };
                    });
                    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/stopState`), { active: true, actorId: uid, actorName: me.name, k, items });
                    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'stop' });
                } finally { busyGuard = false; }
                return;
            }
            if (roomState.phase !== 'stop') lastStopSetupTurn = null;

            renderCenterStageView({ roomState, players, tiles, uid, typing: latestTyping, stopState: latestStopState, myHintReveals, myLengthSample });
            updateTurnUI();
        } else if (roomState.status === 'finished') {
            document.getElementById('center-stage').classList.add('hidden');
            document.getElementById('happening-modal').classList.add('hidden');
            document.getElementById('giveup-btn').classList.add('hidden');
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
    const showLength = document.getElementById('show-length-toggle').checked;
    const happeningRate = Math.max(0, parseInt(document.getElementById('happening-rate').value, 10) || 20);
    const jisRates = readJisRatesFromLobby();

    const used = new Set(), generated = [];
    for (let i = 0; i < size + 1; i++) {
        const q = pickQuestion(theme, dataset, used, jisRates);
        used.add(q.prompt);
        generated.push({
            index: i, isHappening: i > 0 && i < size && Math.random() * 100 < happeningRate,
            revealed: i === 0, solvedBy: [], jisLabel: normalizeJisLabel(q.jisLabel, '外'), question: q, history: []
        });
    }
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles`), generated);
    await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/typing`));
    await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/happeningState`));
    await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/stopState`));

    for (const [pid, p] of Object.entries(players)) {
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${pid}`), {
            name: p.name, color: p.color, pos: 0, coins: 0, hintCards: 0, swapCards: 0, stopMarker: 0
        });
    }
    myHintReveals = {}; myLengthSample = {}; lastStopSetupTurn = null;
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
        ...roomState, status: 'playing', boardSize: size, theme, exactGoal, hintEnabled, showLength, happeningRate, jisRates,
        phase: 'roll', turnPlayerId: Object.keys(players)[0] || myId(), pendingTileIdx: null, plannedTarget: null, turnStartPos: null, missCounts: {},
        happeningBanner: null
    });
    sounds.arrive();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: 'ゲーム開始！', kind: 'neutral' });
}

async function handleRollDice() {
    if (busyGuard) return;
    busyGuard = true;
    try {
        const uid = myId(), startPos = players[uid]?.pos ?? 0, num = Math.floor(Math.random() * 6) + 1;
        playTone(440, 0.08, 'sine', 0.09, 0);

        const path = buildMovePath(startPos, num, tiles.length - 1, roomState?.exactGoal !== false);
        const dest = path[path.length - 1] ?? startPos;

        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
            ...roomState, phase: 'rolling', plannedTarget: dest, turnStartPos: startPos, happeningBanner: null
        });
        const diceEl = document.getElementById('dice-3d');
        diceAngleX += 720; diceAngleY += 720;
        diceEl.style.transition = 'transform 0.9s cubic-bezier(0.2, 0.9, 0.3, 1.1)';
        diceEl.style.transform = `rotateX(${diceAngleX}deg) rotateY(${diceAngleY}deg) ${DICE_ROT[num]}`;

        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${players[uid].name} が ${num} ！`, kind: 'neutral' });
        await sleep(1050);

        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
            ...roomState, phase: 'moving', plannedTarget: dest, turnStartPos: startPos, happeningBanner: null
        });
        await animateMoveBroadcast(uid, startPos, path);
        sounds.arrive(); await sleep(320);
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${dest}/revealed`), true);
        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
            ...roomState, phase: 'answer', pendingTileIdx: dest, plannedTarget: null, turnStartPos: startPos, happeningBanner: null
        });
    } finally { busyGuard = false; }
}

async function handleSubmitAnswer() {
    if (busyGuard) return;
    busyGuard = true;
    try {
        const uid = myId(), me = players[uid], order = Object.keys(players);
        const nextTurn = order[(order.indexOf(uid) + 1) % order.length];
        const inputEl = document.getElementById('answer-input');
        const raw = inputEl.value.trim(), norm = toHiragana(raw);

        if (roomState.phase === 'stop') {
            const stopState = (await get(ref(db, `rooms/${GAME_NAME}/${roomId}/stopState`))).val();
            const ok = norm && (stopState?.items || []).some(it => (it.answers || []).includes(norm));
            await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/stopState`));
            await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/typing`));
            inputEl.value = '';
            if (ok) {
                sounds.correct();
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/stopMarker`), 0);
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${me.name} が足止め解除！`, kind: 'correct' });
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'roll', happeningBanner: null });
            } else {
                sounds.wrong();
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${me.name} は足止めで休み`, kind: 'wrong' });
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'roll', turnPlayerId: nextTurn, happeningBanner: null });
            }
            return;
        }

        const idx = roomState.pendingTileIdx, tile = tiles[idx];
        if (!tile) return;
        const q = tile.question || {};

        let label = raw, isCorrect = false;
        if (q.isHandwriting) {
            const top4 = await recognizeTop4Kanji(hw.getStrokes(), hw.canvas.width, hw.canvas.height);
            label = `手書き[${top4.join(',')}]`;
            const kunSet = new Set();
            top4.forEach(ch => (dataset.kanjiMap.get(ch)?.kunNoOkuri || []).forEach(k => kunSet.add(k)));
            isCorrect = (q.answers || []).some(a => kunSet.has(a));
        } else {
            isCorrect = (q.answers || []).includes(norm);
        }

        if (!isCorrect && q.readingMode === 'hyogai-kun' && norm && (q.otherHyogaiReadings || []).includes(norm)) {
            sounds.altReading();
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: '別の読みで！', kind: 'alt-reading' });
            return;
        }
        if (!isCorrect && (roomState.theme === 'jukugo' || roomState.theme === 'hyogai-yomi') && norm) {
            if (findOtherJukugoReadings(q.prompt || '', dataset?.jukugoList || []).has(norm)) {
                sounds.altReading();
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: '別の読みで！', kind: 'alt-reading' });
                return;
            }
        }

        await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/typing`));
        inputEl.value = '';

        if (isCorrect) {
            sounds.correct();
            const firstTime = (tile.solvedBy || []).length === 0;
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${idx}/solvedBy`), Array.from(new Set([...(tile.solvedBy || []), uid])));
            if (firstTime && q.coinReward) {
                sounds.coin();
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/coins`), (me.coins ?? 0) + q.coinReward);
            }
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `正解！ ${me.name}「${label}」`, kind: 'correct' });

            if (idx === tiles.length - 1) {
                sounds.goal();
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, status: 'finished', phase: 'finished', resultTitle: `${me.name} の勝利！`, resultDetail: 'ゴール到達', happeningBanner: null });
                return;
            }
            if (!roomState.happeningBanner && tile.isHappening) {
                await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, phase: 'happening', pendingTileIdx: idx });
                await runHappeningFlow({ db, gameName: GAME_NAME, roomId, uid, order, players, tiles, dataset, roomState, sounds, animateMove: animateMoveBroadcast });
                return;
            }
        } else {
            sounds.wrong();
            const revertPos = roomState.turnStartPos ?? 0, curPos = me.pos ?? revertPos;
            if (revertPos !== curPos) {
                const dir = revertPos > curPos ? 1 : -1, path = [];
                for (let p = curPos + dir; p !== revertPos + dir; p += dir) path.push(p);
                await animateMoveBroadcast(uid, curPos, path);
            }
            const misses = { ...(roomState.missCounts || {}) };
            misses[idx] = (misses[idx] || 0) + 1;
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state/missCounts`), misses);
            if (tile.revealed && (tile.solvedBy || []).length > 0) {
                sounds.coin();
                for (const pid of order) if (pid !== uid) await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${pid}/coins`), (players[pid].coins ?? 0) + 1);
            }
            await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `不正解… ${me.name}「${label}」`, kind: 'wrong' });
        }

        await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), {
            ...roomState, phase: 'roll', turnPlayerId: nextTurn, pendingTileIdx: null, turnStartPos: null, happeningBanner: null
        });
    } finally { busyGuard = false; }
}

initHappeningModal(db, GAME_NAME, () => roomId, () => players[myId()]?.name || '');

const savedName = localStorage.getItem(NAME_STORAGE_KEY);
if (savedName) document.getElementById('player-name').value = savedName;
document.getElementById('player-name').addEventListener('change', e => localStorage.setItem(NAME_STORAGE_KEY, e.target.value.trim()));

document.getElementById('answer-input').addEventListener('input', async e => {
    if (!roomId) return;
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/typing`), { name: players[myId()]?.name || '', text: e.target.value, scope: roomState?.phase || 'answer', at: Date.now() });
});
document.getElementById('answer-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing && Date.now() >= enterLockUntil) { enterLockUntil = Date.now() + 1000; handleSubmitAnswer(); }
});
document.getElementById('detail-close-btn').addEventListener('click', () => document.getElementById('tile-detail-modal').classList.add('hidden'));

document.getElementById('swap-btn').addEventListener('click', async () => {
    const uid = myId(), idx = roomState.pendingTileIdx;
    if (idx == null || !tiles[idx]) return;
    const prevQ = tiles[idx].question;
    const newQ = pickQuestion(roomState.theme, dataset, new Set(tiles.map(t => t.question?.prompt)), roomState.jisRates || DEFAULT_JIS_RATES);
    sounds.coin();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/coins`), (players[uid].coins ?? 0) - 1);
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${idx}`), { ...tiles[idx], jisLabel: newQ.jisLabel, question: newQ, history: appendTileHistory(tiles[idx], prevQ) });
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${idx}マスの問題を入れ替え！`, kind: 'neutral' });
});

document.getElementById('hint-card-btn').addEventListener('click', async () => {
    const uid = myId(), idx = roomState.pendingTileIdx;
    if (idx == null || !tiles[idx]) return;
    const ans = tiles[idx].question?.answers?.[0] || '', key = `${idx}_0`, cur = myHintReveals[key] || [];
    const nextIdx = Array.from({ length: ans.length }, (_, i) => i).find(i => !cur.includes(i));
    if (nextIdx !== undefined) myHintReveals[key] = [...cur, nextIdx];
    sounds.coin();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/hintCards`), Math.max(0, (players[uid].hintCards ?? 0) - 1));
    renderBoardView({ tiles, players, roomState, uid, colorOf, myHintReveals, myLengthSample });
    renderCenterStageView({ roomState, players, tiles, uid, typing: latestTyping, stopState: latestStopState, myHintReveals, myLengthSample });
});

document.getElementById('swap-card-btn').addEventListener('click', async () => {
    const uid = myId(), targetIdx = Number(prompt(`入れ替えるマス番号 (1〜${tiles.length - 1})`, String(roomState.pendingTileIdx ?? 1)));
    if (!tiles[targetIdx] || targetIdx === 0) return;
    const prevQ = tiles[targetIdx].question;
    const newQ = pickQuestion(roomState.theme, dataset, new Set(tiles.map(t => t.question?.prompt)), roomState.jisRates || DEFAULT_JIS_RATES);
    sounds.coin();
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${uid}/swapCards`), Math.max(0, (players[uid].swapCards ?? 0) - 1));
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/tiles/${targetIdx}`), { ...tiles[targetIdx], jisLabel: newQ.jisLabel, question: newQ, history: appendTileHistory(tiles[targetIdx], prevQ) });
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/announce`), { id: Date.now(), text: `${targetIdx}マス入替完了`, kind: 'neutral' });
});

document.getElementById('room-btn').addEventListener('click', createOrJoinRoom);
document.getElementById('host-start-btn').addEventListener('click', hostStartGame);
document.getElementById('roll-btn').addEventListener('click', handleRollDice);
document.getElementById('submit-ans-btn').addEventListener('click', () => { if (Date.now() >= enterLockUntil) { enterLockUntil = Date.now() + 1000; handleSubmitAnswer(); } });
document.getElementById('rematch-btn').addEventListener('click', hostStartGame);
document.getElementById('giveup-btn').addEventListener('click', async () => {
    await set(ref(db, `rooms/${GAME_NAME}/${roomId}/state`), { ...roomState, status: 'finished', phase: 'finished', resultTitle: 'ギブアップ', resultDetail: `${players[myId()]?.name} がギブアップ`, happeningBanner: null });
});
document.getElementById('lobby-btn').addEventListener('click', async () => {
    if (roomId) {
        await remove(ref(db, `rooms/${GAME_NAME}/${roomId}/players/${myId()}`));
        if (!(await get(ref(db, `rooms/${GAME_NAME}/${roomId}/players`))).exists()) await remove(ref(db, `rooms/${GAME_NAME}/${roomId}`));
    }
    location.reload();
});
document.getElementById('leave-btn').addEventListener('click', () => location.reload());
document.getElementById('bgm-btn').addEventListener('click', e => { bgmEnabled = !bgmEnabled; e.currentTarget.textContent = bgmEnabled ? '♪ON' : '♪OFF'; });
document.getElementById('mute-btn').addEventListener('click', e => { isMuted = !isMuted; e.currentTarget.textContent = isMuted ? '🔇' : '🔊'; });

loadSugorokuData().then(d => {
    dataset = d;
    document.getElementById('load-status').textContent = `漢字 ${d.kanjiMap.size} 字 / 表外訓 ${d.hyogaiKunList.length} 字 / 熟語 ${d.jukugoList.length} 語 / 地名 ${d.placeList.length} 件 読込完了`;
});
