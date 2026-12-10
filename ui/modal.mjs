// Fenêtres (.modal) : à la fermeture, le focus clavier revient sur l'élément qui l'avait avant l'ouverture
// (sauf si le code de la fenêtre l'a déjà placé ailleurs, comme la fenêtre de lecture).
const opener = new WeakMap();
const isOpen = (modal) => !modal.classList.contains("hidden");

export function initModalFocusReturn(root = document) {
    const modals = [...root.querySelectorAll(".modal")];
    // Dernier élément focalisé hors des fenêtres : une fenêtre qui place le focus sur un de ses champs dès l'ouverture
    // (formulaires) le fait avant que l'observateur ne s'exécute ; l'élément d'origine est donc mémorisé ici, au fil de l'eau.
    let lastOutside = null;
    root.addEventListener("focusin", (event) => { if (!modals.some((modal) => modal.contains(event.target))) lastOutside = event.target; }, true);
    const state = new Map(modals.map((modal) => [modal, isOpen(modal)]));
    const observer = new MutationObserver((records) => {
        for (const { target: modal } of records) {
            const open = isOpen(modal);
            if (open === state.get(modal)) continue;
            state.set(modal, open);
            if (open) {
                const active = document.activeElement;
                const candidate = active && active !== document.body && !modal.contains(active) ? active : lastOutside;
                if (candidate) opener.set(modal, candidate);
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
