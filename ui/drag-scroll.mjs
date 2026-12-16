// Cliquer-glisser à la souris pour faire défiler une zone de gauche à droite (comme au doigt sur téléphone).
// Le téléphone garde son défilement natif : seuls les événements souris sont écoutés.
// Un glissement de plus de quelques pixels annule le clic qui suit (la carte ne s'ouvre pas en lâchant).
const INTERACTIVE = "button, a, input, select, textarea, label, summary, [contenteditable]";
const THRESHOLD = 5;

export function enableDragScroll(element) {
    let startX = 0;
    let startScroll = 0;
    let pressed = false;
    let dragging = false;
    let suppressClick = false;

    element.addEventListener("mousedown", (event) => {
        if (event.button !== 0 || event.target.closest(INTERACTIVE)) return;
        if (element.scrollWidth <= element.clientWidth + 1) return;
        pressed = true;
        dragging = false;
        startX = event.clientX;
        startScroll = element.scrollLeft;
    });
    window.addEventListener("mousemove", (event) => {
        if (!pressed) return;
        if (!(event.buttons & 1)) { stop(); return; }
        const distance = event.clientX - startX;
        if (!dragging && Math.abs(distance) < THRESHOLD) return;
        if (!dragging) {
            dragging = true;
            element.classList.add("dragging");
            window.getSelection?.()?.removeAllRanges();
        }
        event.preventDefault();
        element.scrollLeft = startScroll - distance;
    });
    const stop = () => {
        if (!pressed) return;
        pressed = false;
        element.classList.remove("dragging");
        if (dragging) {
            suppressClick = true;
            window.setTimeout(() => { suppressClick = false; }, 50);
        }
        dragging = false;
    };
    window.addEventListener("mouseup", stop);
    window.addEventListener("blur", stop);
    element.addEventListener("click", (event) => {
        if (!suppressClick) return;
        suppressClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);
    element.addEventListener("dragstart", (event) => { if (pressed) event.preventDefault(); });
}
