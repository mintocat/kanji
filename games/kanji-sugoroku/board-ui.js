import { JIS_COLORS, normalizeJisLabel, buildHintString } from './engine.js';

function getComplementaryColor(hex) {
    const clean = (hex || '#666666').replace('#', '');
    if (clean.length !== 6) return '#111111';
    const r = 255 - parseInt(clean.slice(0, 2), 16);
    const g = 255 - parseInt(clean.slice(2, 4), 16);
    const b = 255 - parseInt(clean.slice(4, 6), 16);
    return `rgb(${r}, ${g}, ${b})`;
}

function hexToRgba(hex, alpha = 0.22) {
    const clean = (hex || '#666666').replace('#', '');
    if (clean.length !== 6) return `rgba(102, 102, 102, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function getTileHint(tiles, roomState, tileIdx, myHintReveals, myLengthSample) {
    const t = tiles[tileIdx];
    if (!t) return '';
    const q = t.question || {};
    const misses = roomState?.missCounts?.[tileIdx] || 0;
    const manual = myHintReveals[`${tileIdx}_0`] || [];

    if (q.readingMode === 'hyogai-kun') {
        const suffix = q.okuriSuffix || '';
        const rawStem = q.answers?.[0] || '';
        const stemStr = suffix && rawStem.endsWith(suffix) ? rawStem.slice(0, -suffix.length) : rawStem;
        const stemLen = Math.max(1, Array.from(stemStr).length);

        const autoCount = misses >= 3 ? Math.floor(misses / 3) - 1 : 0;
        if (manual.length === 0 && autoCount <= 0) {
            return roomState?.showLength ? `${'⚫︎'.repeat(stemLen)}${suffix}` : '';
        }
        const indices = new Set(manual);
        for (let k = 0; k < Math.min(autoCount, stemLen); k++) indices.add(k);
        return buildHintString(stemStr, Array.from(indices), suffix);
    }

    if (manual.length > 0 || (roomState?.hintEnabled && misses >= 3)) {
        const ans = q.answers?.[0] || '';
        const ansLen = Array.from(ans).length;
        const autoRevealed = (roomState?.hintEnabled && misses >= 3) ? Math.floor(misses / 3) : 0;
        const indices = new Set(manual);
        for (let k = 0; k < Math.min(autoRevealed, ansLen); k++) indices.add(k);
        return buildHintString(ans, Array.from(indices));
    }

    if (roomState?.showLength) {
        const ansList = q.answers || [];
        if (!ansList.length) return '';
        const key = `${tileIdx}_${q.prompt}`;
        if (!myLengthSample[key]) myLengthSample[key] = ansList[Math.floor(Math.random() * ansList.length)];
        return '⚫︎'.repeat(Array.from(myLengthSample[key]).length);
    }
    return '';
}

export function formatFinishedReadingsHtml(q) {
    if (!q) return '...';
    if (q.readingMode === 'hyogai-kun' && Array.isArray(q.allHyogaiTokens) && q.allHyogaiTokens.length) {
        return q.allHyogaiTokens.map(tok => {
            const cls = tok === q.chosenToken ? 'ans-chosen' : 'ans-other';
            return `<span class="${cls}">${tok}</span>`;
        }).join(' / ');
    }
    return (q.answers || []).join('、') || '...';
}

export function openTileDetail(q) {
    document.getElementById('detail-title').textContent = `${q?.prompt || ''}（JIS: ${normalizeJisLabel(q?.jisLabel, '外')}）`;
    const readingsEl = document.getElementById('detail-readings');
    if (q?.readingMode === 'hyogai-kun') {
        readingsEl.innerHTML = `表外訓: ${formatFinishedReadingsHtml(q)} / 音読み: ${q?.on || '-'}`;
    } else {
        readingsEl.textContent = `音読み: ${q?.on || '-'} / 訓読み: ${q?.kun || (q?.answers || []).join('、')}`;
    }
    document.getElementById('detail-meaning').textContent = `意味: ${q?.meaning || '-'}`;
    document.getElementById('tile-detail-modal').classList.remove('hidden');
}

export function renderBoardView({ tiles, players, roomState, uid, colorOf, myHintReveals, myLengthSample }) {
    const me = players[uid];
    const planned = roomState?.plannedTarget;
    const isFinished = roomState?.status === 'finished';

    const boardItems = [];
    tiles.forEach((t, i) => {
        boardItems.push({ kind: 'tile', tile: t, idx: i });
        if (isFinished && Array.isArray(t.history) && t.history.length > 0) {
            t.history.forEach((hItem, hIdx) => {
                const isObj = typeof hItem === 'object' && hItem !== null;
                boardItems.push({
                    kind: 'history', tile: t, idx: i,
                    oldPrompt: isObj ? hItem.prompt : hItem,
                    oldQ: isObj ? hItem.question : t.question,
                    label: `${i}旧${hIdx + 1}`
                });
            });
        }
    });

    const boardEl = document.getElementById('board');
    boardEl.innerHTML = boardItems.map((item, pos) => {
        if (item.kind === 'history') {
            const q = item.oldQ || {};
            const jis = normalizeJisLabel(q.jisLabel ?? item.tile.jisLabel, '外');
            return `<div class="tile history-tile" data-hist-pos="${pos}">
                <span class="tile-num">${item.label}</span>
                <span class="tile-jis" style="--jis-color:${JIS_COLORS[jis] || '#666'}">${jis}</span>
                <div class="tile-kanji">${item.oldPrompt}</div>
                <div class="tile-ans-sub">${formatFinishedReadingsHtml(q)}</div>
            </div>`;
        }
        const t = item.tile, i = item.idx, q = t.question || {};
        const jisLabel = normalizeJisLabel(t.jisLabel ?? q.jisLabel, '外');
        const standing = Object.entries(players).filter(([, p]) => (p.pos ?? 0) === i);

        const tokens = standing.map(([pid, p]) => {
            const baseColor = p.color || colorOf(pid);
            const waveColor = getComplementaryColor(baseColor);
            return `<span class="token ${pid === uid ? 'me' : ''} ${roomState?.turnPlayerId === pid ? 'turn-wave' : ''}" style="--c:${baseColor};--wave-c:${waveColor}" title="${p.name}"></span>`;
        }).join('');

        let tileStyle = '';
        let hasPlayerClass = '';
        if (standing.length > 0) {
            hasPlayerClass = 'has-player';
            const primaryColor = standing[0][1].color || colorOf(standing[0][0]);
            tileStyle = `style="--hatch-c:${hexToRgba(primaryColor, 0.25)}"`;
        }

        const misses = roomState?.missCounts?.[i] || 0;
        const missHtml = misses > 0 ? `<span class="tile-miss-count">${misses}</span>` : '';

        const text = t.revealed || isFinished ? (q.prompt || '？') : '？';
        const hintTop = t.revealed ? (q.topNote || getTileHint(tiles, roomState, i, myHintReveals, myLengthSample)) : '';
        const subAns = isFinished ? `<div class="tile-ans-sub">${formatFinishedReadingsHtml(q)}</div>` : '';
        const cls = [
            'tile', hasPlayerClass, isFinished ? 'finished-clickable' : '',
            i === tiles.length - 1 ? 'goal' : '', t.isHappening ? 'happening' : '',
            planned === i ? 'planned-target' : '', (me?.pos ?? 0) === i ? 'my-pos' : ''
        ].filter(Boolean).join(' ');
        return `<div class="${cls}" data-idx="${i}" ${tileStyle}>
            <span class="tile-num">${i === 0 ? '0' : i}${t.isHappening ? '★' : ''}</span>
            <span class="tile-jis" style="--jis-color:${JIS_COLORS[jisLabel] || '#666'}">${jisLabel}</span>
            <div class="tile-hint-top">${hintTop}</div>
            <div class="tile-kanji">${text}</div>
            ${subAns}
            <div class="tile-tokens">${tokens}</div>
            ${missHtml}
        </div>`;
    }).join('');

    if (isFinished) {
        boardEl.querySelectorAll('.tile[data-idx]').forEach(el => {
            el.addEventListener('click', () => openTileDetail(tiles[Number(el.dataset.idx)].question || {}));
        });
        boardEl.querySelectorAll('.tile[data-hist-pos]').forEach(el => {
            const item = boardItems[Number(el.dataset.histPos)];
            el.addEventListener('click', () => openTileDetail(item?.oldQ || {}));
        });
    }
}
