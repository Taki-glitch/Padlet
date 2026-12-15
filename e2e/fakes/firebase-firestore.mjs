// Faux Firestore : quelques fiches d'exemple (passées, à venir, échéance) pour vérifier l'accessibilité des écrans.
const today = new Date(), day = (offset) => new Date(today.getTime() + offset * 86400000).toISOString().slice(0, 10);
const ITEMS = [
  { id: "d1", type: "document", title: "Rapport annuel", summary: "Synthèse de l’année.", theme: "Finances", tags: "rapport", date: day(-40), shared: true, fileName: "rapport.pdf", fileType: "application/pdf", filePath: "2026/rapport.pdf" },
  { id: "d2", type: "document", title: "Compte rendu de réunion", summary: "Décisions prises.", theme: "Organisation", tags: "réunion", date: day(-5), shared: true },
  { id: "d3", type: "document", title: "Programme de l’assemblée", summary: "Ordre du jour.", theme: "Organisation", tags: "", date: day(20), shared: true },
  { id: "d4", type: "document", title: "Молитва и молодёжь", summary: "Встречи молодёжи по пятницам.", theme: "Jeunesse", tags: "", date: day(-12), shared: true, frSummary: "Réunions de prière des jeunes chaque vendredi : organisation, chants et lecture commentée.", frKeywords: "prière, jeunesse, vendredi" },
  { id: "e1", type: "deadline", title: "Envoyer le bilan", date: day(3), status: "todo" }
];
const snapshot = (list) => ({ docs: list.map((item) => ({ id: item.id, data: () => item, exists: () => true })), empty: !list.length, size: list.length, forEach(fn) { this.docs.forEach(fn); } });
export const getFirestore = () => ({});
export const collection = (_, name) => ({ name });
export const doc = (_, name, id) => ({ name, id });
export const query = (source) => source;
export const where = () => ({}); export const limit = () => ({}); export const orderBy = () => ({});
export const onSnapshot = (source, next) => { setTimeout(() => next(snapshot(source?.name === "padletItems" ? ITEMS : [])), 0); return () => {}; };
export const getDocs = () => Promise.resolve(snapshot([]));
export const getDoc = () => Promise.resolve({ exists: () => false, data: () => undefined });
export const setDoc = () => Promise.resolve(); export const addDoc = () => Promise.resolve({ id: "n" }); export const deleteDoc = () => Promise.resolve();
export const deleteField = () => null; export const serverTimestamp = () => new Date();
export const Timestamp = { fromDate: (date) => ({ toDate: () => date }), now: () => ({ toDate: () => new Date() }) };
