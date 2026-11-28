/**
 * 작은 물음 창: 한 줄 입력, 여러 선택지 중 하나 고르기.
 */
import { escapeHtml } from './utils.js';

function openDialog(innerHtml) {
    const overlay = document.createElement('div');
    overlay.className = 'sim-dialog-overlay';
    overlay.innerHTML = `<div class="sim-dialog-box">${innerHtml}</div>`;
    document.body.appendChild(overlay);
    return overlay;
}

/**
 * 한 줄 입력을 받는다.
 * @returns {Promise<string|null>} 취소하면 null (빈 값으로 확인하면 '')
 */
export function askText({ title, desc = '', value = '', placeholder = '', okLabel = '확인' }) {
    return new Promise((resolve) => {
        const overlay = openDialog(`
            <div class="sim-dialog-title">${escapeHtml(title)}</div>
            ${desc ? `<div class="sim-dialog-desc">${escapeHtml(desc)}</div>` : ''}
            <input type="text" class="text_pole sim-prompt-search sim-dialog-input" maxlength="40" />
            <div class="sim-dialog-buttons">
                <button class="menu_button sim-btn" data-role="cancel">취소</button>
                <button class="menu_button sim-btn sim-btn-primary" data-role="ok">${escapeHtml(okLabel)}</button>
            </div>`);
        const input = overlay.querySelector('input');
        input.value = value;
        input.placeholder = placeholder;
        const done = (result) => { overlay.remove(); resolve(result); };
        overlay.querySelector('[data-role="cancel"]').addEventListener('click', () => done(null));
        overlay.querySelector('[data-role="ok"]').addEventListener('click', () => done(input.value.trim()));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) done(null); });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); done(input.value.trim()); }
            else if (e.key === 'Escape') { e.preventDefault(); done(null); }
        });
        input.focus();
        input.select();
    });
}

/**
 * 선택지 중 하나를 고른다. 버튼은 세로로 쌓인다.
 * @param {{title: string, desc?: string, choices: Array<{label: string, value: string, danger?: boolean, primary?: boolean}>}} opts
 * @returns {Promise<string|null>} 취소하면 null
 */
export function askChoice({ title, desc = '', choices }) {
    return new Promise((resolve) => {
        const buttons = choices.map(c =>
            `<button class="menu_button sim-btn${c.primary ? ' sim-btn-primary' : ''}${c.danger ? ' sim-btn-danger' : ''}" data-value="${escapeHtml(c.value)}">${escapeHtml(c.label)}</button>`).join('');
        const overlay = openDialog(`
            <div class="sim-dialog-title">${escapeHtml(title)}</div>
            ${desc ? `<div class="sim-dialog-desc">${escapeHtml(desc)}</div>` : ''}
            <div class="sim-dialog-buttons sim-dialog-buttons-stack">
                ${buttons}
                <button class="menu_button sim-btn sim-btn-muted" data-value="">취소</button>
            </div>`);
        const done = (result) => { overlay.remove(); resolve(result); };
        overlay.querySelectorAll('[data-value]').forEach(btn =>
            btn.addEventListener('click', () => done(btn.dataset.value || null)));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) done(null); });
    });
}
