const role = localStorage.getItem("fake-role");
export const getAuth = () => ({});
export const signInWithCustomToken = () => Promise.resolve({ user: { uid: "u-test" } });
export const getIdTokenResult = () => Promise.resolve({ claims: { role } });
export const signOut = () => Promise.resolve();
