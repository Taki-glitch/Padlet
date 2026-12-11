// Guide de première utilisation : contenu selon le rôle (les fonctions réservées aux administrateurs ne sont pas décrites aux autres).
// Rédigé pour quelqu'un qui découvre le site : phrases courtes, pas de jargon, une action par étape.
const COMMON = [
    ["Ouvrir un document", "Les documents sont rangés par thème. Cliquez sur une carte pour la lire et ouvrir le fichier joint."],
    ["Chercher", "Tapez un mot dans la barre de recherche : titre, résumé, mots-clés et même le texte des PDF. Le bouton « Filtres » n’affiche qu’un thème ou vos favoris."],
    ["Garder vos documents préférés", "Cliquez sur l’étoile ☆ d’un document pour le retrouver dans vos favoris (sur cet appareil)."],
    ["Voir les dates importantes", "« Frise » montre documents et échéances dans l’ordre du temps. « Tableau de bord » liste les prochaines échéances et affiche un calendrier."],
    ["Besoin d’aide ?", "Le bouton « ? Aide » rouvre ce guide. Pour signaler un problème ou poser une question : menu à votre nom → « Donner un avis »."]
];
const ADMIN = [
    ["Ajouter un document et choisir de le partager", "« + Ajouter » : la case « Visible par les utilisateurs » décide si les utilisateurs ordinaires voient la fiche. Décochée par défaut."],
    ["Actions groupées", "« Sélectionner » permet de partager, de changer le thème, d’ajouter un tag ou de mettre à la corbeille plusieurs documents d’un coup."],
    ["Raccourcis clavier", "« / » ouvre la recherche, « ? » ce guide, « n » ajoute un élément, « 1 », « 2 », « 3 » changent de vue (Documents, Frise, Tableau de bord)."]
];
export function guideSteps(role) {
    return role === "admin" ? [...COMMON, ...ADMIN] : COMMON;
}
export const guideSeenKey = (userId) => (userId ? `padlet-guide-seen:${userId}` : "");
