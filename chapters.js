/**
 * 챕터: 같은 채팅방 안에서 시뮬을 묶는 칸막이.
 *
 * store 는 chat_metadata[EXTENSION_NAME] 그 자체다 ({ simulations, chapters?, activeChapterId? }).
 * 시뮬 배열은 평평하게 두고 sim.chapterId 로만 가른다. 메시지 범위는 따지지 않는다.
 * chapters 가 없는 방은 전부 '1챕터' 하나로 보이고, 챕터를 처음 추가할 때에야 저장된다.
 * 여기 함수들은 코어를 import 하지 않는다 (테스트에서 그대로 불러 쓴다).
 */

export const DEFAULT_CHAPTER_ID = 'chap_1';

const defaultChapter = () => ({ id: DEFAULT_CHAPTER_ID, name: '1챕터', createdAt: 0 });

function isChapter(c) {
    return !!c && typeof c === 'object' && typeof c.id === 'string' && c.id !== '';
}

/** 저장된 챕터 목록. 없으면 가상의 1챕터 하나. 항상 1개 이상. */
export function listChapters(store) {
    const stored = Array.isArray(store?.chapters) ? store.chapters.filter(isChapter) : [];
    return stored.length ? stored : [defaultChapter()];
}

export function hasStoredChapters(store) {
    return Array.isArray(store?.chapters) && store.chapters.some(isChapter);
}

/** 지금 보고 있고, 새 시뮬이 들어갈 챕터. 저장값이 없거나 사라졌으면 마지막 챕터. */
export function activeChapterId(store) {
    const chapters = listChapters(store);
    return chapters.some(c => c.id === store?.activeChapterId) ? store.activeChapterId : chapters[chapters.length - 1].id;
}

export function setActiveChapter(store, id) {
    if (listChapters(store).some(c => c.id === id)) store.activeChapterId = id;
}

/** 시뮬이 속한 챕터 id. chapterId 가 없거나 지워진 챕터면 첫 챕터. */
export function chapterIdOf(sim, chapters) {
    return chapters.some(c => c.id === sim?.chapterId) ? sim.chapterId : chapters[0].id;
}

export function simsInChapter(store, id) {
    const chapters = listChapters(store);
    return (store?.simulations || []).filter(sim => chapterIdOf(sim, chapters) === id);
}

function nextDefaultName(chapters) {
    const used = new Set(chapters.map(c => c.name));
    for (let n = chapters.length + 1; ; n++) {
        if (!used.has(`${n}챕터`)) return `${n}챕터`;
    }
}

/**
 * 새 챕터를 만들고 그 챕터로 옮겨 간다.
 * @param {() => string} makeId 고유 id 생성기
 */
export function addChapter(store, name, makeId) {
    if (!hasStoredChapters(store)) store.chapters = [defaultChapter()];
    const chapter = {
        id: `chap_${makeId()}`,
        name: String(name || '').trim() || nextDefaultName(store.chapters),
        createdAt: Date.now(),
    };
    store.chapters.push(chapter);
    store.activeChapterId = chapter.id;
    return chapter;
}

export function renameChapter(store, id, name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) return false;
    if (!hasStoredChapters(store)) store.chapters = [defaultChapter()];
    const chapter = store.chapters.find(c => c.id === id);
    if (!chapter) return false;
    chapter.name = trimmed;
    return true;
}

/**
 * 챕터를 지운다. 마지막 하나는 못 지운다.
 * 안의 시뮬은 앞 챕터(첫 챕터를 지울 땐 다음 챕터)로 옮기거나, deleteSims 면 같이 지운다.
 * @returns {{removed: boolean, movedTo: string|null, deletedSims: number}}
 */
export function deleteChapter(store, id, { deleteSims = false } = {}) {
    const chapters = listChapters(store);
    const index = chapters.findIndex(c => c.id === id);
    if (index === -1 || chapters.length < 2) return { removed: false, movedTo: null, deletedSims: 0 };

    const target = chapters[index === 0 ? 1 : index - 1];
    const inside = simsInChapter(store, id);
    let deletedSims = 0;
    if (deleteSims) {
        const gone = new Set(inside);
        // 배열을 갈아끼우지 않고 제자리에서 비운다 (다른 곳이 같은 배열을 들고 있다)
        store.simulations.splice(0, store.simulations.length, ...store.simulations.filter(sim => !gone.has(sim)));
        deletedSims = inside.length;
    } else {
        for (const sim of inside) sim.chapterId = target.id;
    }
    // 첫 챕터를 지우면 chapterId 없는 시뮬의 기준이 바뀐다. 남은 시뮬에 소속을 박아 둔다.
    if (index === 0) {
        for (const sim of store.simulations) {
            if (!chapters.some(c => c.id === sim.chapterId && c.id !== id)) sim.chapterId = target.id;
        }
    }
    store.chapters = chapters.filter(c => c.id !== id);
    if (store.activeChapterId === id || !store.activeChapterId) store.activeChapterId = target.id;
    return { removed: true, movedTo: deleteSims ? null : target.id, deletedSims };
}

export function moveSimToChapter(store, sim, id) {
    if (!listChapters(store).some(c => c.id === id)) return false;
    sim.chapterId = id;
    return true;
}

/** 새 시뮬에 지금 챕터를 찍는다. 챕터를 안 쓰는 방은 건드리지 않는다. */
export function stampChapter(store, sim) {
    if (hasStoredChapters(store)) sim.chapterId = activeChapterId(store);
    return sim;
}

/**
 * 백업에서 들어오는 시뮬의 챕터를 이 방 챕터에 맞춘다 (sims 를 직접 고친다).
 * 백업에 챕터가 있으면 같은 이름의 챕터로, 없으면 그 이름으로 새로 만든다.
 * 백업에 챕터가 없으면 지금 챕터로 넣는다.
 */
export function adoptImportedChapters(store, sims, sourceChapters, makeId) {
    const source = Array.isArray(sourceChapters) ? sourceChapters.filter(isChapter) : [];
    if (!source.length) {
        for (const sim of sims) {
            delete sim.chapterId;
            stampChapter(store, sim);
        }
        return;
    }
    const active = activeChapterId(store);
    const mapped = new Map();
    for (const sim of sims) {
        const from = source.find(c => c.id === chapterIdOf(sim, source));
        if (!mapped.has(from.id)) {
            const same = listChapters(store).find(c => c.name === from.name);
            mapped.set(from.id, same ? same.id : addChapter(store, from.name, makeId).id);
        }
        sim.chapterId = mapped.get(from.id);
    }
    // 가상 1챕터에만 들어갔다면 저장할 게 없다
    if (!hasStoredChapters(store)) for (const sim of sims) delete sim.chapterId;
    // 가져오기 때문에 보던 챕터가 바뀌면 안 된다
    if (hasStoredChapters(store)) store.activeChapterId = active;
}
