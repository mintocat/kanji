import { db, ref, set, get, onValue, push, remove } from '../../js/firebase-config.js';
import { onDisconnect } from "https://www.gstatic.com/firebasejs/10.7.0/firebase-database.js";

const GAME_NAME = 'wado-kaichin';
const PLAYER_COLORS = ['#ff6b6b', '#4ecdc4', '#ffe66d', '#a78bfa', '#fb923c', '#34d399', '#f472b6', '#60a5fa'];

// =========================================
// 1. SE (Web Audio API)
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

function playSnapSound() { playTone(520, 0.07, 'sine', 0, 0.12, 980); }
function playMissSound() { playTone(240, 0.14, 'sawtooth', 0, 0.07, 150); }
function playCorrectSound() {
    [523.25, 659.25, 783.99, 1046.5, 1567.98].forEach((f, i) => playTone(f, 0.28, 'triangle', i * 0.045, 0.16));
    playTone(2093.0, 0.35, 'sine', 0.18, 0.09);
}
function playAllClearSound() {
    [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98, 2093.0].forEach((f, i) => playTone(f, 0.5, 'triangle', i * 0.065, 0.17));
}
function playStartSound() {
    playTone(440, 0.1, 'triangle', 0, 0.12, 660);
    playTone(880, 0.2, 'sine', 0.07, 0.12);
}

// =========================================
// 2. シード乱数 & 熟語データ
// =========================================
function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

let twoCharJukugo = [];
let sameCharJukugo = [];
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
        if (item.first === item.second) sameCharJukugo.push(item);

        if (!byFirst.has(item.first)) byFirst.set(item.first, []);
        byFirst.get(item.first).push(item);

        if (!bySecond.has(item.second)) bySecond.set(item.second, []);
        bySecond.get(item.second).push(item);
    }
}

function shuffleWithRng(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function pickPatternType(rng) {
    const r = rng();
    if (r < 0.5) return 1;
    if (r < 0.8) return 2;
    return 3;
}

function generateOnePuzzle(excludeAnswers, rng) {
    for (let attempt = 0; attempt < 5000; attempt++) {
        const seed = twoCharJukugo[Math.floor(rng() * twoCharJukugo.length)];

        if (seed.first === seed.second && !excludeAnswers.has('々') && sameCharJukugo.length >= 4) {
            const pool = shuffleWithRng(
                sameCharJukugo.filter(j => j.word !== seed.word && j.first !== seed.first),
                rng
            );
            const picked = [seed];
            const usedChars = new Set([seed.first]);
            for (const item of pool) {
                if (!usedChars.has(item.first)) {
                    picked.push(item);
                    usedChars.add(item.first);
                    if (picked.length === 4) break;
                }
            }
            if (picked.length >= 4) {
                const s = shuffleWithRng(picked, rng);
                return {
                    type: 'doubling',
                    answer: '々',
                    top: s[0].first,
                    left: s[1].first,
                    right: s[2].first,
                    bottom: s[3].first,
                    arrows: { top: '↓', left: '→', right: '←', bottom: '↑' },
                    solvers: [],
                    solvedImg: null
                };
            }
        }

        const type = pickPatternType(rng);
        let center;
        if (type === 2) center = seed.second;
        else if (type === 3) center = seed.first;
        else center = rng() < 0.5 ? seed.first : seed.second;
        if (excludeAnswers.has(center)) continue;

        const endsWith = (bySecond.get(center) || []).filter(j => j.first !== center);
        const startsWith = (byFirst.get(center) || []).filter(j => j.second !== center);

        if (type === 1) {
            const seedIsEnd = seed.second === center;
            let pickedEnd, pickedStart;
            if (seedIsEnd) {
                const otherEnd = shuffleWithRng(endsWith.filter(j => j.word !== seed.word && j.first !== seed.first), rng);
                if (otherEnd.length < 1) continue;
                pickedEnd = [seed, otherEnd[0]];
                const used = new Set([center, pickedEnd[0].first, pickedEnd[1].first]);
                const candStart = shuffleWithRng(startsWith.filter(j => !used.has(j.second)), rng);
                if (candStart.length < 2) continue;
                const s1 = candStart[0];
                const s2 = candStart.find(j => j.second !== s1.second);
                if (!s2) continue;
                pickedStart = [s1, s2];
            } else {
                const otherStart = shuffleWithRng(startsWith.filter(j => j.word !== seed.word && j.second !== seed.second), rng);
                if (otherStart.length < 1) continue;
                pickedStart = [seed, otherStart[0]];
                const used = new Set([center, pickedStart[0].second, pickedStart[1].second]);
                const candEnd = shuffleWithRng(endsWith.filter(j => !used.has(j.first)), rng);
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
                solvers: [], solvedImg: null
            };
        } else if (type === 2) {
            const others = shuffleWithRng(endsWith.filter(j => j.word !== seed.word && j.first !== seed.first), rng);
            const unique = [seed];
            const used = new Set([center, seed.first]);
            for (const o of others) {
                if (!used.has(o.first)) { unique.push(o); used.add(o.first); if (unique.length === 4) break; }
            }
            if (unique.length < 4) continue;
            const s = shuffleWithRng(unique, rng);
            return {
                type, answer: center,
                top: s[0].first, left: s[1].first, right: s[2].first, bottom: s[3].first,
                arrows: { top: '↓', left: '→', right: '←', bottom: '↑' },
                solvers: [], solvedImg: null
            };
        } else {
            const others = shuffleWithRng(startsWith.filter(j => j.word !== seed.word && j.second !== seed.second), rng);
            const unique = [seed];
            const used = new Set([center, seed.second]);
            for (const o of others) {
                if (!used.has(o.second)) { unique.push(o); used.add(o.second); if (unique.length === 4) break; }
            }
            if (unique.length < 4) continue;
            const s = shuffleWithRng(unique, rng);
            return {
                type, answer: center,
                top: s[0].second, left: s[1].second, right: s[2].second, bottom: s[3].second,
                arrows: { top: '↑', left: '←', right: '→', bottom: '↓' },
                solvers: [], solvedImg: null
            };
        }
    }
    return null;
}

// =========================================
// 3. ゲーム状態・色割り当て・Firebase同期
// =========================================
let puzzles = [];
let questionCount = 3;
let nClearEnabled = false;
let nClearTarget = 1;
let singleSolverMode = true;
let playMode = 'solo'; // 'solo' | 'vs-online' | 'vs-local'
let localTurn = 1;
let currentSeed = null;
let currentMatchId = null;

let currentRoomId = null;
let unsubscribeRoom = null;
let roomState = null;
let playersMap = {};
let seenSolveEventIds = new Set();
let seenWrongEventIds = new Set();

let timerStart = 0;
let timerId = null;
let isBusy = false;
let isGameEnded = false;

function getMyPlayerId() {
    let id = sessionStorage.getItem('myPlayerId');
    if (!id) {
        id = Math.random().toString(36).substring(7);
        sessionStorage.setItem('myPlayerId', id);
    }
    return id;
}

function getColorForPlayer(playerId) {
    let hash = 0;
    for (let i = 0; i < playerId.length; i++) hash = (hash * 31 + playerId.charCodeAt(i)) >>> 0;
    return PLAYER_COLORS[hash % PLAYER_COLORS.length];
}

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

function getTargetClearCount() {
    return nClearEnabled ? Math.max(1, nClearTarget) : puzzles.length;
}

function getMySolvedCount() {
    const myId = getMyPlayerId();
    return puzzles.filter(p => p.solvers.some(s => s.playerId === myId)).length;
}

function renderPlayersBar() {
    const bar = document.getElementById('players-bar');
    if (playMode === 'solo') {
        const myId = getMyPlayerId();
        const c = getColorForPlayer(myId);
        bar.innerHTML = `<div class="player-chip" style="--p-color:${c}"><span class="player-dot"></span>自分 (${getMySolvedCount()}/${puzzles.length})</div>`;
        return;
    }
    if (playMode === 'vs-local') {
        const c1 = getColorForPlayer('P1');
        const c2 = getColorForPlayer('P2');
        bar.innerHTML = `
            <div class="player-chip" style="--p-color:${c1}"><span class="player-dot"></span>P1 ${localTurn === 1 ? '(手番)' : ''}</div>
            <div class="player-chip" style="--p-color:${c2}"><span class="player-dot"></span>P2 ${localTurn === 2 ? '(手番)' : ''}</div>
        `;
        return;
    }
    const entries = Object.entries(playersMap);
    bar.innerHTML = entries.map(([pid, p]) => {
        const c = p.color || getColorForPlayer(pid);
        const status = p.gaveUp ? 'ギブアップ' : `${p.solvedCount || 0}問`;
        return `<div class="player-chip" style="--p-color:${c}"><span class="player-dot"></span>${p.name || pid} (${status})</div>`;
    }).join('');
}

function buildMultiBorderStyle(solvers) {
    if (!solvers || solvers.length === 0) return '';
    const shadows = solvers.map((s, idx) => `0 0 0 ${(idx + 1) * 3}px ${s.color}`);
    return `box-shadow: ${shadows.join(', ')}; border-color: ${solvers[0].color};`;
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
        const hasSolvers = p.solvers.length > 0;
        card.className = 'puzzle-card' + (hasSolvers ? ' solved' : '');
        card.id = `puzzle-card-${idx}`;
        if (hasSolvers) card.setAttribute('style', buildMultiBorderStyle(p.solvers));
        const center = p.solvedImg ? `<img src="${p.solvedImg}" alt="${p.answer}">` : '';
        card.innerHTML = buildGridHTML(p, center).replace(
            'class="center-cell"',
            `class="center-cell" id="center-cell-${idx}"`
        );
        area.appendChild(card);
    });
    updateProgress();
}

function updateProgress() {
    const mySolved = getMySolvedCount();
    const target = getTargetClearCount();
    document.getElementById('progress').textContent = `${mySolved} / ${target}`;
    renderPlayersBar();
}

// 誤答は最新1件のみ表示
function addWrongThumbnail(dataUrl, color) {
    const list = document.getElementById('wrong-tray-list');
    list.innerHTML = `<div class="wrong-thumb" style="--p-color:${color || '#ff6b6b'}"><img src="${dataUrl}" alt="誤答"></div>`;
}

// =========================================
// 4. オンライン作成/参加・退出時ルーム削除
// =========================================
async function cleanupAndLeaveRoom() {
    if (unsubscribeRoom) {
        unsubscribeRoom();
        unsubscribeRoom = null;
    }
    const roomId = currentRoomId;
    currentRoomId = null;
    if (!roomId) return;

    const myId = getMyPlayerId();
    const myPlayerRef = ref(db, `rooms/${GAME_NAME}/${roomId}/players/${myId}`);
    try { await onDisconnect(myPlayerRef).cancel(); } catch (_) {}
    await remove(myPlayerRef);

    const playersSnap = await get(ref(db, `rooms/${GAME_NAME}/${roomId}/players`));
    if (!playersSnap.exists()) {
        await remove(ref(db, `rooms/${GAME_NAME}/${roomId}`));
    }
}

async function createOrJoinRoom() {
    const codeInput = document.getElementById('room-code');
    const roomId = (codeInput.value.trim() || Math.random().toString(36).slice(2, 8)).toUpperCase();
    codeInput.value = roomId;

    playMode = 'vs-online';
    document.getElementById('mode-badge').textContent = 'VS ONLINE';

    const myId = getMyPlayerId();
    const myName = (document.getElementById('player-name').value || 'プレイヤー').trim();
    const myColor = getColorForPlayer(myId);

    const roomRef = ref(db, `rooms/${GAME_NAME}/${roomId}`);
    const stateRef = ref(db, `rooms/${GAME_NAME}/${roomId}/state`);
    const snap = await get(stateRef);

    if (!snap.exists()) {
        const count = Math.max(1, parseInt(document.getElementById('question-count').value, 10) || 3);
        const nClear = document.getElementById('n-clear-toggle').checked;
        const target = Math.max(1, parseInt(document.getElementById('n-clear-target').value, 10) || 1);
        const single = document.getElementById('single-solver-toggle').checked;
        const seed = Math.floor(Math.random() * 1e9);
        const matchId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

        await set(stateRef, {
            status: 'waiting',
            hostId: myId,
            matchId,
            seed,
            count,
            nClearEnabled: nClear,
            nClearTarget: target,
            singleSolverMode: single,
            createdAt: Date.now()
        });
        document.getElementById('room-status').textContent = `部屋「${roomId}」を作成しました`;
    } else {
        document.getElementById('room-status').textContent = `部屋「${roomId}」に参加しました`;
    }

    const myPlayerRef = ref(db, `rooms/${GAME_NAME}/${roomId}/players/${myId}`);
    await set(myPlayerRef, {
        name: myName,
        color: myColor,
        solvedCount: 0,
        finished: false,
        gaveUp: false,
        timeMs: 0,
        joinedAt: Date.now()
    });

    // 切断時に自分を削除し、誰もいなくなったら部屋を削除
    try {
        await onDisconnect(myPlayerRef).remove();
        await onDisconnect(roomRef).remove(); // ※クライアント側判定と併用
    } catch (_) {}

    currentRoomId = roomId;
    subscribeOnlineRoom(roomId);

    document.getElementById('start-screen').classList.add('hidden');
    document.getElementById('waiting-screen').classList.remove('hidden');
    document.getElementById('waiting-room-label').textContent = `合言葉: ${roomId}`;
}

function subscribeOnlineRoom(roomId) {
    if (unsubscribeRoom) unsubscribeRoom();
    const myId = getMyPlayerId();

    unsubscribeRoom = onValue(ref(db, `rooms/${GAME_NAME}/${roomId}`), async (snap) => {
        const val = snap.val();
        if (!val) return;
        roomState = val.state || {};
        playersMap = val.players || {};

        // 誰もいなくなったらルームを削除
        if (Object.keys(playersMap).length === 0) {
            await remove(ref(db, `rooms/${GAME_NAME}/${roomId}`));
            return;
        }

        const waitList = document.getElementById('waiting-players');
        waitList.innerHTML = Object.entries(playersMap).map(([pid, p]) => {
            const hostTag = pid === roomState.hostId ? ' [HOST]' : '';
            return `<div class="waiting-player-card" style="--p-color:${p.color || getColorForPlayer(pid)}"><span>${p.name || pid}${hostTag}</span><span>準備OK</span></div>`;
        }).join('');

        const isHost = roomState.hostId === myId;
        document.getElementById('host-start-btn').classList.toggle('hidden', !isHost);
        document.getElementById('waiting-hint').textContent = isHost
            ? 'あなたがホストです。「ゲーム開始」を押してください。'
            : 'ホストが開始するのを待っています...';

        renderPlayersBar();

        // 新しいmatchIdが来たらゲーム開始/再戦
        if (roomState.status === 'playing' && roomState.matchId && roomState.matchId !== currentMatchId) {
            currentMatchId = roomState.matchId;
            questionCount = Math.max(1, roomState.count || 3);
            currentSeed = roomState.seed;
            nClearEnabled = !!roomState.nClearEnabled;
            nClearTarget = roomState.nClearTarget || 1;
            singleSolverMode = roomState.singleSolverMode !== false;

            seenSolveEventIds.clear();
            seenWrongEventIds.clear();
            document.getElementById('wrong-tray-list').innerHTML = '';

            puzzles = generatePuzzlesByCount(questionCount, currentSeed);
            renderPuzzles();
            clearCanvas();
            isBusy = false;
            isGameEnded = false;

            document.getElementById('waiting-screen').classList.add('hidden');
            document.getElementById('clear-screen').classList.add('hidden');
            document.getElementById('giveup-btn').classList.remove('hidden');
            startTimer();
        }

        // 正解イベントの全員演出同期
        if (val.events?.solves) {
            for (const [evId, ev] of Object.entries(val.events.solves)) {
                if (ev.matchId && ev.matchId !== currentMatchId) continue;
                if (seenSolveEventIds.has(evId)) continue;
                seenSolveEventIds.add(evId);
                if (!puzzles[ev.puzzleIdx]) continue;
                const already = puzzles[ev.puzzleIdx].solvers.some(s => s.playerId === ev.playerId);
                if (!already) {
                    puzzles[ev.puzzleIdx].solvers.push({
                        playerId: ev.playerId,
                        name: ev.name,
                        color: ev.color,
                        img: ev.img,
                        timeMs: ev.timeMs
                    });
                    if (!puzzles[ev.puzzleIdx].solvedImg) puzzles[ev.puzzleIdx].solvedImg = ev.img;
                    playCorrectSound();
                    await animateHandwritingToCell(ev.puzzleIdx, ev.img, ev.color);
                    renderPuzzles();
                }
            }
        }

        // 誤答イベント同期（最新1件表示）
        if (val.events?.wrongs) {
            const entries = Object.entries(val.events.wrongs)
                .filter(([, ev]) => !ev.matchId || ev.matchId === currentMatchId)
                .sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
            for (const [evId, ev] of entries) {
                if (seenWrongEventIds.has(evId)) continue;
                seenWrongEventIds.add(evId);
                addWrongThumbnail(ev.img, ev.color);
            }
        }

        // 終了同期
        if (roomState.status === 'finished' && !isGameEnded) {
            finishGame(roomState.winnerId || null, roomState.reason || 'clear');
        }
    });
}

function generatePuzzlesByCount(n, seed) {
    const rng = mulberry32(seed);
    const list = [];
    const used = new Set();
    for (let i = 0; i < n; i++) {
        const p = generateOnePuzzle(used, rng);
        if (!p) break;
        used.add(p.answer);
        list.push(p);
    }
    return list;
}

function startSoloOrLocalGame() {
    playMode = document.getElementById('play-mode').value;
    if (playMode === 'vs-online') {
        createOrJoinRoom();
        return;
    }

    questionCount = Math.max(1, parseInt(document.getElementById('question-count').value, 10) || 1);
    nClearEnabled = document.getElementById('n-clear-toggle').checked;
    nClearTarget = Math.max(1, parseInt(document.getElementById('n-clear-target').value, 10) || 1);
    singleSolverMode = document.getElementById('single-solver-toggle').checked;

    document.getElementById('mode-badge').textContent = playMode === 'solo' ? 'SOLO' : 'VS 2P';
    document.getElementById('wrong-tray-list').innerHTML = '';

    ensureAudio();
    playStartSound();

    localTurn = 1;
    currentSeed = Math.floor(Math.random() * 1e9);
    puzzles = generatePuzzlesByCount(questionCount, currentSeed);
    renderPuzzles();
    clearCanvas();
    isBusy = false;
    isGameEnded = false;

    document.getElementById('start-screen').classList.add('hidden');
    document.getElementById('clear-screen').classList.add('hidden');
    document.getElementById('giveup-btn').classList.remove('hidden');
    startTimer();
}

async function hostStartOnlineGame() {
    if (!currentRoomId) return;
    ensureAudio();
    playStartSound();

    const count = Math.max(1, parseInt(document.getElementById('question-count').value, 10) || 3);
    const nClear = document.getElementById('n-clear-toggle').checked;
    const target = Math.max(1, parseInt(document.getElementById('n-clear-target').value, 10) || 1);
    const single = document.getElementById('single-solver-toggle').checked;
    const seed = Math.floor(Math.random() * 1e9);
    const matchId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

    // 過去イベントとプレイヤー成績をリセット
    await remove(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/events`));
    for (const pid of Object.keys(playersMap)) {
        await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/players/${pid}/solvedCount`), 0);
        await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/players/${pid}/finished`), false);
        await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/players/${pid}/gaveUp`), false);
        await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/players/${pid}/timeMs`), 0);
    }

    await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/state`), {
        ...roomState,
        status: 'playing',
        matchId,
        seed,
        count,
        nClearEnabled: nClear,
        nClearTarget: target,
        singleSolverMode: single,
        winnerId: null,
        reason: null,
        startedAt: Date.now()
    });
}

async function finishGame(winnerId = null, reason = 'clear') {
    if (isGameEnded) return;
    isGameEnded = true;
    const elapsed = stopTimer();
    document.getElementById('giveup-btn').classList.add('hidden');

    const banner = document.getElementById('vs-result-banner');
    banner.classList.add('hidden');

    if (playMode === 'vs-online') {
        banner.classList.remove('hidden');
        const myId = getMyPlayerId();
        if (reason === 'giveup') {
            banner.textContent = winnerId === myId ? '相手のギブアップにより勝利！' : 'ギブアップ（敗北）';
        } else if (nClearEnabled) {
            const wName = playersMap[winnerId]?.name || '誰か';
            banner.textContent = winnerId === myId ? 'あなたの勝利！' : `${wName} の勝利！`;
        } else {
            const ranked = Object.entries(playersMap)
                .map(([pid, p]) => ({ pid, name: p.name || pid, count: p.solvedCount || 0, timeMs: p.timeMs || Infinity }))
                .sort((a, b) => (b.count - a.count) || (a.timeMs - b.timeMs));
            const top = ranked[0];
            banner.textContent = top
                ? (top.pid === myId ? `あなたの勝利！（${top.count}問正解）` : `${top.name} の勝利！（${top.count}問正解）`)
                : '終了';
        }
    } else if (playMode === 'vs-local') {
        const c1 = puzzles.filter(p => p.solvers.some(s => s.playerId === 'P1')).length;
        const c2 = puzzles.filter(p => p.solvers.some(s => s.playerId === 'P2')).length;
        banner.classList.remove('hidden');
        if (reason === 'giveup') banner.textContent = `P${localTurn} がギブアップ（P${localTurn === 1 ? 2 : 1} の勝利）`;
        else if (c1 > c2) banner.textContent = `P1 の勝利！（${c1}問 vs ${c2}問）`;
        else if (c2 > c1) banner.textContent = `P2 の勝利！（${c2}問 vs ${c1}問）`;
        else banner.textContent = `引き分け！（${c1}問 vs ${c2}問）`;
    } else if (reason === 'giveup') {
        banner.classList.remove('hidden');
        banner.textContent = 'ギブアップ（敗北）';
    }

    document.getElementById('clear-badge').textContent = reason === 'giveup' ? 'DEFEAT' : 'CLEAR!';
    document.getElementById('clear-time').textContent = formatTime(elapsed);

    const grid = document.getElementById('clear-puzzles');
    grid.innerHTML = puzzles.map((p) => {
        const center = p.solvedImg
            ? `<img src="${p.solvedImg}" alt="${p.answer}">`
            : `<span>${p.answer}</span>`;
        const style = p.solvers.length ? `style="${buildMultiBorderStyle(p.solvers)}"` : '';
        return `<div class="puzzle-card solved" ${style}>${buildGridHTML(p, center)}</div>`;
    }).join('');

    playAllClearSound();
    document.getElementById('clear-screen').classList.remove('hidden');
}

async function handleGiveUp() {
    if (isGameEnded) return;
    if (playMode === 'vs-online' && currentRoomId) {
        const myId = getMyPlayerId();
        const oppId = Object.keys(playersMap).find(id => id !== myId) || null;
        await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/players/${myId}/gaveUp`), true);
        await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/state`), {
            ...roomState,
            status: 'finished',
            reason: 'giveup',
            winnerId: oppId
        });
    } else {
        finishGame(null, 'giveup');
    }
}

async function handleRematch() {
    if (playMode === 'vs-online' && currentRoomId) {
        const myId = getMyPlayerId();
        if (roomState?.hostId !== myId) {
            alert('再戦の開始はホストが行います。待機場に戻ります。');
            document.getElementById('clear-screen').classList.add('hidden');
            document.getElementById('waiting-screen').classList.remove('hidden');
            return;
        }
        await hostStartOnlineGame();
    } else {
        startSoloOrLocalGame();
    }
}

// =========================================
// 5. 演出
// =========================================
function spawnParticles(cx, cy, color = '#ffe28a') {
    const fxLayer = document.getElementById('fx-layer');
    const colors = [color, '#ffffff', '#ffe28a'];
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

function animateHandwritingToCell(puzzleIdx, dataUrl, color = '#7ee29a') {
    return new Promise((resolve) => {
        const canvasEl = document.getElementById('hw-canvas');
        const targetCell = document.getElementById(`center-cell-${puzzleIdx}`);
        const card = document.getElementById(`puzzle-card-${puzzleIdx}`);
        if (!targetCell || !card) return resolve();

        const fromRect = canvasEl.getBoundingClientRect();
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
            card.style.borderColor = color;
            spawnParticles(toRect.left + toRect.width / 2, toRect.top + toRect.height / 2, color);
            setTimeout(resolve, 520);
        }, 560);
    });
}

// =========================================
// 6. 手書きキャンバス & 確定ボタン認識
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
    if (isBusy || isGameEnded) return;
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
    if (isBusy || isGameEnded || strokes.length === 0) return;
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
    const actorId = playMode === 'vs-local' ? `P${localTurn}` : getMyPlayerId();
    const actorName = playMode === 'vs-local' ? `P${localTurn}` : (document.getElementById('player-name').value || '自分').trim();
    const actorColor = getColorForPlayer(actorId);

    const hitIdx = puzzles.findIndex((p) => {
        if (!top4.includes(p.answer)) return false;
        if (playMode !== 'solo' && singleSolverMode && p.solvers.length > 0) return false;
        if (p.solvers.some(s => s.playerId === actorId)) return false;
        return true;
    });

    const hitChar = hitIdx !== -1 ? puzzles[hitIdx].answer : null;
    document.getElementById('candidates').innerHTML = top4
        .map(ch => `<div class="cand-chip${ch === hitChar ? ' hit' : ''}">${ch}</div>`)
        .join('');

    const dataUrl = canvas.toDataURL('image/png');

    if (hitIdx !== -1) {
        statusEl.textContent = '';
        const elapsed = performance.now() - timerStart;
        puzzles[hitIdx].solvers.push({ playerId: actorId, name: actorName, color: actorColor, img: dataUrl, timeMs: elapsed });
        if (!puzzles[hitIdx].solvedImg) puzzles[hitIdx].solvedImg = dataUrl;
        updateProgress();
        playCorrectSound();

        if (playMode === 'vs-online' && currentRoomId) {
            const evRef = push(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/events/solves`));
            seenSolveEventIds.add(evRef.key);
            await set(evRef, {
                matchId: currentMatchId,
                puzzleIdx: hitIdx,
                playerId: actorId,
                name: actorName,
                color: actorColor,
                img: dataUrl,
                timeMs: elapsed
            });
            const mySolved = getMySolvedCount();
            await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/players/${actorId}/solvedCount`), mySolved);
            await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/players/${actorId}/timeMs`), elapsed);
        }

        await animateHandwritingToCell(hitIdx, dataUrl, actorColor);
        renderPuzzles();

        const target = getTargetClearCount();
        const mySolved = getMySolvedCount();
        const allSolved = puzzles.every(p => p.solvers.length > 0);
        const reachedTarget = nClearEnabled ? mySolved >= target : allSolved;

        if (reachedTarget || (playMode !== 'solo' && singleSolverMode && allSolved)) {
            if (playMode === 'vs-online' && currentRoomId) {
                await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/players/${actorId}/finished`), true);
                await set(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/state`), {
                    ...roomState,
                    status: 'finished',
                    reason: 'clear',
                    winnerId: actorId
                });
            }
            await new Promise(r => setTimeout(r, 260));
            finishGame(actorId, 'clear');
            confirmBtn.disabled = false;
            isBusy = false;
            return;
        }

        if (playMode === 'vs-local') {
            localTurn = localTurn === 1 ? 2 : 1;
            renderPlayersBar();
        }
        clearCanvas();
    } else {
        playMissSound();
        statusEl.textContent = '不一致（再挑戦）';
        addWrongThumbnail(dataUrl, actorColor);

        if (playMode === 'vs-online' && currentRoomId) {
            const evRef = push(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/events/wrongs`));
            seenWrongEventIds.add(evRef.key);
            await set(evRef, { matchId: currentMatchId, playerId: actorId, color: actorColor, img: dataUrl, at: Date.now() });
        }
    }

    confirmBtn.disabled = false;
    isBusy = false;
}

// =========================================
// 7. イベント登録
// =========================================
document.getElementById('play-mode').addEventListener('change', (e) => {
    const isOnline = e.target.value === 'vs-online';
    playMode = e.target.value;
    document.getElementById('online-room-box').classList.toggle('hidden', !isOnline);
    document.getElementById('start-btn').classList.toggle('hidden', isOnline);
    renderPlayersBar();
});

document.getElementById('n-clear-toggle').addEventListener('change', (e) => {
    document.getElementById('n-clear-target-row').classList.toggle('hidden', !e.target.checked);
});

document.getElementById('create-room-btn').addEventListener('click', createOrJoinRoom);
document.getElementById('host-start-btn').addEventListener('click', hostStartOnlineGame);
document.getElementById('leave-room-btn').addEventListener('click', async () => {
    await cleanupAndLeaveRoom();
    puzzles = [];
    currentMatchId = null;
    document.getElementById('waiting-screen').classList.add('hidden');
    document.getElementById('start-screen').classList.remove('hidden');
});

document.getElementById('start-btn').addEventListener('click', startSoloOrLocalGame);
document.getElementById('giveup-btn').addEventListener('click', handleGiveUp);
document.getElementById('confirm-btn').addEventListener('click', confirmHandwriting);
document.getElementById('rematch-btn').addEventListener('click', handleRematch);
document.getElementById('retry-btn').addEventListener('click', async () => {
    if (playMode === 'vs-online') await cleanupAndLeaveRoom();
    puzzles = [];
    currentMatchId = null;
    isGameEnded = false;
    document.getElementById('clear-screen').classList.add('hidden');
    document.getElementById('start-screen').classList.remove('hidden');
});
document.getElementById('clear-btn').addEventListener('click', clearCanvas);
document.getElementById('undo-btn').addEventListener('click', () => {
    if (isBusy || isGameEnded || strokes.length === 0) return;
    strokes.pop();
    redraw();
});
document.getElementById('mute-btn').addEventListener('click', (e) => {
    isMuted = !isMuted;
    e.currentTarget.textContent = isMuted ? '🔇' : '🔊';
});

window.addEventListener('beforeunload', () => {
    if (playMode === 'vs-online' && currentRoomId) {
        const myId = getMyPlayerId();
        remove(ref(db, `rooms/${GAME_NAME}/${currentRoomId}/players/${myId}`));
    }
});

document.getElementById('n-clear-target-row').classList.add('hidden');
setupCanvas();
renderPlayersBar();
loadJukugoCSV();

const initialRoom = new URLSearchParams(location.search).get('room');
if (initialRoom) {
    playMode = 'vs-online';
    document.getElementById('play-mode').value = 'vs-online';
    document.getElementById('online-room-box').classList.remove('hidden');
    document.getElementById('start-btn').classList.add('hidden');
    document.getElementById('room-code').value = initialRoom.toUpperCase();
    createOrJoinRoom();
}
