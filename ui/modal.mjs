// Fenêtres (.modal) : à la fermeture, le focus clavier revient sur l'élément qui l'avait avant l'ouverture
// (sauf si le code de la fenêtre l'a déjà placé ailleurs, comme la fenêtre de lecture).
const opener = new WeakMap();
const isOpen = (modal) => !modal.classList.contains("hidden");

export function initModalFocusReturn(root = document) {
    const modals = [...root.querySelectorAll(".modal")];
    const state = new Map(modals.map((modal) => [modal, isOpen(modal)]));
    const observer = new MutationObserver((records) => {
        for (const { target: modal } of records) {
            const open = isOpen(modal);
            if (open === state.get(modal)) continue;
            state.set(modal, open);
            if (open) {
                const active = document.activeElement;
                if (active && active !== document.body && !modal.contains(active)) opener.set(modal, active);
                continue;
            }
            const previous = opener.get(modal);
            opener.delete(modal);
            const focusLost = !document.activeElement || document.activeElement === document.body || modal.contains(document.activeElement);
            if (previous?.isConnected && focusLost) previous.focus();
        }
    });
    for (const modal of modals) observer.observe(modal, { attributes: true, attributeFilter: ["class"] });
    return observer;
}
