// Anti-flash du thème : applique le thème clair/sombre enregistré avant l'affichage de la page.
// Fichier séparé (et non script en ligne) pour que la politique de sécurité (CSP) puisse interdire les scripts en ligne.
try {
    for (const key of Object.keys(localStorage)) {
        if (!key.startsWith("sb-") || !key.includes("-auth-token")) continue;
        let session = JSON.parse(localStorage.getItem(key) || "null");
        if (typeof session === "string" && session.startsWith("base64-")) session = JSON.parse(atob(session.slice(7)));
        const userId = session?.user?.id || session?.currentSession?.user?.id;
        if (!userId) continue;
        const preferences = JSON.parse(localStorage.getItem(`padlet-personal-preferences:v1:${userId}`) || "{}");
        document.body.dataset.theme = ["system", "light", "dark"].includes(preferences.theme) ? preferences.theme : "system";
        break;
    }
} catch { document.body.dataset.theme = "system"; }
