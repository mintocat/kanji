import { JIS_COLORS, normalizeJisLabel } from './engine.js';
import { getTileHint } from './board-ui.js';

export function initHandwritingCanvas() {
    const hwCanvas = document.getElementById('hw-canvas');
    const hwCtx = hwCanvas.getContext('2d');
    let strokes = [], curStroke = null, drawing = false;
    hwCtx.lineWidth = 8; hwCtx.lineCap = 'round'; hwCtx.strokeStyle = '#2b1d10';

    hwCanvas.addEventListener('pointerdown', e => {
        hwCanvas.setPointerCapture(e.pointerId);
        const r = hwCanvas.getBoundingClientRect();
        drawing = true;
        curStroke = { x: [e.clientX - r.left], y: [e.clientY - r.top], t: [Date.now()] };
        strokes.push(curStroke);
    });
    hwCanvas.addEventListener('pointermove', e => {
        if (!drawing || !curStroke) return;
        const r = hwCanvas.getBoundingClientRect();
        curStroke.x.push(e.clientX - r.left); curStroke.y.push(e.clientY - r.top); curStroke.t.push(Date.now());
        hwCtx.clearRect(0, 0, hwCanvas.width, hwCanvas.height);
        strokes.forEach(s => {
            hwCtx.beginPath();
            s.x.forEach((px, i) => i ? hwCtx.lineTo(px, s.y[i]) : hwCtx.moveTo(px, s.y[i]));
            hwCtx.stroke();
        });
    });
    hwCanvas.addEventListener('pointerup', () => { drawing = false; curStroke = null; });
    document.getElementById('hw-clear-btn').addEventListener('click', () => {
        strokes = []; hwCtx.clearRect(0, 0, hwCanvas.width, hwCanvas.height);
    });
    return { canvas: hwCanvas, getStrokes: () => strokes };
}

export function renderCenterStageView({ roomState, players, tiles, uid, typing, stopState, myHintReveals, myLengthSample }) {
    const me = players[uid] || {};
    const stage = document.getElementById('center-stage');
    const diceWrap = document.getElementById('stage-dice-wrap');
    const kanjiWrap = document.getElementById('stage-kanji-wrap');
    const stopItemsEl = document.getElementById('stage-stop-items');
    const typingEl = document.getElementById('stage-typing');
    const ctrlWrap = document.getElementById('stage-answer-controls');
    const hwBox = document.getElementById('hw-box');
    const guideEl = document.getElementById('header-guide');

    if (roomState?.status !== 'playing' || roomState?.phase === 'moving' || roomState?.phase === 'happening') {
        stage.classList.add('hidden');
        if (roomState?.status === 'finished') guideEl.textContent = roomState.resultTitle || '終了';
        return;
    }

    const turnPid = roomState.turnPlayerId;
    const turnName = players[turnPid]?.name || '相手';
    const isMyTurn = turnPid === uid;

    diceWrap.classList.add('hidden');
    kanjiWrap.classList.add('hidden');
    stopItemsEl.classList.add('hidden');
    ctrlWrap.classList.add('hidden');
    hwBox.classList.add('hidden');
    typingEl.classList.add('hidden');

    if (roomState.phase === 'roll' || roomState.phase === 'rolling') {
        guideEl.textContent = roomState.phase === 'rolling'
            ? `${turnName} がサイコロを振っています…`
            : (isMyTurn ? 'サイコロを振ってください' : `${turnName} がサイコロを待っています`);
        if (!isMyTurn && roomState.phase === 'roll') { stage.classList.add('hidden'); return; }
        document.getElementById('stage-meta').textContent = `${turnName} の番（サイコロ）`;
        document.getElementById('stage-hint').textContent = '';
        diceWrap.classList.remove('hidden');
        stage.classList.remove('hidden');
        return;
    }

    if (roomState.phase === 'stop' && stopState?.active) {
        guideEl.textContent = isMyTurn ? `足止め解除：${stopState.k}問中1問答えてください` : `${turnName} が足止め解除中`;
        document.getElementById('stage-meta').textContent = `${turnName} の足止め解除（${stopState.k}種類）`;
        document.getElementById('stage-hint').textContent = '';
        stopItemsEl.innerHTML = (stopState.items || []).map(it =>
            `<div class="stop-card"><span class="jis" style="--c:${JIS_COLORS[String(it.jis)] || '#666'}">${it.jis}</span><div class="kanji">${it.kanji}</div></div>`
        ).join('');
        stopItemsEl.classList.remove('hidden');
    } else if (roomState.phase === 'answer' && roomState.pendingTileIdx != null && tiles[roomState.pendingTileIdx]) {
        const idx = roomState.pendingTileIdx;
        const t = tiles[idx], q = t.question || {};
        const jis = normalizeJisLabel(t.jisLabel ?? q.jisLabel, '外');
        const modeNote = q.readingMode === 'kun' ? '（訓読み指定）' : (q.readingMode === 'hyogai-kun' ? '（表外訓読み）' : '');
        const banner = roomState.happeningBanner ? `【${roomState.happeningBanner}】 ` : '';
        guideEl.textContent = isMyTurn ? `${idx}マス目の読みを入力してください` : `${turnName} が解答中`;
        document.getElementById('stage-meta').textContent = `${banner}${turnName} / ${idx}マス目${modeNote}`;
        document.getElementById('stage-hint').textContent = q.topNote || getTileHint(tiles, roomState, idx, myHintReveals, myLengthSample);
        const jisEl = document.getElementById('stage-jis');
        jisEl.textContent = jis;
        jisEl.style.setProperty('--c', JIS_COLORS[jis] || '#666');
        document.getElementById('stage-kanji').textContent = q.prompt || '？';
        kanjiWrap.classList.remove('hidden');
    } else {
        stage.classList.add('hidden');
        return;
    }

    if (isMyTurn) {
        ctrlWrap.classList.remove('hidden');
        document.getElementById('swap-btn').disabled = (me.coins ?? 0) < 1;
        document.getElementById('hint-card-btn').disabled = (me.hintCards ?? 0) < 1;
        document.getElementById('swap-card-btn').disabled = (me.swapCards ?? 0) < 1;
        if (roomState.phase === 'answer' && tiles[roomState.pendingTileIdx]?.question?.isHandwriting) {
            hwBox.classList.remove('hidden');
        }
    } else {
        const text = typing?.name === turnName ? (typing.text || '') : '';
        typingEl.textContent = `${turnName}：${text}`;
        typingEl.classList.remove('hidden');
    }
    stage.classList.remove('hidden');
}
