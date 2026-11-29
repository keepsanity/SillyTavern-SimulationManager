/** Preserve indexed storage, including legacy translation caches. */
function removeIndexed(map, index) {
    const next = {};
    for (const [key, value] of Object.entries(map)) {
        const n = Number(key);
        if (n === index) continue;
        next[Number.isInteger(n) && n > index ? String(n - 1) : key] = value;
    }
    return next;
}

export function deleteResponse(sim, index) {
    if (!Number.isInteger(index) || index < 0 || index >= sim.responses.length) return;
    sim.responses.splice(index, 1);
    for (const field of ['continuations', 'continuationDirections', 'continuationKinds', 'partVariants', 'responseAnchors', 'translations', 'partTranslations']) {
        if (sim[field]) sim[field] = removeIndexed(sim[field], index);
    }
    sim.currentIndex = Math.max(0, Math.min(index, sim.responses.length - 1));
}

export function deleteContinuation(sim, responseIndex, partIndex) {
    const key = String(responseIndex);
    const parts = sim.continuations?.[key];
    if (!Number.isInteger(partIndex) || partIndex < 1 || !parts || partIndex > parts.length) return;
    const directions = getContinuationDirections(sim, responseIndex);
    const kinds = getContinuationKinds(sim, responseIndex);
    const variants = getPartVariants(sim, responseIndex);
    parts.splice(partIndex - 1, 1);
    directions.splice(partIndex - 1, 1);
    kinds.splice(partIndex - 1, 1);
    variants.splice(partIndex - 1, 1);
    setContinuationDirections(sim, responseIndex, directions);
    setContinuationKinds(sim, responseIndex, kinds);
    setPartVariants(sim, responseIndex, variants);
    if (sim.partTranslations?.[key]) sim.partTranslations[key] = removeIndexed(sim.partTranslations[key], partIndex);
    if (sim.translations) delete sim.translations[key];
}

/**
 * Keep the original either way: revising the first response adds a response,
 * revising a continuation adds a version of that part.
 * @returns {number} the response index now holding the revision
 */
export function appendPartRevision(sim, responseIndex, partIndex, text) {
    const oldKey = String(responseIndex);
    const parts = [...(sim.continuations?.[oldKey] || [])];
    const directions = getContinuationDirections(sim, responseIndex);
    if (!sim.responses[responseIndex] || partIndex < 0 || partIndex > parts.length) throw new Error('수정할 파트가 없습니다.');
    if (partIndex > 0) {
        appendPartVariant(sim, responseIndex, partIndex, text, directions[partIndex - 1]);
        return responseIndex;
    }
    const variants = JSON.parse(JSON.stringify(getPartVariants(sim, responseIndex)));
    const kinds = getContinuationKinds(sim, responseIndex);
    const next = sim.responses.length;
    sim.responses.push(text);
    if (parts.length) {
        sim.continuations ||= {};
        sim.continuations[String(next)] = parts;
    }
    setContinuationDirections(sim, next, directions);
    setContinuationKinds(sim, next, kinds);
    setPartVariants(sim, next, variants);
    setResponseAnchor(sim, next, sim.responseAnchors?.[oldKey]);
    const translations = { ...(sim.partTranslations?.[oldKey] || {}) };
    delete translations['0'];
    if (Object.keys(translations).length) {
        sim.partTranslations ||= {};
        sim.partTranslations[String(next)] = translations;
    }
    sim.currentIndex = next;
    return next;
}

/** Directions are stored parallel to continuations; '' means a plain continue. */
export function getContinuationDirections(sim, responseIndex) {
    const key = String(responseIndex);
    const count = sim.continuations?.[key]?.length || 0;
    const stored = sim.continuationDirections?.[key] || [];
    return Array.from({ length: count }, (_, i) => stored[i] || '');
}

function setContinuationDirections(sim, responseIndex, directions) {
    const key = String(responseIndex);
    if (directions.some(Boolean)) {
        sim.continuationDirections ||= {};
        sim.continuationDirections[key] = directions;
    } else if (sim.continuationDirections) {
        delete sim.continuationDirections[key];
    }
}

/**
 * Kinds are stored parallel to continuations. '' is a continuation (its direction, if any, is a steering note);
 * 'talk' is a conversation turn (its direction is what the user said in the scene).
 */
export function getContinuationKinds(sim, responseIndex) {
    const key = String(responseIndex);
    const count = sim.continuations?.[key]?.length || 0;
    const stored = sim.continuationKinds?.[key] || [];
    return Array.from({ length: count }, (_, i) => stored[i] || '');
}

function setContinuationKinds(sim, responseIndex, kinds) {
    const key = String(responseIndex);
    if (kinds.some(Boolean)) {
        sim.continuationKinds ||= {};
        sim.continuationKinds[key] = kinds;
    } else if (sim.continuationKinds) {
        delete sim.continuationKinds[key];
    }
}

export function isTalkPart(sim, responseIndex, partIndex) {
    return partIndex > 0 && getContinuationKinds(sim, responseIndex)[partIndex - 1] === 'talk';
}

/**
 * The response as alternating turns. Plain continuations extend the assistant turn before them;
 * a talk part contributes the user's input and then a new assistant turn.
 * @param {number} [partCount] how many continuation parts to include (default: all)
 * @returns {Array<{role: 'assistant'|'user', text: string}>}
 */
export function buildTurns(sim, responseIndex, partCount = Infinity) {
    const key = String(responseIndex);
    const parts = (sim.continuations?.[key] || []).slice(0, partCount);
    const kinds = getContinuationKinds(sim, responseIndex);
    const directions = getContinuationDirections(sim, responseIndex);
    const join = (text, part) => (!text ? part : text + (/\s$/.test(text) || /^\s/.test(part) ? '' : '\n\n') + part);
    const turns = [{ role: 'assistant', text: sim.responses?.[responseIndex] || '' }];
    parts.forEach((part, i) => {
        if (kinds[i] === 'talk') {
            turns.push({ role: 'user', text: directions[i] || '' }, { role: 'assistant', text: part || '' });
        } else if (part) {
            const last = turns[turns.length - 1];
            last.text = join(last.text, part);
        }
    });
    return turns;
}

/** A view of the sim holding only the first `partCount` continuation parts of one response. */
export function sliceParts(sim, responseIndex, partCount) {
    const key = String(responseIndex);
    return {
        userAlias: sim.userAlias,
        responses: sim.responses,
        continuations: { [key]: (sim.continuations?.[key] || []).slice(0, partCount) },
        continuationDirections: { [key]: getContinuationDirections(sim, responseIndex).slice(0, partCount) },
        continuationKinds: { [key]: getContinuationKinds(sim, responseIndex).slice(0, partCount) },
    };
}

export function appendContinuation(sim, responseIndex, text, direction = '', kind = '') {
    const key = String(responseIndex);
    const directions = getContinuationDirections(sim, responseIndex);
    const kinds = getContinuationKinds(sim, responseIndex);
    sim.continuations ||= {};
    if (!Array.isArray(sim.continuations[key])) sim.continuations[key] = [];
    sim.continuations[key].push(text);
    setContinuationDirections(sim, responseIndex, [...directions, direction]);
    setContinuationKinds(sim, responseIndex, [...kinds, kind]);
    if (sim.translations) delete sim.translations[key];
}

/**
 * Lay a run of chat messages into a sim as they were: user messages before the first reply become the request,
 * the first reply the response, and every later exchange a talk turn (a reply with no user message before it
 * extends the response). Empty messages are skipped.
 * @param {Array<{mes?: string, is_user?: boolean}>} messages
 * @returns {boolean} false when the run holds no reply to build on
 */
export function fillSimFromMessages(sim, messages) {
    const list = (messages || []).filter(m => String(m?.mes ?? '').trim());
    const firstReply = list.findIndex(m => !m.is_user);
    if (firstReply === -1) return false;
    const joined = items => items.map(m => m.mes).join('\n\n');
    sim.promptText = joined(list.slice(0, firstReply));
    sim.responses = [list[firstReply].mes];
    sim.currentIndex = 0;
    let said = [];
    for (const message of list.slice(firstReply + 1)) {
        if (message.is_user) { said.push(message); continue; }
        if (said.length) appendContinuation(sim, 0, message.mes, joined(said), 'talk');
        else appendContinuation(sim, 0, message.mes);
        said = [];
    }
    // 답 없이 끝난 유저 메시지도 버리지 않는다
    if (said.length) appendContinuation(sim, 0, '', joined(said), 'talk');
    return true;
}

/** Variants of each continuation part, parallel to continuations: { texts, directions, current } or empty. */
function getPartVariants(sim, responseIndex) {
    const key = String(responseIndex);
    const count = sim.continuations?.[key]?.length || 0;
    const stored = sim.partVariants?.[key] || [];
    return Array.from({ length: count }, (_, i) => stored[i] || null);
}

function setPartVariants(sim, responseIndex, variants) {
    const key = String(responseIndex);
    if (variants.some(Boolean)) {
        sim.partVariants ||= {};
        sim.partVariants[key] = variants;
    } else if (sim.partVariants) {
        delete sim.partVariants[key];
    }
}

/** @returns {{count: number, current: number}} how many versions a continuation part has */
export function getPartVariantInfo(sim, responseIndex, partIndex) {
    const variant = getPartVariants(sim, responseIndex)[partIndex - 1];
    return variant ? { count: variant.texts.length, current: variant.current } : { count: 1, current: 0 };
}

function showPartVariant(sim, responseIndex, partIndex, variant) {
    const key = String(responseIndex);
    sim.continuations[key][partIndex - 1] = variant.texts[variant.current];
    const directions = getContinuationDirections(sim, responseIndex);
    directions[partIndex - 1] = variant.directions[variant.current] || '';
    setContinuationDirections(sim, responseIndex, directions);
    if (sim.partTranslations?.[key]) delete sim.partTranslations[key][String(partIndex)];
    if (sim.translations) delete sim.translations[key];
}

/** Add another version of a continuation part and show it; earlier versions stay browsable. */
function appendPartVariant(sim, responseIndex, partIndex, text, direction = '') {
    const key = String(responseIndex);
    const variants = getPartVariants(sim, responseIndex);
    const variant = variants[partIndex - 1] || {
        texts: [sim.continuations[key][partIndex - 1]],
        directions: [getContinuationDirections(sim, responseIndex)[partIndex - 1]],
        current: 0,
    };
    variant.texts.push(text);
    variant.directions.push(direction);
    variant.current = variant.texts.length - 1;
    variants[partIndex - 1] = variant;
    setPartVariants(sim, responseIndex, variants);
    showPartVariant(sim, responseIndex, partIndex, variant);
}

export function appendContinuationRegeneration(sim, responseIndex, text, direction = '') {
    const count = sim.continuations?.[String(responseIndex)]?.length || 0;
    if (!count) throw new Error('재생성할 이어쓰기 파트가 없습니다.');
    appendPartVariant(sim, responseIndex, count, text, direction);
}

export function selectPartVariant(sim, responseIndex, partIndex, variantIndex) {
    const variant = getPartVariants(sim, responseIndex)[partIndex - 1];
    if (!variant || variantIndex < 0 || variantIndex >= variant.texts.length) return;
    variant.current = variantIndex;
    showPartVariant(sim, responseIndex, partIndex, variant);
}

const anchorSnippet = text => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

/** Where the chat stood when a response was made: its last message at that moment. */
export function makeChatAnchor(chat, index = chat.length - 1) {
    const message = chat?.[index];
    if (!message) return null;
    return {
        index,
        name: message.name || '',
        sendDate: message.send_date ? String(message.send_date) : '',
        snippet: anchorSnippet(message.mes),
    };
}

export function setResponseAnchor(sim, responseIndex, anchor) {
    if (!anchor) return;
    sim.responseAnchors ||= {};
    sim.responseAnchors[String(responseIndex)] = { ...anchor };
}

/**
 * Find the anchored message again after deletions or insertions shifted indices.
 * @returns {{index: number, moved: boolean}|null} null when the message is gone
 */
export function resolveChatAnchor(chat, anchor) {
    if (!anchor || !Array.isArray(chat)) return null;
    const score = message => {
        if (!message) return 0;
        const sameDate = !!anchor.sendDate && String(message.send_date ?? '') === anchor.sendDate && (message.name || '') === anchor.name;
        const sameText = !!anchor.snippet && anchorSnippet(message.mes) === anchor.snippet;
        return (sameDate ? 2 : 0) + (sameText ? 1 : 0);
    };
    let best = -1;
    let bestScore = 0;
    for (let i = 0; i < chat.length; i++) {
        const s = score(chat[i]);
        if (s > bestScore || (s && s === bestScore && Math.abs(i - anchor.index) < Math.abs(best - anchor.index))) {
            best = i;
            bestScore = s;
        }
    }
    return best === -1 ? null : { index: best, moved: best !== anchor.index };
}
